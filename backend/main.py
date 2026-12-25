import base64
import binascii
import json
import logging
import os
import re
import sqlite3
import unicodedata
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from difflib import SequenceMatcher
from html import unescape
from pathlib import Path
from typing import List, Literal, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request as FastAPIRequest
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool


ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
DB_PATH = DATA_DIR / "bookshelf.sqlite3"
load_dotenv(ROOT / ".env")
BookFormat = Literal["physical", "audiobook", "epub", "undecided"]
BookStatus = Literal["to_read", "reading", "read"]
BookLanguage = Literal["en", "es", "fr", "other"]
GenreSource = Literal["manual", "catalog", "ai"]

app = FastAPI(title="TBR Shelf API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization"],
)


def hosted_mode():
    # Local mode must be explicit. A deploy missing every environment variable
    # must never accidentally start an unauthenticated SQLite API.
    return not (
        os.getenv("TBR_LOCAL") == "1"
        and not os.getenv("VERCEL")
        and not os.getenv("DATABASE_URL")
        and os.getenv("TBR_HOSTED") != "1"
    )


def database_connection_string():
    connection_string = os.getenv("DATABASE_URL") or ""
    for placeholder in ("[YOUR-PASSWORD]", "[YOUR-DATABASE-PASSWORD]"):
        if placeholder in connection_string:
            password = os.getenv("DATABASE_PASSWORD")
            if not password:
                return ""
            connection_string = connection_string.replace(placeholder, quote(password, safe=""))
    return connection_string


def log_database_connection_diagnostics():
    """Log configuration checks without printing connection details or secrets."""
    try:
        database_url = urlsplit(os.getenv("DATABASE_URL") or "")
        project_url = urlsplit(os.getenv("SUPABASE_URL") or os.getenv("VITE_SUPABASE_URL") or "")
        project_ref = (project_url.hostname or "").split(".")[0]
        expected_pooler_user = bool(project_ref) and database_url.username == f"postgres.{project_ref}"
    except ValueError:
        expected_pooler_user = False
    password = os.getenv("DATABASE_PASSWORD") or ""
    logging.getLogger(__name__).warning(
        "Database connection checks: expected_pooler_user=%s, password_has_outer_whitespace=%s",
        expected_pooler_user, bool(password) and password != password.strip(),
    )


def hosted_configuration():
    url = (os.getenv("SUPABASE_URL") or os.getenv("VITE_SUPABASE_URL") or "").rstrip("/")
    key = os.getenv("SUPABASE_PUBLISHABLE_KEY") or os.getenv("VITE_SUPABASE_PUBLISHABLE_KEY") or ""
    owner_id = os.getenv("SHELF_OWNER_USER_ID") or ""
    problems = []
    try:
        parsed = urlsplit(url)
        if (parsed.scheme != "https" or not parsed.hostname or not parsed.hostname.endswith(".supabase.co")
                or parsed.username or parsed.password or parsed.port not in (None, 443)
                or parsed.path or parsed.query or parsed.fragment):
            problems.append("SUPABASE_URL")
    except ValueError:
        problems.append("SUPABASE_URL")
    try:
        uuid.UUID(owner_id)
    except (ValueError, TypeError):
        problems.append("SHELF_OWNER_USER_ID")
    if not os.getenv("DATABASE_URL"):
        problems.append("DATABASE_URL")
    elif not database_connection_string():
        problems.append("DATABASE_PASSWORD")
    if not key:
        problems.append("SUPABASE_PUBLISHABLE_KEY")
    if problems:
        # Log setting names only, never values or credentials.
        logging.getLogger(__name__).warning("Hosted bookshelf configuration missing or invalid: %s", ", ".join(problems))
        return None
    return {"url": url, "key": key, "owner_id": owner_id}


def is_owner(authorization):
    """Ask Supabase to validate the access token; never trust decoded claims alone."""
    config = hosted_configuration()
    if not config or not authorization or len(authorization) > 8192:
        return False
    scheme, separator, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not separator or not token or any(c.isspace() for c in token):
        return False
    request = Request(
        config["url"] + "/auth/v1/user",
        headers={"apikey": config["key"], "Authorization": "Bearer " + token, "Accept": "application/json"},
    )
    try:
        with urlopen(request, timeout=8) as response:
            user = json.loads(response.read(100_000).decode("utf-8"))
        return user.get("id") == config["owner_id"]
    except (HTTPError, URLError, TimeoutError, ValueError, OSError, AttributeError):
        return False


@app.middleware("http")
async def protect_hosted_writes(request: FastAPIRequest, call_next):
    if hosted_mode():
        if not hosted_configuration():
            return JSONResponse(status_code=503, content={"detail": "The online bookshelf is not configured yet."})
        if request.method not in ("GET", "HEAD", "OPTIONS"):
            authorized = await run_in_threadpool(is_owner, request.headers.get("Authorization"))
            if not authorized:
                return JSONResponse(status_code=401, content={"detail": "Only the bookshelf owner can make changes."})
    return await call_next(request)


@app.get("/api/access")
def access(request: FastAPIRequest):
    if not hosted_mode():
        return {"can_edit": True, "auth_required": False}
    return {"can_edit": is_owner(request.headers.get("Authorization")), "auth_required": True}


class BookCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    format: BookFormat
    reviewed: bool = False
    authors: List[str] = Field(default_factory=list)
    published_date: Optional[str] = None
    page_count: Optional[int] = Field(default=None, ge=0)
    synopsis: Optional[str] = None
    synopsis_source: Optional[str] = None
    synopsis_source_url: Optional[str] = None
    synopsis_manually_edited: bool = False
    genre_tags: List[str] = Field(default_factory=list)
    genre_source: GenreSource = 'manual'
    cover_url: Optional[str] = Field(default=None, max_length=4096)
    isbn: Optional[str] = None
    language: Optional[BookLanguage] = None
    metadata_source: Optional[str] = None
    metadata_id: Optional[str] = None


class CatalogPreview(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    authors: List[str] = Field(default_factory=list)
    isbn: Optional[str] = None
    provider: Optional[str] = None
    provider_id: Optional[str] = None
    synopsis: Optional[str] = None


class BookUpdate(BaseModel):
    expected_updated_at: Optional[str] = Field(default=None, max_length=100)
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    authors: Optional[List[str]] = None
    published_date: Optional[str] = None
    page_count: Optional[int] = Field(default=None, ge=0)
    runtime_minutes: Optional[int] = Field(default=None, ge=0)
    synopsis: Optional[str] = None
    genre_tags: Optional[List[str]] = None
    genre_source: Optional[GenreSource] = None
    cover_url: Optional[str] = Field(default=None, max_length=4096)
    spine_image: Optional[str] = Field(default=None, max_length=2_000_000)
    spine_color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    status: Optional[BookStatus] = None
    format: Optional[BookFormat] = None
    language: Optional[BookLanguage] = None
    isbn: Optional[str] = None
    metadata_source: Optional[str] = None
    metadata_id: Optional[str] = None


class BackupBook(BaseModel):
    id: str = Field(min_length=1, max_length=100)
    title: str = Field(min_length=1, max_length=300)
    authors: List[str] = Field(default_factory=list)
    format: BookFormat
    status: BookStatus
    language: Optional[BookLanguage] = None
    language_checked_at: Optional[str] = None
    published_date: Optional[str] = None
    page_count: Optional[int] = Field(default=None, ge=0)
    runtime_minutes: Optional[int] = Field(default=None, ge=0)
    synopsis: Optional[str] = None
    synopsis_source: Optional[str] = None
    synopsis_source_url: Optional[str] = None
    synopsis_manually_edited: bool = False
    genre_tags: List[str] = Field(default_factory=list)
    genre_source: GenreSource = 'manual'
    cover_url: Optional[str] = None
    spine_image: Optional[str] = None
    spine_color: Optional[str] = Field(default=None, pattern=r'^#[0-9a-fA-F]{6}$')
    isbn: Optional[str] = None
    metadata_source: Optional[str] = None
    metadata_id: Optional[str] = None
    lookup_status: Literal['idle', 'pending', 'found', 'not_found', 'unavailable', 'edited'] = 'idle'
    added_at: str
    updated_at: str


class RestoreBook(BaseModel):
    book: BackupBook
    expected_updated_at: Optional[str] = None
    image_base64: Optional[str] = Field(default=None, max_length=1_300_000)


@contextmanager
def connect_db():
    if hosted_mode():
        if not hosted_configuration():
            raise RuntimeError("Online bookshelf configuration is incomplete")
        import psycopg
        from psycopg.rows import dict_row
        try:
            raw = psycopg.connect(database_connection_string(), row_factory=dict_row, sslmode="require", connect_timeout=10, prepare_threshold=None)
        except psycopg.OperationalError:
            log_database_connection_diagnostics()
            raise
        connection = PostgresConnection(raw)
    else:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(DB_PATH)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


class PostgresConnection:
    """Translate this application's SQLite placeholders and null-safe comparison."""
    def __init__(self, connection):
        self.connection = connection

    def execute(self, sql, values=()):
        sql = re.sub(r"\bIS\s+\?", "IS NOT DISTINCT FROM ?", sql, flags=re.IGNORECASE)
        return self.connection.execute(sql.replace("?", "%s"), values)

    def commit(self):
        self.connection.commit()

    def rollback(self):
        self.connection.rollback()

    def close(self):
        self.connection.close()


def initialize_db():
    with connect_db() as db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                authors TEXT NOT NULL DEFAULT '[]',
                format TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'to_read',
                language TEXT,
                language_checked_at TEXT,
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
            )"""
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(books)")}
        if "lookup_status" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN lookup_status TEXT NOT NULL DEFAULT 'idle'")
        if "spine_image" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN spine_image TEXT")
        if "spine_color" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN spine_color TEXT")
        if "language" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN language TEXT")
        if "language_checked_at" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN language_checked_at TEXT")
        if "synopsis_source" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_source TEXT")
        if "synopsis_source_url" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_source_url TEXT")
        if "synopsis_manually_edited" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_manually_edited INTEGER NOT NULL DEFAULT 0")
            # Older edited records may have had a description deliberately cleared.
            if "synopsis" in columns and "lookup_status" in columns:
                db.execute("UPDATE books SET synopsis_manually_edited = 1 WHERE lookup_status = 'edited' AND (synopsis IS NULL OR synopsis = '')")
        ensure_cover_uploads_table(db)


def ensure_cover_uploads_table(db):
    """Create a separate, private image table without changing the existing books."""
    if hosted_mode():
        exists = db.execute("SELECT to_regclass('public.book_cover_uploads') AS name").fetchone()["name"]
        if exists:
            return
        db.execute("""CREATE TABLE IF NOT EXISTS public.book_cover_uploads (
            book_id TEXT PRIMARY KEY REFERENCES public.books(id) ON DELETE CASCADE,
            image_data BYTEA NOT NULL,
            content_type TEXT NOT NULL,
            version TEXT NOT NULL
        )""")
        db.execute("ALTER TABLE public.book_cover_uploads ENABLE ROW LEVEL SECURITY")
        db.execute("REVOKE ALL ON TABLE public.book_cover_uploads FROM PUBLIC, anon, authenticated")
    else:
        db.execute("""CREATE TABLE IF NOT EXISTS book_cover_uploads (
            book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
            image_data BLOB NOT NULL,
            content_type TEXT NOT NULL,
            version TEXT NOT NULL
        )""")


def ensure_book_trash(db):
    """Trash is private and is created only during an authenticated delete."""
    if hosted_mode():
        if db.execute("SELECT to_regclass('public.book_trash') AS name").fetchone()["name"]:
            return
        db.execute("""CREATE TABLE IF NOT EXISTS public.book_trash (
            book_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL, deleted_at TEXT NOT NULL,
            image_data BYTEA, content_type TEXT, version TEXT)""")
        db.execute("ALTER TABLE public.book_trash ENABLE ROW LEVEL SECURITY")
        db.execute("REVOKE ALL ON TABLE public.book_trash FROM PUBLIC, anon, authenticated")
    else:
        db.execute("""CREATE TABLE IF NOT EXISTS book_trash (
            book_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL, deleted_at TEXT NOT NULL,
            image_data BLOB, content_type TEXT, version TEXT)""")


def book_trash_exists(db):
    if hosted_mode():
        return bool(db.execute("SELECT to_regclass('public.book_trash') AS name").fetchone()["name"])
    return bool(db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'book_trash'").fetchone())


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def ensure_language_columns(db):
    """Add optional language fields only during an owner-authorized write."""
    if not hosted_mode():
        return
    rows = db.execute("""SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'books'
        AND column_name IN ('language', 'language_checked_at')""").fetchall()
    existing = {row["column_name"] for row in rows}
    try:
        for column in ("language", "language_checked_at"):
            if column not in existing:
                db.execute(f"ALTER TABLE public.books ADD COLUMN IF NOT EXISTS {column} TEXT")
    except Exception as error:
        if getattr(error, "sqlstate", None) == "42501":
            raise HTTPException(status_code=503, detail="Book languages need a one-time database update. See the project README.") from error
        raise


def to_book(row):
    book = dict(row)
    book["authors"] = json.loads(book["authors"] or "[]")
    book["genre_tags"] = json.loads(book["genre_tags"] or "[]")
    book.setdefault("spine_color", None)
    book.setdefault("language", None)
    book.setdefault("language_checked_at", None)
    return book


@app.on_event("startup")
def startup():
    if hosted_mode():
        # The cloud database has an explicit migration; cold starts must not
        # overwrite a lookup running in another function instance.
        return
    initialize_db()
    # A restart interrupts any lookup that was running in the old process.
    with connect_db() as db:
        db.execute("UPDATE books SET lookup_status = 'unavailable' WHERE lookup_status = 'pending'")


@app.get("/api/health")
def health():
    return {"ok": True, "features": {"isbn_search": True, "undecided_format": True, "cover_uploads": True, "language_sorting": True, "reviewed_add": True}}


@app.get("/api/books")
def list_books():
    with connect_db() as db:
        rows = db.execute("SELECT * FROM books ORDER BY added_at DESC").fetchall()
    return [to_book(row) for row in rows]


@app.post("/api/books", status_code=201)
def create_book(payload: BookCreate, background_tasks: BackgroundTasks):
    query = payload.title.strip()
    if not query:
        raise HTTPException(status_code=422, detail="Enter a book title.")
    if looks_like_isbn(query) and not normalized_isbn(query):
        raise HTTPException(status_code=422, detail="That ISBN looks invalid. Check the digits and try again.")
    title, isbn = split_book_query(query)
    if payload.reviewed:
        isbn = normalized_isbn(payload.isbn) if payload.isbn else None
        if payload.isbn and not isbn:
            raise HTTPException(status_code=422, detail="That ISBN looks invalid. Check the digits and try again.")
        if payload.cover_url:
            try:
                cover = urlsplit(payload.cover_url)
                if cover.scheme != 'https' or not cover.hostname or cover.username or cover.password or cover.port not in (None, 443):
                    raise ValueError('invalid cover')
            except ValueError:
                raise HTTPException(status_code=422, detail='Please use a valid HTTPS cover image link.')
        title = query
    book_id = str(uuid.uuid4())
    created_at = now_iso()
    with connect_db() as db:
        if payload.reviewed:
            if payload.language and hosted_mode():
                ensure_language_columns(db)
            columns = ['id', 'title', 'format', 'isbn', 'added_at', 'updated_at', 'lookup_status', 'authors',
                       'published_date', 'page_count', 'synopsis', 'synopsis_source', 'synopsis_source_url',
                       'synopsis_manually_edited', 'genre_tags', 'genre_source', 'cover_url', 'metadata_source', 'metadata_id']
            values = [book_id, title, payload.format, isbn, created_at, created_at, 'found' if payload.metadata_source else 'edited',
                      json.dumps(payload.authors), payload.published_date, payload.page_count, payload.synopsis,
                      payload.synopsis_source, payload.synopsis_source_url, int(payload.synopsis_manually_edited),
                      json.dumps(payload.genre_tags[:8]), payload.genre_source, payload.cover_url, payload.metadata_source, payload.metadata_id]
            if payload.language:
                columns.extend(['language', 'language_checked_at'])
                values.extend([payload.language, created_at])
            db.execute('INSERT INTO books (' + ', '.join(columns) + ') VALUES (' + ', '.join('?' for _ in columns) + ')', values)
        else:
            db.execute(
                "INSERT INTO books (id, title, format, isbn, added_at, updated_at, lookup_status) VALUES (?, ?, ?, ?, ?, ?, 'pending')",
                (book_id, title, payload.format, isbn, created_at, created_at),
            )
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if not payload.reviewed and not hosted_mode():
        background_tasks.add_task(enrich_new_book, book_id, title)
    return to_book(row)


@app.post("/api/books/{book_id}/enrich")
def enrich_book(book_id: str):
    book = get_book(book_id)
    if book["lookup_status"] == "pending":
        enrich_new_book(book_id, book["title"])
    return get_book(book_id)


@app.get("/api/books/{book_id}")
def get_book(book_id: str):
    with connect_db() as db:
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    return to_book(row)


MAX_COVER_UPLOAD_BYTES = 900_000


def image_content_type(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


@app.get("/api/books/{book_id}/uploaded-cover")
def uploaded_cover(book_id: str, v: Optional[str] = Query(default=None, max_length=100)):
    with connect_db() as db:
        if hosted_mode() and not db.execute("SELECT to_regclass('public.book_cover_uploads') AS name").fetchone()["name"]:
            raise HTTPException(status_code=404, detail="Cover not found.")
        row = db.execute("SELECT image_data, content_type, version FROM book_cover_uploads WHERE book_id = ?", (book_id,)).fetchone()
    if not row or (v is not None and v != row["version"]):
        raise HTTPException(status_code=404, detail="Cover not found.")
    cache = "public, max-age=31536000, immutable" if v else "no-store"
    return Response(bytes(row["image_data"]), media_type=row["content_type"], headers={"Cache-Control": cache, "X-Content-Type-Options": "nosniff"})


@app.put("/api/books/{book_id}/uploaded-cover")
async def upload_cover(book_id: str, request: FastAPIRequest, expected_updated_at: Optional[str] = Query(default=None, max_length=100)):
    try:
        content_length = int(request.headers.get("content-length", "0"))
    except ValueError:
        raise HTTPException(status_code=400, detail="The image size is invalid.")
    if content_length > MAX_COVER_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="This image is too large. Please choose a smaller image.")
    data = await request.body()
    if len(data) > MAX_COVER_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="This image is too large. Please choose a smaller image.")
    media_type = image_content_type(data)
    if not media_type or media_type != request.headers.get("content-type", "").split(";", 1)[0].strip().lower():
        raise HTTPException(status_code=415, detail="Please choose a JPEG, PNG, or WebP image.")

    version = uuid.uuid4().hex
    cover_url = f"/api/books/{quote(book_id, safe='')}/uploaded-cover?v={version}"
    try:
        with connect_db() as db:
            current = db.execute("SELECT updated_at FROM books WHERE id = ?", (book_id,)).fetchone()
            if not current:
                raise HTTPException(status_code=404, detail="Book not found.")
            if expected_updated_at is not None and current["updated_at"] != expected_updated_at:
                raise HTTPException(status_code=409, detail="This book changed in another window. Reopen it and try again.")
            ensure_cover_uploads_table(db)
            db.execute("""INSERT INTO book_cover_uploads (book_id, image_data, content_type, version)
                VALUES (?, ?, ?, ?) ON CONFLICT (book_id) DO UPDATE SET
                image_data = excluded.image_data, content_type = excluded.content_type, version = excluded.version""",
                (book_id, data, media_type, version))
            cursor = db.execute("UPDATE books SET cover_url = ?, updated_at = ? WHERE id = ? AND updated_at = ?",
                (cover_url, now_iso(), book_id, current["updated_at"]))
            if cursor.rowcount == 0:
                raise HTTPException(status_code=409, detail="This book changed in another window. Reopen it and try again.")
            row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    except Exception as error:
        if getattr(error, "sqlstate", None) == "42501":
            raise HTTPException(status_code=503, detail="Cover uploads need a one-time database update. See the project README for setup.") from error
        raise
    return to_book(row)


class NoCoverRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@app.get("/api/books/{book_id}/cover-for-color")
def cover_for_color(book_id: str):
    """Make trusted catalog covers available to the color sampler."""
    url = get_book(book_id).get("cover_url") or ""
    try:
        parsed = urlsplit(url)
        trusted_path = ((parsed.hostname == "books.google.com" and parsed.path == "/books/content")
                        or (parsed.hostname == "images-us.bookshop.org"
                            and bool(re.fullmatch(r"/ingram/[0-9Xx-]+\.(?:jpe?g|png|webp)", parsed.path, re.IGNORECASE)))
                        or (parsed.hostname == "d28hgpri8am2if.cloudfront.net"
                            and bool(re.fullmatch(r"/book_images/onix/cvr(\d{13})/[A-Za-z0-9_-]+-\1_(?:hr|th)\.jpg", parsed.path, re.IGNORECASE)))
                        or (parsed.hostname == "oceano.mx"
                            and bool(re.fullmatch(r"/img/obra/(?:media|ficha)/\d+\.jpg", parsed.path, re.IGNORECASE)))
                        or (parsed.hostname == "assets.literal.club"
                            and re.fullmatch(r"/(?:cover/\d+|\d+|production/covers/useruploads)/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)", parsed.path, re.IGNORECASE)))
        allowed = (parsed.scheme == "https" and parsed.port in (None, 443)
                   and not parsed.username and not parsed.password and bool(trusted_path))
    except ValueError:
        allowed = False
    if not allowed:
        raise HTTPException(status_code=404, detail="Cover is not available for color sampling.")

    request = Request(url, headers={"User-Agent": "TBR-Shelf/0.1 (personal local bookshelf)", "Accept": "image/*"})
    try:
        with build_opener(NoCoverRedirects()).open(request, timeout=8) as response:
            media_type = response.headers.get_content_type()
            content = response.read(4_000_001)
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        raise HTTPException(status_code=502, detail="The cover could not be loaded.") from error
    if media_type not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
        # Some publisher-hosted covers omit Content-Type. Verify their bytes
        # rather than accepting an arbitrary response as an image.
        media_type = image_content_type(content)
    if media_type not in ("image/jpeg", "image/png", "image/webp", "image/gif") or not content or len(content) > 4_000_000:
        raise HTTPException(status_code=502, detail="The cover could not be loaded.")
    return Response(content, media_type=media_type, headers={"Cache-Control": "private, max-age=86400"})


@app.patch("/api/books/{book_id}")
def update_book(book_id: str, payload: BookUpdate):
    updates = payload.dict(exclude_unset=True)
    expected_updated_at = updates.pop("expected_updated_at", None)
    if not updates:
        raise HTTPException(status_code=400, detail="There are no changes to save.")
    if 'isbn' in updates and 'metadata_source' not in updates:
        # A new edition identifier invalidates the old catalog record; a
        # reviewed catalog match explicitly supplies its replacement source.
        updates['metadata_source'] = None
        updates['metadata_id'] = None
    if "language" in updates:
        # An explicit choice (including Not set) must win over an automatic lookup.
        updates["language_checked_at"] = now_iso()
    if "synopsis" in updates:
        # A hand-edited description is no longer attributed to a catalog.
        catalog_match = updates.get("metadata_source") in ("Open Library", "Google Books", "Literal")
        source = updates.get("metadata_source") if updates["synopsis"] and catalog_match else None
        updates["synopsis_source"] = source
        literal_slug = updates.get("metadata_id") or ""
        updates["synopsis_source_url"] = ("https://literal.club/book/" + literal_slug
                                           if source == "Literal" and re.fullmatch(r"[A-Za-z0-9-]{1,200}", literal_slug) else None)
        updates["synopsis_manually_edited"] = 0 if catalog_match else 1
    json_fields = {"authors", "genre_tags"}
    columns = []
    values = []
    for field, value in updates.items():
        columns.append(field + " = ?")
        values.append(json.dumps(value) if field in json_fields else value)
    metadata_fields = {
        "title", "authors", "published_date", "page_count", "runtime_minutes", "synopsis",
        "genre_tags", "genre_source", "cover_url", "isbn", "metadata_source", "metadata_id",
    }
    if (metadata_fields - {"cover_url"}).intersection(updates):
        # A user edit or an explicitly selected catalog match wins over a pending lookup.
        columns.append("lookup_status = ?")
        values.append("found" if updates.get("metadata_source") else "edited")
    columns.append("updated_at = ?")
    values.extend([now_iso(), book_id])
    where = " WHERE id = ?"
    if expected_updated_at is not None:
        where += " AND updated_at = ?"
        values.append(expected_updated_at)
    with connect_db() as db:
        if "language" in updates:
            ensure_language_columns(db)
        if "spine_color" in updates and hosted_mode():
            # Add the optional color only on the owner's first color edit. Existing books and permissions stay intact.
            color_column = db.execute("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'books' AND column_name = 'spine_color'").fetchone()
            if not color_column:
                try:
                    db.execute("ALTER TABLE public.books ADD COLUMN IF NOT EXISTS spine_color TEXT")
                except Exception as error:
                    if getattr(error, "sqlstate", None) == "42501":
                        raise HTTPException(status_code=503, detail="Spine colors need a one-time database update. See the setup instructions in the project README.") from error
                    raise
        cursor = db.execute("UPDATE books SET " + ", ".join(columns) + where, values)
        if cursor.rowcount == 0:
            if expected_updated_at is not None and db.execute("SELECT id FROM books WHERE id = ?", (book_id,)).fetchone():
                raise HTTPException(status_code=409, detail="This book changed in another window. Copy your edits, then cancel and reopen the book to review the latest version.")
            raise HTTPException(status_code=404, detail="Book not found.")
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    return to_book(row)


BACKUP_COLUMNS = (
    'id', 'title', 'authors', 'format', 'status', 'language', 'language_checked_at',
    'published_date', 'page_count', 'runtime_minutes', 'synopsis', 'synopsis_source',
    'synopsis_source_url', 'synopsis_manually_edited', 'genre_tags', 'genre_source',
    'cover_url', 'spine_image', 'spine_color', 'isbn', 'metadata_source', 'metadata_id',
    'lookup_status', 'added_at', 'updated_at',
)


def restore_snapshot(db, snapshot, expected_updated_at, image_data=None, image_type=None, image_version=None):
    book = BackupBook(**snapshot).dict()
    try:
        uuid.UUID(book['id'])
    except (ValueError, TypeError):
        raise HTTPException(status_code=422, detail='This backup contains an invalid book ID.')
    current = db.execute('SELECT updated_at FROM books WHERE id = ?', (book['id'],)).fetchone()
    if current and (expected_updated_at is None or current['updated_at'] != expected_updated_at):
        raise HTTPException(status_code=409, detail='This book changed since the restore preview. Refresh and review it again.')
    if not current and expected_updated_at is not None:
        raise HTTPException(status_code=409, detail='This book was removed since the restore preview.')
    if book['cover_url'] and book['cover_url'].startswith('/api/books/'):
        expected_prefix = f"/api/books/{quote(book['id'], safe='')}/uploaded-cover?v="
        if not book['cover_url'].startswith(expected_prefix) or not image_data:
            raise HTTPException(status_code=422, detail='The backup is missing this book’s uploaded cover.')
        image_version = book['cover_url'][len(expected_prefix):]
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', image_version):
            raise HTTPException(status_code=422, detail='The backup cover version is invalid.')
        image_type = image_content_type(image_data)
        if not image_type or len(image_data) > MAX_COVER_UPLOAD_BYTES:
            raise HTTPException(status_code=422, detail='The backup cover is invalid or too large.')
    elif image_data:
        raise HTTPException(status_code=422, detail='This backup image does not match the book’s cover.')
    if hosted_mode():
        ensure_language_columns(db)
    book['updated_at'] = now_iso()
    if book['lookup_status'] == 'pending':
        book['lookup_status'] = 'unavailable'
    book['synopsis_manually_edited'] = int(book['synopsis_manually_edited'])
    for field in ('authors', 'genre_tags'):
        book[field] = json.dumps(book[field])
    if current:
        columns = [field for field in BACKUP_COLUMNS if field != 'id']
        cursor = db.execute('UPDATE books SET ' + ', '.join(field + ' = ?' for field in columns) + ' WHERE id = ? AND updated_at = ?',
                            [book[field] for field in columns] + [book['id'], expected_updated_at])
        if not cursor.rowcount:
            raise HTTPException(status_code=409, detail='This book changed during the restore. Review it again.')
    else:
        db.execute('INSERT INTO books (' + ', '.join(BACKUP_COLUMNS) + ') VALUES (' + ', '.join('?' for _ in BACKUP_COLUMNS) + ')',
                   [book[field] for field in BACKUP_COLUMNS])
    if image_data:
        ensure_cover_uploads_table(db)
        db.execute('''INSERT INTO book_cover_uploads (book_id, image_data, content_type, version)
            VALUES (?, ?, ?, ?) ON CONFLICT (book_id) DO UPDATE SET
            image_data = excluded.image_data, content_type = excluded.content_type, version = excluded.version''',
            (book['id'], image_data, image_type, image_version))
    return to_book(db.execute('SELECT * FROM books WHERE id = ?', (book['id'],)).fetchone())


@app.post('/api/backup/restore-book')
def restore_backup_book(payload: RestoreBook):
    image = None
    if payload.image_base64 is not None:
        try:
            image = base64.b64decode(payload.image_base64, validate=True)
        except (binascii.Error, ValueError):
            raise HTTPException(status_code=422, detail='The backup image is invalid.')
    with connect_db() as db:
        return restore_snapshot(db, payload.book.dict(), payload.expected_updated_at, image)


@app.get('/api/trash')
def list_trash(request: FastAPIRequest):
    if hosted_mode() and not is_owner(request.headers.get('Authorization')):
        raise HTTPException(status_code=401, detail='Only the bookshelf owner can view removed books.')
    with connect_db() as db:
        if not book_trash_exists(db):
            return []
        rows = db.execute('SELECT book_id, snapshot, deleted_at FROM book_trash ORDER BY deleted_at DESC').fetchall()
    return [{'id': row['book_id'], 'title': json.loads(row['snapshot'])['title'], 'deleted_at': row['deleted_at']} for row in rows]


@app.post('/api/trash/{book_id}/restore')
def restore_deleted_book(book_id: str):
    with connect_db() as db:
        if not book_trash_exists(db):
            raise HTTPException(status_code=404, detail='Removed book not found.')
        row = db.execute('SELECT * FROM book_trash WHERE book_id = ?', (book_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail='Removed book not found.')
        image = bytes(row['image_data']) if row['image_data'] is not None else None
        restored = restore_snapshot(db, json.loads(row['snapshot']), None, image, row['content_type'], row['version'])
        db.execute('DELETE FROM book_trash WHERE book_id = ?', (book_id,))
        return restored


@app.delete("/api/books/{book_id}", status_code=204)
def delete_book(book_id: str):
    try:
        with connect_db() as db:
            row = db.execute('SELECT * FROM books WHERE id = ?', (book_id,)).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail='Book not found.')
            ensure_book_trash(db)
            cover_exists = (not hosted_mode() or db.execute("SELECT to_regclass('public.book_cover_uploads') AS name").fetchone()['name'])
            cover = db.execute('SELECT image_data, content_type, version FROM book_cover_uploads WHERE book_id = ?', (book_id,)).fetchone() if cover_exists else None
            book = to_book(row)
            # Only preserve an uploaded image when it is the book's current cover.
            if (book.get('cover_url') or '').startswith('/api/books/') and not cover:
                raise HTTPException(status_code=409, detail='The uploaded cover could not be saved for recovery, so this book was not removed.')
            if not (book.get('cover_url') or '').startswith('/api/books/'):
                cover = None
            db.execute('''INSERT INTO book_trash (book_id, snapshot, deleted_at, image_data, content_type, version)
                VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (book_id) DO UPDATE SET snapshot = excluded.snapshot,
                deleted_at = excluded.deleted_at, image_data = excluded.image_data,
                content_type = excluded.content_type, version = excluded.version''',
                (book_id, json.dumps(book), now_iso(), cover['image_data'] if cover else None, cover['content_type'] if cover else None, cover['version'] if cover else None))
            cursor = db.execute('DELETE FROM books WHERE id = ? AND updated_at = ?', (book_id, book['updated_at']))
            if not cursor.rowcount:
                raise HTTPException(status_code=409, detail='This book changed in another window. Reopen it and try again.')
    except Exception as error:
        if getattr(error, 'sqlstate', None) == '42501':
            raise HTTPException(status_code=503, detail='Recoverable removal needs a one-time database update. Your book was not removed.') from error
        raise
    return None


@app.post("/api/books/{book_id}/suggest-genres")
def suggest_genres(book_id: str):
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Add OPENAI_API_KEY to backend/.env to enable AI genre suggestions.",
        )
    with connect_db() as db:
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    book = to_book(row)
    model = os.getenv("OPENAI_MODEL", "gpt-6.3-astra")
    schema = {
        "type": "object",
        "properties": {
            "genres": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 0,
                "maxItems": 3,
            }
        },
        "required": ["genres"],
        "additionalProperties": False,
    }
    request_body = {
        "model": model,
        "instructions": "Suggest up to three concise English genres or themes supported explicitly by the supplied synopsis or existing catalog labels. Do not use outside assumptions, invent plot facts, or guess when evidence is missing. Return an empty list if the supplied evidence does not support a label. Each label must be under four words.",
        "input": json.dumps(
            {
                "title": book["title"],
                "authors": book["authors"],
                "synopsis": book["synopsis"],
                "existing_genres": book["genre_tags"],
            }
        ),
        "text": {
            "format": {
                "type": "json_schema",
                "name": "book_genres",
                "strict": True,
                "schema": schema,
            }
        },
    }
    request = Request(
        "https://api.openai.com/v1/responses",
        data=json.dumps(request_body).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + api_key,
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=30) as response:
            result = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, ValueError) as error:
        raise HTTPException(status_code=502, detail="AI genre suggestions are unavailable right now.") from error
    output_text = result.get("output_text")
    if not output_text:
        for item in result.get("output", []):
            if item.get("type") == "message":
                for content in item.get("content", []):
                    if content.get("type") == "output_text":
                        output_text = content.get("text")
                        break
    try:
        genres = json.loads(output_text or "{}").get("genres", [])
    except (TypeError, ValueError):
        genres = []
    genres = [str(genre).strip() for genre in genres if str(genre).strip()][:3]
    # Suggestions are a draft. Only an explicit, version-checked book update
    # can replace the owner's labels.
    return {"genres": genres, "based_on_updated_at": book["updated_at"]}


def fetch_json(url, user_agent="TBR-Shelf/0.1 (personal local bookshelf)"):
    request = Request(url, headers={"User-Agent": user_agent, "Accept": "application/json"})
    with urlopen(request, timeout=8) as response:
        return json.loads(response.read().decode("utf-8"))


def plain_description(value):
    if isinstance(value, dict):
        value = value.get("value")
    if not isinstance(value, str):
        return None
    text = unescape(re.sub(r"<[^>]+>", " ", value))
    text = re.sub(r"[ \t]+", " ", text).strip()
    return text or None


def looks_like_isbn(value):
    if not isinstance(value, str):
        return False
    value = re.sub(r"^\s*ISBN(?:-1[03])?\s*:?\s*", "", value, flags=re.IGNORECASE)
    if not re.fullmatch(r"[0-9Xx\s-]+", value):
        return False
    return len(re.sub(r"[\s-]", "", value)) in (10, 13)


def normalized_isbn(value):
    """Return a valid ISBN-10/13 without separators, or None for a title/invalid code."""
    if not looks_like_isbn(value):
        return None
    value = re.sub(r"^\s*ISBN(?:-1[03])?\s*:?\s*", "", value, flags=re.IGNORECASE)
    value = re.sub(r"[\s-]", "", value).upper()
    if re.fullmatch(r"\d{9}[\dX]", value):
        total = sum((10 - index) * (10 if char == "X" else int(char)) for index, char in enumerate(value))
        return value if total % 11 == 0 else None
    if re.fullmatch(r"\d{13}", value):
        total = sum(int(char) * (1 if index % 2 == 0 else 3) for index, char in enumerate(value))
        return value if total % 10 == 0 else None
    return None


def split_book_query(value):
    """Keep a supplied title while recognizing a valid ISBN within the same query."""
    query = value.strip()
    isbn = normalized_isbn(query)
    if isbn:
        return query, isbn
    pattern = r"(?<![0-9A-Za-z])(?:ISBN(?:-1[03])?\s*:?\s*)?((?:\d[\s-]*){9,12}[\dXx])(?![0-9A-Za-z])"
    for match in re.finditer(pattern, query, flags=re.IGNORECASE):
        isbn = normalized_isbn(match.group())
        if isbn:
            trim = " \t\r\n+|:;,–—-()[]"
            title = " ".join(part for part in (query[:match.start()].strip(trim), query[match.end():].strip(trim)) if part)
            if title:
                return title, isbn
    return query, None


def isbn_variants(value):
    isbn = normalized_isbn(value)
    if not isbn:
        return set()
    variants = {isbn}
    if len(isbn) == 10:
        stem = "978" + isbn[:9]
        check = (10 - sum(int(char) * (1 if index % 2 == 0 else 3) for index, char in enumerate(stem)) % 10) % 10
        variants.add(stem + str(check))
    elif isbn.startswith("978"):
        stem = isbn[3:12]
        check = (11 - sum((10 - index) * int(char) for index, char in enumerate(stem)) % 11) % 11
        variants.add(stem + ("X" if check == 10 else str(check)))
    return variants


def same_isbn(left, right):
    return bool(isbn_variants(left) & isbn_variants(right))


def google_books_search(query):
    requested_isbn = normalized_isbn(query)
    params = {"q": "isbn:" + requested_isbn if requested_isbn else query, "maxResults": 8, "printType": "books"}
    api_key = os.getenv("GOOGLE_BOOKS_API_KEY")
    if api_key:
        params["key"] = api_key
    data = fetch_json("https://www.googleapis.com/books/v1/volumes?" + urlencode(params))
    results = []
    for item in data.get("items", []):
        info = item.get("volumeInfo", {})
        identifiers = info.get("industryIdentifiers", [])
        isbn = next((entry.get("identifier") for entry in identifiers if same_isbn(requested_isbn, entry.get("identifier"))), None) if requested_isbn else None
        isbn = isbn or next(
            (entry.get("identifier") for entry in identifiers if entry.get("type") == "ISBN_13"),
            None,
        ) or next((entry.get("identifier") for entry in identifiers), None)
        image_links = info.get("imageLinks", {})
        results.append(
            {
                "provider": "Google Books",
                "provider_id": item.get("id"),
                "title": info.get("title", "Untitled"),
                "authors": info.get("authors", []),
                "published_date": info.get("publishedDate"),
                "page_count": info.get("pageCount"),
                "synopsis": plain_description(info.get("description")),
                "categories": info.get("categories", []),
                "cover_url": (image_links.get("thumbnail") or image_links.get("smallThumbnail") or "").replace("http://", "https://", 1) or None,
                "isbn": isbn,
            }
        )
    return results


def open_library_search(query):
    requested_isbn = normalized_isbn(query)
    params = {
        "isbn" if requested_isbn else "q": requested_isbn or query,
        "limit": 8,
        "fields": "key,title,author_name,first_publish_year,cover_i,number_of_pages_median,isbn,subject",
    }
    data = fetch_json("https://openlibrary.org/search.json?" + urlencode(params))
    results = []
    for item in data.get("docs", []):
        cover_id = item.get("cover_i")
        isbn_list = item.get("isbn") or []
        matching_isbn = next((isbn for isbn in isbn_list if same_isbn(requested_isbn, isbn)), None) if requested_isbn else None
        results.append(
            {
                "provider": "Open Library",
                "provider_id": item.get("key"),
                "title": item.get("title", "Untitled"),
                "authors": item.get("author_name", []),
                "published_date": str(item.get("first_publish_year")) if item.get("first_publish_year") else None,
                # A work can aggregate many editions; its median page count and
                # first arbitrary ISBN do not describe a particular edition.
                "page_count": None,
                "synopsis": None,
                "categories": (item.get("subject") or [])[:8],
                "cover_url": "https://covers.openlibrary.org/b/id/{}-L.jpg?default=false".format(cover_id) if cover_id else None,
                "isbn": matching_isbn,
            }
        )
    if requested_isbn:
        try:
            edition_data = fetch_json("https://openlibrary.org/api/books?" + urlencode({"bibkeys": "ISBN:" + requested_isbn, "jscmd": "data", "format": "json"}))
            edition = edition_data.get("ISBN:" + requested_isbn) or {}
        except (HTTPError, URLError, TimeoutError, ValueError, OSError):
            edition = {}
        if edition:
            work = next((item for item in results if same_isbn(requested_isbn, item.get("isbn"))), {})
            covers = edition.get("cover") or {}
            authors = [author.get("name") for author in edition.get("authors") or [] if isinstance(author, dict) and author.get("name")]
            categories = [subject.get("name") for subject in edition.get("subjects") or [] if isinstance(subject, dict) and subject.get("name")]
            return [{
                "provider": "Open Library", "provider_id": work.get("provider_id"),
                "title": edition.get("title") or work.get("title") or "Untitled",
                "authors": authors or work.get("authors") or [],
                "published_date": edition.get("publish_date") or work.get("published_date"),
                "page_count": edition.get("number_of_pages"),
                "synopsis": None, "categories": (categories or work.get("categories") or [])[:8],
                "cover_url": covers.get("large") or covers.get("medium") or covers.get("small") or work.get("cover_url"),
                "isbn": requested_isbn,
            }]
    return results


def open_library_work(work_id):
    if not work_id or not re.fullmatch(r"/works/OL\d+W", work_id):
        return {}
    data = fetch_json("https://openlibrary.org" + work_id + ".json")
    return data if isinstance(data, dict) else {}


def open_library_description(work_id):
    return plain_description(open_library_work(work_id).get("description"))


def literal_query(query, variables):
    request = Request(
        "https://literal.club/graphql/",
        data=json.dumps({"query": query, "variables": variables}).encode("utf-8"),
        headers={"User-Agent": "TBR-Shelf/0.1 (personal local bookshelf)", "Accept": "application/json", "Content-Type": "application/json"},
        method="POST",
    )
    with urlopen(request, timeout=8) as response:
        result = json.loads(response.read().decode("utf-8"))
    data = result.get("data") if isinstance(result, dict) else None
    if isinstance(result, dict) and result.get("errors") and not data:
        raise ValueError("Literal could not complete the book search")
    return data if isinstance(data, dict) else {}


def literal_books_search(query):
    """Search Literal's public catalog without requiring an API key."""
    fields = "title slug cover isbn10 isbn13 publishedDate pageCount description authors { name }"
    requested_isbn = normalized_isbn(query)
    if requested_isbn:
        data = literal_query("query($isbn: String!) { bookByIsbn(isbn: $isbn) { " + fields + " } }", {"isbn": requested_isbn})
        rows = [data["bookByIsbn"]] if data.get("bookByIsbn") else []
    else:
        data = literal_query("query($term: String!) { searchBookV2(query: $term) { " + fields + " } }", {"term": query})
        rows = (data.get("searchBookV2") or [])[:20]

    matches = []
    for item in rows:
        if not isinstance(item, dict) or not isinstance(item.get("title"), str):
            continue
        cover = item.get("cover") or ""
        if isinstance(cover, str):
            cover = cover.replace("http://", "https://", 1)
            try:
                parsed = urlsplit(cover)
                if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.port not in (None, 443):
                    cover = ""
            except ValueError:
                cover = ""
        else:
            cover = ""
        isbn = next((value for value in (item.get("isbn13"), item.get("isbn10")) if normalized_isbn(value)), None)
        if requested_isbn and not same_isbn(requested_isbn, isbn):
            continue
        slug = item.get("slug") or ""
        page_count = item.get("pageCount")
        matches.append({
            "provider": "Literal", "provider_id": slug if re.fullmatch(r"[A-Za-z0-9-]{1,200}", slug) else None,
            "title": item["title"],
            "authors": [author["name"] for author in item.get("authors") or [] if isinstance(author, dict) and isinstance(author.get("name"), str)],
            "published_date": item.get("publishedDate"),
            "page_count": page_count if isinstance(page_count, int) and not isinstance(page_count, bool) and page_count > 0 else None,
            "synopsis": plain_description(item.get("description")), "categories": [],
            "cover_url": cover or None, "isbn": isbn,
        })
    return matches


def open_library_cover_search(query):
    """Offer actual edition covers as well as each work's main cover."""
    works = open_library_search(query)
    results = [work for work in works if work.get("cover_url")]
    if normalized_isbn(query):
        return results
    candidates = [work for work in works if re.fullmatch(r"/works/OL\d+W", work.get("provider_id") or "")][:2]
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(fetch_json, "https://openlibrary.org" + work["provider_id"] + "/editions.json?limit=30") for work in candidates]
        for work, future in zip(candidates, futures):
            try:
                editions = future.result().get("entries", [])
            except (HTTPError, URLError, TimeoutError, ValueError, OSError, AttributeError):
                continue
            for edition in editions:
                if not isinstance(edition, dict):
                    continue
                key = edition.get("key") or ""
                if not re.fullmatch(r"/books/OL\d+M", key):
                    continue
                cover_ids = [cover for cover in edition.get("covers") or [] if isinstance(cover, int) and not isinstance(cover, bool) and cover > 0]
                if not cover_ids:
                    continue
                identifiers = (edition.get("isbn_13") or []) + (edition.get("isbn_10") or [])
                isbn = next((value for value in identifiers if normalized_isbn(value)), None)
                results.append({
                    **work, "provider_id": key, "title": edition.get("title") or work["title"],
                    "published_date": edition.get("publish_date") or work.get("published_date"),
                    "cover_url": f"https://covers.openlibrary.org/b/id/{cover_ids[0]}-L.jpg?default=false",
                    "isbn": isbn,
                })
    return results


def literal_description(title, authors, isbn):
    """Look up a synopsis only when the title and author or exact ISBN agree."""
    def normalize_book_title(value):
        return normalized_title((value or "").replace("&", " and "))

    expected_title = normalize_book_title(title)
    expected_authors = {normalized_title(name) for name in (authors or []) if normalized_title(name)}
    clean_isbn = re.sub(r"[^0-9Xx]", "", isbn or "").upper()
    if not re.fullmatch(r"(?:\d{9}[\dX]|\d{13})", clean_isbn):
        clean_isbn = ""
    if not expected_title or (not expected_authors and not clean_isbn):
        return None

    def matches(candidate, require_isbn=False):
        if not isinstance(candidate, dict) or normalize_book_title(candidate.get("title")) != expected_title:
            return False
        actual_authors = {normalized_title(author.get("name")) for author in (candidate.get("authors") or []) if isinstance(author, dict)}
        actual_isbns = {re.sub(r"[^0-9Xx]", "", candidate.get(field) or "").upper() for field in ("isbn10", "isbn13")}
        if require_isbn and clean_isbn not in actual_isbns:
            return False
        if expected_authors:
            if not expected_authors.intersection(actual_authors):
                return False
        elif clean_isbn not in actual_isbns:
            return False
        return True

    def matched_description(candidate, require_isbn=False):
        if not matches(candidate, require_isbn):
            return None
        synopsis = plain_description(candidate.get("description"))
        if not synopsis:
            return None
        slug = candidate.get("slug") or ""
        url = "https://literal.club/book/" + slug if re.fullmatch(r"[A-Za-z0-9-]{1,200}", slug) else None
        return {"synopsis": synopsis, "source": "Literal", "url": url}

    fields = "title slug isbn10 isbn13 description authors { name }"
    if clean_isbn:
        data = literal_query("query($isbn: String!) { bookByIsbn(isbn: $isbn) { " + fields + " } }", {"isbn": clean_isbn})
        match = matched_description(data.get("bookByIsbn"), require_isbn=True)
        if match:
            return match
    if expected_authors:
        terms = [title]
        if re.search(r"\band\b", title, flags=re.IGNORECASE):
            terms.append(re.sub(r"\band\b", "&", title, flags=re.IGNORECASE))
        elif "&" in title:
            terms.append(title.replace("&", "and"))
        seen_slugs = set()
        for term in terms:
            data = literal_query("query($term: String!) { searchBookV2(query: $term) { title slug authors { name } } }", {"term": term})
            for candidate in (data.get("searchBookV2") or [])[:20]:
                if not matches(candidate):
                    continue
                slug = candidate.get("slug") or ""
                if not re.fullmatch(r"[A-Za-z0-9-]{1,200}", slug) or slug in seen_slugs:
                    continue
                seen_slugs.add(slug)
                detail = literal_query("query($slug: String!) { bookBySlug(slug: $slug) { " + fields + " } }", {"slug": slug})
                match = matched_description(detail.get("bookBySlug"))
                if match:
                    return match
                if len(seen_slugs) >= 3:
                    return None
    return None


def find_description(title, authors, isbn, metadata_source, metadata_id):
    if metadata_source == "Open Library":
        try:
            synopsis = open_library_description(metadata_id)
            if synopsis:
                return {"synopsis": synopsis, "source": "Open Library", "url": None}
        except (HTTPError, URLError, TimeoutError, ValueError, OSError):
            pass
    try:
        return literal_description(title, authors, isbn)
    except (HTTPError, URLError, TimeoutError, ValueError, OSError, TypeError, AttributeError):
        return None


@app.post("/api/books/{book_id}/fill-description")
def fill_saved_description(book_id: str):
    with connect_db() as db:
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    book = to_book(row)
    if book["synopsis"] or book["synopsis_manually_edited"] or book["lookup_status"] not in ("idle", "found", "edited"):
        return book
    # Manual title/author edits can leave an old catalog ID behind, so match the
    # edited identity with the secondary source instead of trusting that ID.
    source = book["metadata_source"] if book["lookup_status"] != "edited" else None
    result = find_description(book["title"], book["authors"], book["isbn"], source, book["metadata_id"])
    if result:
        with connect_db() as db:
            db.execute(
                """UPDATE books SET synopsis = ?, synopsis_source = ?, synopsis_source_url = ?, updated_at = ?
                    WHERE id = ? AND title IS ? AND authors IS ? AND isbn IS ?
                    AND metadata_source IS ? AND metadata_id IS ?
                    AND lookup_status IN ('idle', 'found', 'edited') AND synopsis_manually_edited = 0
                    AND (synopsis IS NULL OR synopsis = '')""",
                (result["synopsis"], result["source"], result["url"], now_iso(), book_id,
                 row["title"], row["authors"], row["isbn"], row["metadata_source"], row["metadata_id"]),
            )
    return get_book(book_id)


@app.get("/api/catalog/description")
def catalog_description(work_id: str = Query(max_length=100)):
    try:
        work = open_library_work(work_id)
        title = work.get("title")
        return {"synopsis": plain_description(work.get("description")), "title": title.strip() if isinstance(title, str) and title.strip() else None}
    except (HTTPError, URLError, TimeoutError, ValueError, OSError):
        return {"synopsis": None, "title": None}


@app.post('/api/catalog/preview')
def catalog_preview(payload: CatalogPreview):
    """Look up a selected match without creating or changing a book."""
    result = None
    if payload.synopsis:
        source_url = ('https://literal.club/book/' + payload.provider_id
                      if payload.provider == 'Literal' and payload.provider_id
                      and re.fullmatch(r'[A-Za-z0-9-]{1,200}', payload.provider_id) else None)
        result = {'synopsis': payload.synopsis, 'source': payload.provider, 'url': source_url}
    else:
        result = find_description(payload.title, payload.authors, payload.isbn, payload.provider, payload.provider_id)
    return {'synopsis': result['synopsis'] if result else None, 'source': result['source'] if result else None,
            'url': result['url'] if result else None, 'themes': description_evidence_tags(result['synopsis']) if result else []}


@app.get("/api/catalog/search")
def search_catalog(q: str = Query(min_length=1, max_length=250)):
    query = q.strip()
    if not query:
        return []
    if looks_like_isbn(query) and not normalized_isbn(query):
        raise HTTPException(status_code=422, detail="That ISBN looks invalid. Check the digits and try again.")
    _, requested_isbn = split_book_query(query)
    provider_query = requested_isbn or query
    results = []
    errors = []
    successful_providers = 0
    providers = [open_library_search, literal_books_search]
    if os.getenv("GOOGLE_BOOKS_API_KEY"):
        providers.insert(0, google_books_search)
    with ThreadPoolExecutor(max_workers=len(providers)) as executor:
        futures = [executor.submit(provider, provider_query) for provider in providers]
        for future in futures:
            try:
                results.extend(future.result())
                successful_providers += 1
            except (HTTPError, URLError, TimeoutError, ValueError, OSError) as error:
                errors.append(str(error))
    if not successful_providers and errors:
        raise HTTPException(status_code=502, detail="Book catalogs are unavailable right now.")
    if requested_isbn:
        results = [item for item in results if same_isbn(requested_isbn, item.get("isbn"))]
    return [
        {**item, "query_matches_title_and_author": bool(matching_query_authors(query, item)),
         "query_matches_isbn": bool(requested_isbn and same_isbn(requested_isbn, item.get("isbn")))}
        for item in results[:32]
    ]


@app.get("/api/catalog/covers")
def search_covers(q: str = Query(min_length=1, max_length=250), author: str = Query(default="", max_length=150)):
    query = q.strip()
    if not query:
        return []
    if looks_like_isbn(query) and not normalized_isbn(query):
        raise HTTPException(status_code=422, detail="That ISBN looks invalid. Check the digits and try again.")
    providers = [literal_books_search, open_library_cover_search]
    if os.getenv("GOOGLE_BOOKS_API_KEY"):
        providers.append(google_books_search)
    matches = []
    successful = 0
    with ThreadPoolExecutor(max_workers=len(providers)) as executor:
        futures = [executor.submit(provider, query) for provider in providers]
        for future in futures:
            try:
                matches.extend(future.result())
                successful += 1
            except (HTTPError, URLError, TimeoutError, ValueError, OSError, TypeError, AttributeError):
                pass
    if not successful:
        raise HTTPException(status_code=503, detail="Cover search is unavailable right now. You can upload an image instead.")
    requested_isbn = normalized_isbn(query)
    author_name = normalized_title(author)
    target = normalized_title(query)

    def has_author(item):
        return bool(author_name and any(author_name in name or name in author_name
                                        for name in (normalized_title(value) for value in item.get("authors") or []) if name))

    # When the author is known, do not fill the picker with other authors'
    # books just because they share a few words.  Keep authorless exact-title
    # editions for review.  An exact ISBN is authoritative over the author.
    if author_name and not requested_isbn:
        matches = [item for item in matches if has_author(item) or (
            not item.get("authors") and
            (normalized_title(item.get("title")) == target or normalized_title(item.get("title")).startswith(target + " "))
        )]

    # When we know the book's author and have a clear title match, avoid filling
    # the picker with unrelated titles that happen to share one search word.
    if author_name and any(normalized_title(item.get("title")) == target and has_author(item) for item in matches):
        matches = [item for item in matches if (
            (normalized_title(item.get("title")) == target or normalized_title(item.get("title")).startswith(target + " "))
            and (has_author(item) or not item.get("authors"))
        )]

    def relevance(item):
        title = normalized_title(item.get("title"))
        return (bool(requested_isbn and same_isbn(requested_isbn, item.get("isbn"))),
                bool(matching_query_authors(query, item)), title == target,
                has_author(item),
                SequenceMatcher(None, target, title).ratio())

    unique = []
    seen = set()
    for item in sorted(matches, key=relevance, reverse=True):
        cover = item.get("cover_url")
        if not cover or cover in seen or (requested_isbn and not same_isbn(requested_isbn, item.get("isbn"))):
            continue
        seen.add(cover)
        unique.append(item)
        if len(unique) >= 30:
            break
    return unique


@app.get("/api/catalog/google-covers")
def google_cover_search(q: str = Query(min_length=1, max_length=250)):
    query = q.strip()
    if not query:
        return []
    if looks_like_isbn(query) and not normalized_isbn(query):
        raise HTTPException(status_code=422, detail="That ISBN looks invalid. Check the digits and try again.")
    try:
        return google_books_search(query)
    except (HTTPError, URLError, TimeoutError, ValueError, OSError) as error:
        if isinstance(error, HTTPError) and error.code in (403, 429) and not os.getenv("GOOGLE_BOOKS_API_KEY"):
            message = "Google Books search needs an API key. You can upload a cover instead."
        else:
            message = "Google Books search is unavailable right now. You can upload a cover instead."
        raise HTTPException(status_code=503, detail=message) from error


def normalized_title(value):
    folded = unicodedata.normalize("NFKD", value or "").casefold()
    return " ".join("".join(char if char.isalnum() else " " for char in folded if not unicodedata.combining(char)).split())


def language_from_codes(values):
    """Return one supported language, leaving ambiguous records unset."""
    codes = {"eng": "en", "en": "en", "spa": "es", "es": "es", "fre": "fr", "fra": "fr", "fr": "fr"}
    found = set()
    for value in values or []:
        if isinstance(value, dict):
            value = value.get("key")
        if not isinstance(value, str):
            continue
        code = value.rsplit("/", 1)[-1].lower()
        if code == "mul":
            return None
        if code in ("und", "zxx", "unknown", ""):
            continue
        if code in codes:
            found.add(codes[code])
        elif re.fullmatch(r"[a-z]{2,3}", code):
            found.add("other")
    return next(iter(found)) if len(found) == 1 else None


def find_book_language(book):
    """Use a matching edition's language; do not guess from the synopsis."""
    title = normalized_title(book.get("title"))
    isbn = normalized_isbn(book.get("isbn"))
    if isbn:
        try:
            edition = fetch_json("https://openlibrary.org/isbn/" + isbn + ".json")
        except HTTPError as error:
            if error.code != 404:
                raise
            edition = {}
        if isinstance(edition, dict) and normalized_title(edition.get("title")) == title:
            works = {work.get("key") for work in edition.get("works") or [] if isinstance(work, dict)}
            saved_work = book.get("metadata_id") if book.get("metadata_source") == "Open Library" else None
            if not saved_work or not works or saved_work in works:
                language = language_from_codes(edition.get("languages"))
                if language:
                    return language

    authors = {normalized_title(author) for author in book.get("authors") or [] if normalized_title(author)}
    if not title or not authors:
        return None
    params = {
        "q": f"{book['title']} {book['authors'][0]}", "limit": 8,
        "fields": "key,title,author_name,editions,editions.title,editions.language",
    }
    data = fetch_json("https://openlibrary.org/search.json?" + urlencode(params))
    languages = set()
    for work in data.get("docs", []):
        if not isinstance(work, dict):
            continue
        work_authors = {normalized_title(author) for author in work.get("author_name") or [] if normalized_title(author)}
        if not authors.intersection(work_authors):
            continue
        editions = work.get("editions") or {}
        for edition in editions.get("docs", []) if isinstance(editions, dict) else []:
            if normalized_title(edition.get("title")) != title:
                continue
            language = language_from_codes(edition.get("language"))
            if language:
                languages.add(language)
    return next(iter(languages)) if len(languages) == 1 else None


@app.post("/api/books/{book_id}/detect-language")
def detect_book_language(book_id: str):
    """Fill language once, without overwriting a concurrent user edit."""
    with connect_db() as db:
        ensure_language_columns(db)
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    book = to_book(row)
    if book["language_checked_at"] or book["lookup_status"] == "pending":
        return book
    try:
        language = find_book_language(book)
    except (HTTPError, URLError, TimeoutError, ValueError, OSError, AttributeError) as error:
        raise HTTPException(status_code=503, detail="Book languages are temporarily unavailable. Try again later.") from error
    checked_at = now_iso()
    with connect_db() as db:
        db.execute("""UPDATE books SET language = ?, language_checked_at = ?, updated_at = ?
            WHERE id = ? AND updated_at = ? AND language_checked_at IS NULL""",
            (language, checked_at, checked_at, book_id, book["updated_at"]))
        updated = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if updated is None:
        raise HTTPException(status_code=404, detail="Book not found.")
    return to_book(updated)


def matching_query_authors(query, item):
    """Return the catalog authors whose names accompany this exact title in a query."""
    query_words = normalized_title(query).split()
    title_words = normalized_title(item.get("title")).split()
    if not title_words or len(query_words) <= len(title_words):
        return []
    if query_words[:len(title_words)] == title_words:
        author_words = query_words[len(title_words):]
        if author_words[0] == "by" and len(author_words) > 1:
            author_words = author_words[1:]
    elif query_words[-len(title_words):] == title_words:
        author_words = query_words[:-len(title_words)]
        if author_words[-1] == "by" and len(author_words) > 1:
            author_words = author_words[:-1]
    else:
        return []

    matching = []
    for author in item.get("authors") or []:
        normalized_author = normalized_title(author)
        words = normalized_author.split()
        if any(words[index:index + len(author_words)] == author_words for index in range(len(words))):
            matching.append(normalized_author)
    return matching


def choose_catalog_match(title, matches):
    requested_isbn = normalized_isbn(title)
    if requested_isbn:
        exact_isbn = [item for item in matches if same_isbn(requested_isbn, item.get("isbn"))]
        return max(exact_isbn, key=lambda item: sum(bool(item.get(field)) for field in ("authors", "cover_url", "synopsis", "page_count")), default=None)
    target = normalized_title(title)
    if not target:
        return None
    exact = [item for item in matches if normalized_title(item.get("title")) == target]
    if exact:
        author_sets = [{normalized_title(author) for author in item.get('authors') or [] if normalized_title(author)} for item in exact]
        author_sets = [authors for authors in author_sets if authors]
        if len(author_sets) > 1 and not set.intersection(*author_sets):
            # A title shared by different authors needs a human choice.
            return None
        # Prefer a useful exact result, preserving catalog relevance for ties.
        return max(exact, key=lambda item: sum(bool(item.get(field)) for field in ("authors", "cover_url", "synopsis", "page_count")))
    author_matches = [(item, matching_query_authors(title, item)) for item in matches]
    author_matches = [(item, authors) for item, authors in author_matches if authors]
    if author_matches:
        identities = {(normalized_title(item.get("title")), author) for item, authors in author_matches for author in authors}
        if len(identities) != 1:
            return None
        return max((item for item, _ in author_matches), key=lambda item: sum(bool(item.get(field)) for field in ("authors", "cover_url", "synopsis", "page_count")))
    target_words = target.split()
    for item in matches:
        title_words = normalized_title(item.get("title")).split()
        if title_words and len(title_words) < len(target_words) and (
            target_words[:len(title_words)] == title_words or target_words[-len(title_words):] == title_words
        ):
            # Extra words may be a different author; fuzzy title matching must not ignore them.
            return None
    if len(target) < 8:
        return None
    close = [(SequenceMatcher(None, target, normalized_title(item.get("title"))).ratio(), item) for item in matches]
    close = [item for ratio, item in close if ratio >= 0.93]
    return close[0] if close else None


def fallback_cover_for_match(match, candidates, requested_title):
    """Only borrow a cover when an ISBN or title and author establish the same book."""
    requested_isbn = normalized_isbn(requested_title)
    primary_isbn = requested_isbn or normalized_isbn(match.get("isbn"))
    title = normalized_title(match.get("title"))
    authors = {normalized_title(author) for author in (match.get("authors") or []) if normalized_title(author)}
    for candidate in candidates:
        if candidate.get("provider") not in ("Google Books", "Literal") or not candidate.get("cover_url"):
            continue
        candidate_isbn = normalized_isbn(candidate.get("isbn"))
        if primary_isbn and candidate_isbn:
            if same_isbn(primary_isbn, candidate_isbn):
                return candidate["cover_url"]
            continue
        if requested_isbn:
            continue
        candidate_authors = {normalized_title(author) for author in (candidate.get("authors") or []) if normalized_title(author)}
        if title and title == normalized_title(candidate.get("title")) and authors.intersection(candidate_authors):
            return candidate["cover_url"]
    return None


def sourced_categories(match, candidates):
    """Use only labels from records established as the same book."""
    title = normalized_title(match.get('title'))
    authors = {normalized_title(author) for author in (match.get('authors') or []) if normalized_title(author)}
    isbn = match.get('isbn')
    labels = []
    for candidate in [match, *candidates]:
        other_authors = {normalized_title(author) for author in (candidate.get('authors') or []) if normalized_title(author)}
        same = candidate is match or (isbn and same_isbn(isbn, candidate.get('isbn'))) or (
            title and title == normalized_title(candidate.get('title')) and bool(authors.intersection(other_authors)))
        if not same:
            continue
        for label in candidate.get('categories') or []:
            if not isinstance(label, str):
                continue
            label = label.strip()
            if not label or len(label) > 100 or re.search(r'^(nyt|oclc|isbn|lccn):|bestseller|language materials', label, re.IGNORECASE):
                continue
            if label.casefold() not in {existing.casefold() for existing in labels}:
                labels.append(label)
            if len(labels) >= 8:
                return labels
    return labels


def description_evidence_tags(synopsis):
    """Extract only explicit themes/genres stated in the source description."""
    if not synopsis:
        return []
    evidence = (
        ('Horror', r'\b(?:horror|horreur|terror)\b'),
        ('Mystery', r'\b(?:mystery|misterio|mystère)\b'),
        ('Thriller', r'\b(?:thriller|suspense|suspenso)\b'),
        ('Romance', r'\b(?:romance|romántica|romantique)\b'),
        ('Fantasy', r'\b(?:fantasy|fantasía|fantaisie)\b'),
        ('Witches', r'\b(?:witch(?:es|craft)?|bruj(?:a|as|ería)|sorcières?)\b'),
        ('Vampires', r'\b(?:vampires?|vampiros?)\b'),
        ('Ghosts', r'\b(?:ghosts?|fantasmas?|fantômes?)\b'),
        ('Folklore', r'\b(?:folklore|folclore)\b'),
        ('Murder', r'\b(?:murder(?:ed)?|asesinato|meurtre)\b'),
    )
    return [label for label, pattern in evidence if re.search(pattern, synopsis, flags=re.IGNORECASE)]


def enrich_new_book(book_id, title):
    with connect_db() as db:
        row = db.execute("SELECT title, isbn, lookup_status FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None or row["title"] != title or row["lookup_status"] != "pending":
        return
    try:
        lookup = row["isbn"] or title
        candidates = search_catalog(lookup)
        match = choose_catalog_match(lookup, candidates)
        if match and row["isbn"] and not normalized_isbn(title):
            if normalized_title(title) != normalized_title(match.get("title")) and not matching_query_authors(title, match):
                match = None
        if not match:
            status = "not_found"
        else:
            match = {**match, 'categories': sourced_categories(match, candidates)}
            if not match.get("cover_url"):
                match = {**match, "cover_url": fallback_cover_for_match(match, candidates, lookup)}
            literal_slug = match.get("provider_id") or ""
            source_url = ("https://literal.club/book/" + literal_slug
                          if match.get("provider") == "Literal" and re.fullmatch(r"[A-Za-z0-9-]{1,200}", literal_slug) else None)
            description = ({"synopsis": match["synopsis"], "source": match["provider"], "url": source_url}
                           if match.get("synopsis") else find_description(
                               match.get("title"), match.get("authors"), match.get("isbn"),
                               match.get("provider"), match.get("provider_id")))
            match["synopsis"] = description["synopsis"] if description else None
            match["synopsis_source"] = description["source"] if description else None
            match["synopsis_source_url"] = description["url"] if description else None
            existing = {label.casefold() for label in match['categories']}
            match['categories'] = (match['categories'] + [label for label in description_evidence_tags(match['synopsis']) if label.casefold() not in existing])[:8]
            status = "found"
    except Exception:
        logging.getLogger(__name__).exception("Automatic book lookup failed")
        match = None
        status = "unavailable"

    with connect_db() as db:
        if match:
            # Apply only while the original book is still awaiting this lookup.
            db.execute(
                """UPDATE books SET title = ?, authors = ?, published_date = ?, page_count = ?, synopsis = ?, synopsis_source = ?, synopsis_source_url = ?,
                    genre_tags = ?, genre_source = 'catalog', cover_url = COALESCE(cover_url, ?), isbn = ?,
                    metadata_source = ?, metadata_id = ?, lookup_status = ?, updated_at = ?
                    WHERE id = ? AND title = ? AND lookup_status = 'pending'""",
                (
                    match.get("title") if row["isbn"] or matching_query_authors(title, match) else title,
                    json.dumps(match.get("authors") or []), match.get("published_date"),
                    match.get("page_count"), match.get("synopsis"), match.get("synopsis_source"), match.get("synopsis_source_url"),
                    json.dumps((match.get("categories") or [])[:8]), match.get("cover_url"),
                    row["isbn"] or match.get("isbn"), match.get("provider"), match.get("provider_id"),
                    status, now_iso(), book_id, title,
                ),
            )
        else:
            db.execute(
                "UPDATE books SET lookup_status = ?, updated_at = ? WHERE id = ? AND lookup_status = 'pending'",
                (status, now_iso(), book_id),
            )
