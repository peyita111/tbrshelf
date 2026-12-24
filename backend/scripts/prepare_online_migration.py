"""Take a SQLite backup and prepare a one-time, non-destructive Supabase import.

The SQL and backup contain the user's books and belong in backend/data, never Git.
"""
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import uuid

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "data" / "bookshelf.sqlite3"
BACKUPS = ROOT / "data" / "backups"
COLUMNS = (
    "id", "title", "authors", "format", "status", "published_date", "page_count",
    "runtime_minutes", "synopsis", "synopsis_source", "synopsis_source_url",
    "synopsis_manually_edited", "genre_tags", "genre_source", "cover_url",
    "spine_image", "spine_color", "isbn", "metadata_source", "metadata_id", "lookup_status",
    "added_at", "updated_at",
)
SCHEMA = """CREATE TABLE public.books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    authors TEXT NOT NULL DEFAULT '[]',
    format TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'to_read',
    published_date TEXT,
    page_count INTEGER,
    runtime_minutes INTEGER,
    synopsis TEXT,
    synopsis_source TEXT,
    synopsis_source_url TEXT,
    synopsis_manually_edited INTEGER NOT NULL DEFAULT 0,
    genre_tags TEXT NOT NULL DEFAULT '[]',
    genre_source TEXT NOT NULL DEFAULT 'manual',
    cover_url TEXT,
    spine_image TEXT,
    spine_color TEXT,
    isbn TEXT,
    metadata_source TEXT,
    metadata_id TEXT,
    lookup_status TEXT NOT NULL DEFAULT 'idle',
    added_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);"""


def quote(value):
    if value is None:
        return "NULL"
    if isinstance(value, int):
        return str(value)
    if not isinstance(value, str) or "\x00" in value:
        raise ValueError("A book contains an unsupported value; the import was not created.")
    return "'" + value.replace("'", "''") + "'"


def sql_for_books(rows):
    statements = [
        "BEGIN;",
        "SET LOCAL standard_conforming_strings = on;",
        "DO $guard$ BEGIN IF to_regclass('public.books') IS NOT NULL THEN RAISE EXCEPTION 'public.books already exists; refusing to overwrite it'; END IF; END $guard$;",
        SCHEMA,
        "ALTER TABLE public.books ENABLE ROW LEVEL SECURITY;",
        "REVOKE ALL ON TABLE public.books FROM PUBLIC, anon, authenticated;",
    ]
    names = ", ".join(COLUMNS)
    for row in rows:
        statements.append(f"INSERT INTO public.books ({names}) VALUES ({', '.join(quote(row[name]) for name in COLUMNS)});")
    statements.append(f"DO $verify$ BEGIN IF (SELECT COUNT(*) FROM public.books) <> {len(rows)} THEN RAISE EXCEPTION 'Book count did not match'; END IF; END $verify$;")
    statements.extend(("COMMIT;", f"SELECT count(*) AS imported_books FROM public.books;"))
    return "\n".join(statements) + "\n"


def prepare(source=SOURCE, backups=BACKUPS):
    if not source.is_file():
        raise FileNotFoundError("The local bookshelf database was not found.")
    backups.mkdir(parents=True, exist_ok=True)
    suffix = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8]
    backup = backups / f"bookshelf-before-online-{suffix}.sqlite3"
    output = backups / f"supabase-import-{suffix}.sql"
    # SQLite's backup API captures a consistent snapshot even while the app is open.
    with sqlite3.connect(f"file:{source}?mode=ro", uri=True) as original:
        with sqlite3.connect(backup) as snapshot:
            original.backup(snapshot)
            snapshot.row_factory = sqlite3.Row
            available = {row["name"] for row in snapshot.execute("PRAGMA table_info(books)")}
            if not (set(COLUMNS) - {"spine_color"}).issubset(available):
                raise ValueError("The local bookshelf schema is missing required columns.")
            select_columns = [name if name in available else "NULL AS spine_color" for name in COLUMNS]
            rows = snapshot.execute("SELECT " + ", ".join(select_columns) + " FROM books ORDER BY added_at").fetchall()
    backup.chmod(0o600)
    output.write_text(sql_for_books(rows), encoding="utf-8")
    output.chmod(0o600)
    return backup, output, len(rows)


if __name__ == "__main__":
    backup, output, count = prepare()
    print(f"Backed up {count} books to {backup}")
    print(f"Prepared import: {output}")
