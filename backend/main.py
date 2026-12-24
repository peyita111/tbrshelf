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
BookFormat = Literal["physical", "audiobook", "epub"]
BookStatus = Literal["to_read", "reading", "read"]
GenreSource = Literal["manual", "catalog", "ai"]

app = FastAPI(title="TBR Shelf API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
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
    cover_url: Optional[str] = None
    spine_image: Optional[str] = Field(default=None, max_length=2_000_000)
    status: Optional[BookStatus] = None
    format: Optional[BookFormat] = None
    isbn: Optional[str] = None
    metadata_source: Optional[str] = None
    metadata_id: Optional[str] = None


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
        if "synopsis_source" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_source TEXT")
        if "synopsis_source_url" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_source_url TEXT")
        if "synopsis_manually_edited" not in columns:
            db.execute("ALTER TABLE books ADD COLUMN synopsis_manually_edited INTEGER NOT NULL DEFAULT 0")
            # Older edited records may have had a description deliberately cleared.
            if "synopsis" in columns and "lookup_status" in columns:
                db.execute("UPDATE books SET synopsis_manually_edited = 1 WHERE lookup_status = 'edited' AND (synopsis IS NULL OR synopsis = '')")


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def to_book(row):
    book = dict(row)
    book["authors"] = json.loads(book["authors"] or "[]")
    book["genre_tags"] = json.loads(book["genre_tags"] or "[]")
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
    return {"ok": True}


@app.get("/api/books")
def list_books():
    with connect_db() as db:
        rows = db.execute("SELECT * FROM books ORDER BY added_at DESC").fetchall()
    return [to_book(row) for row in rows]


@app.post("/api/books", status_code=201)
def create_book(payload: BookCreate, background_tasks: BackgroundTasks):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Enter a book title.")
    book_id = str(uuid.uuid4())
    created_at = now_iso()
    with connect_db() as db:
        db.execute(
            "INSERT INTO books (id, title, format, added_at, updated_at, lookup_status) VALUES (?, ?, ?, ?, ?, 'pending')",
            (book_id, title, payload.format, created_at, created_at),
        )
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    if not hosted_mode():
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


class NoCoverRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@app.get("/api/books/{book_id}/cover-for-color")
def cover_for_color(book_id: str):
    """Make Google Books covers available to the local color sampler."""
    url = get_book(book_id).get("cover_url") or ""
    try:
        parsed = urlsplit(url)
        allowed = (parsed.scheme == "https" and parsed.hostname == "books.google.com"
                   and parsed.port in (None, 443) and not parsed.username and not parsed.password
                   and parsed.path == "/books/content")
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
    if media_type not in ("image/jpeg", "image/png", "image/webp", "image/gif") or not content or len(content) > 4_000_000:
        raise HTTPException(status_code=502, detail="The cover could not be loaded.")
    return Response(content, media_type=media_type, headers={"Cache-Control": "private, max-age=86400"})


@app.patch("/api/books/{book_id}")
def update_book(book_id: str, payload: BookUpdate):
    updates = payload.dict(exclude_unset=True)
    expected_updated_at = updates.pop("expected_updated_at", None)
    if not updates:
        raise HTTPException(status_code=400, detail="There are no changes to save.")
    if "synopsis" in updates:
        # A hand-edited description is no longer attributed to a catalog.
        catalog_match = updates.get("metadata_source") in ("Open Library", "Google Books")
        source = updates.get("metadata_source") if updates["synopsis"] and catalog_match else None
        updates["synopsis_source"] = source if source in ("Open Library", "Google Books") else None
        updates["synopsis_source_url"] = None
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
    if metadata_fields.intersection(updates):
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
        cursor = db.execute("UPDATE books SET " + ", ".join(columns) + where, values)
        if cursor.rowcount == 0:
            if expected_updated_at is not None and db.execute("SELECT id FROM books WHERE id = ?", (book_id,)).fetchone():
                raise HTTPException(status_code=409, detail="This book changed in another window. Copy your edits, then cancel and reopen the book to review the latest version.")
            raise HTTPException(status_code=404, detail="Book not found.")
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    return to_book(row)


@app.delete("/api/books/{book_id}", status_code=204)
def delete_book(book_id: str):
    with connect_db() as db:
        cursor = db.execute("DELETE FROM books WHERE id = ?", (book_id,))
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Book not found.")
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
                "minItems": 3,
                "maxItems": 3,
            }
        },
        "required": ["genres"],
        "additionalProperties": False,
    }
    request_body = {
        "model": model,
        "instructions": "Suggest exactly three concise genre labels for this book. Use the supplied synopsis and metadata. Do not invent plot facts. Return broad-to-specific labels, each under four words.",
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
    if len(genres) != 3:
        raise HTTPException(status_code=502, detail="The AI service did not return three genre labels.")
    updated_at = now_iso()
    with connect_db() as db:
        db.execute(
            "UPDATE books SET genre_tags = ?, genre_source = 'ai', lookup_status = 'edited', updated_at = ? WHERE id = ?",
            (json.dumps(genres), updated_at, book_id),
        )
        updated = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    return to_book(updated)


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


def google_books_search(query):
    params = {"q": query, "maxResults": 8, "printType": "books"}
    api_key = os.getenv("GOOGLE_BOOKS_API_KEY")
    if api_key:
        params["key"] = api_key
    data = fetch_json("https://www.googleapis.com/books/v1/volumes?" + urlencode(params))
    results = []
    for item in data.get("items", []):
        info = item.get("volumeInfo", {})
        identifiers = info.get("industryIdentifiers", [])
        isbn = next(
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
    params = {
        "q": query,
        "limit": 8,
        "fields": "key,title,author_name,first_publish_year,cover_i,number_of_pages_median,isbn,subject",
    }
    data = fetch_json("https://openlibrary.org/search.json?" + urlencode(params))
    results = []
    for item in data.get("docs", []):
        cover_id = item.get("cover_i")
        isbn_list = item.get("isbn") or []
        results.append(
            {
                "provider": "Open Library",
                "provider_id": item.get("key"),
                "title": item.get("title", "Untitled"),
                "authors": item.get("author_name", []),
                "published_date": str(item.get("first_publish_year")) if item.get("first_publish_year") else None,
                "page_count": item.get("number_of_pages_median"),
                "synopsis": None,
                "categories": (item.get("subject") or [])[:8],
                "cover_url": "https://covers.openlibrary.org/b/id/{}-L.jpg?default=false".format(cover_id) if cover_id else None,
                "isbn": isbn_list[0] if isbn_list else None,
            }
        )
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
    return data if isinstance(data, dict) else {}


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


@app.get("/api/catalog/search")
def search_catalog(q: str = Query(min_length=1, max_length=250)):
    query = q.strip()
    if not query:
        return []
    results = []
    errors = []
    successful_providers = 0
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(provider, query) for provider in (google_books_search, open_library_search)]
        for future in futures:
            try:
                results.extend(future.result())
                successful_providers += 1
            except (HTTPError, URLError, TimeoutError, ValueError, OSError) as error:
                errors.append(str(error))
    if not successful_providers and errors:
        raise HTTPException(status_code=502, detail="Book catalogs are unavailable right now.")
    return [
        {**item, "query_matches_title_and_author": bool(matching_query_authors(query, item))}
        for item in results[:12]
    ]


def normalized_title(value):
    folded = unicodedata.normalize("NFKD", value or "").casefold()
    return " ".join("".join(char if char.isalnum() else " " for char in folded if not unicodedata.combining(char)).split())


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
    target = normalized_title(title)
    if not target:
        return None
    exact = [item for item in matches if normalized_title(item.get("title")) == target]
    if exact:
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


def enrich_new_book(book_id, title):
    with connect_db() as db:
        row = db.execute("SELECT title, lookup_status FROM books WHERE id = ?", (book_id,)).fetchone()
    if row is None or row["title"] != title or row["lookup_status"] != "pending":
        return
    try:
        match = choose_catalog_match(title, search_catalog(title))
        if not match:
            status = "not_found"
        else:
            description = ({"synopsis": match["synopsis"], "source": match["provider"], "url": None}
                           if match.get("synopsis") else find_description(
                               match.get("title"), match.get("authors"), match.get("isbn"),
                               match.get("provider"), match.get("provider_id")))
            match["synopsis"] = description["synopsis"] if description else None
            match["synopsis_source"] = description["source"] if description else None
            match["synopsis_source_url"] = description["url"] if description else None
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
                    genre_tags = ?, genre_source = 'catalog', cover_url = ?, isbn = ?,
                    metadata_source = ?, metadata_id = ?, lookup_status = ?, updated_at = ?
                    WHERE id = ? AND title = ? AND lookup_status = 'pending'""",
                (
                    match.get("title") if matching_query_authors(title, match) else title,
                    json.dumps(match.get("authors") or []), match.get("published_date"),
                    match.get("page_count"), match.get("synopsis"), match.get("synopsis_source"), match.get("synopsis_source_url"),
                    json.dumps((match.get("categories") or [])[:3]), match.get("cover_url"),
                    match.get("isbn"), match.get("provider"), match.get("provider_id"),
                    status, now_iso(), book_id, title,
                ),
            )
        else:
            db.execute(
                "UPDATE books SET lookup_status = ?, updated_at = ? WHERE id = ? AND lookup_status = 'pending'",
                (status, now_iso(), book_id),
            )
