import json
import os
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import List, Literal, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field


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
    allow_headers=["Content-Type"],
)


class BookCreate(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    format: BookFormat


class BookUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    authors: Optional[List[str]] = None
    published_date: Optional[str] = None
    page_count: Optional[int] = Field(default=None, ge=0)
    runtime_minutes: Optional[int] = Field(default=None, ge=0)
    synopsis: Optional[str] = None
    genre_tags: Optional[List[str]] = None
    genre_source: Optional[GenreSource] = None
    cover_url: Optional[str] = None
    status: Optional[BookStatus] = None
    format: Optional[BookFormat] = None
    isbn: Optional[str] = None
    metadata_source: Optional[str] = None
    metadata_id: Optional[str] = None


@contextmanager
def connect_db():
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
                genre_tags TEXT NOT NULL DEFAULT '[]',
                genre_source TEXT NOT NULL DEFAULT 'manual',
                cover_url TEXT,
                isbn TEXT,
                metadata_source TEXT,
                metadata_id TEXT,
                added_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"""
        )


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def to_book(row):
    book = dict(row)
    book["authors"] = json.loads(book["authors"] or "[]")
    book["genre_tags"] = json.loads(book["genre_tags"] or "[]")
    return book


@app.on_event("startup")
def startup():
    initialize_db()


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/books")
def list_books():
    with connect_db() as db:
        rows = db.execute("SELECT * FROM books ORDER BY added_at DESC").fetchall()
    return [to_book(row) for row in rows]


@app.post("/api/books", status_code=201)
def create_book(payload: BookCreate):
    title = payload.title.strip()
    if not title:
        raise HTTPException(status_code=422, detail="Enter a book title.")
    book_id = str(uuid.uuid4())
    created_at = now_iso()
    with connect_db() as db:
        db.execute(
            "INSERT INTO books (id, title, format, added_at, updated_at) VALUES (?, ?, ?, ?, ?)",
            (book_id, title, payload.format, created_at, created_at),
        )
        row = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    return to_book(row)


@app.patch("/api/books/{book_id}")
def update_book(book_id: str, payload: BookUpdate):
    updates = payload.dict(exclude_unset=True)
    if not updates:
        raise HTTPException(status_code=400, detail="There are no changes to save.")
    json_fields = {"authors", "genre_tags"}
    columns = []
    values = []
    for field, value in updates.items():
        columns.append(field + " = ?")
        values.append(json.dumps(value) if field in json_fields else value)
    columns.append("updated_at = ?")
    values.extend([now_iso(), book_id])
    with connect_db() as db:
        cursor = db.execute(
            "UPDATE books SET " + ", ".join(columns) + " WHERE id = ?", values
        )
        if cursor.rowcount == 0:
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
            "UPDATE books SET genre_tags = ?, genre_source = 'ai', updated_at = ? WHERE id = ?",
            (json.dumps(genres), updated_at, book_id),
        )
        updated = db.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
    return to_book(updated)


def fetch_json(url, user_agent="TBR-Shelf/0.1 (personal local bookshelf)"):
    request = Request(url, headers={"User-Agent": user_agent, "Accept": "application/json"})
    with urlopen(request, timeout=8) as response:
        return json.loads(response.read().decode("utf-8"))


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
                "synopsis": info.get("description"),
                "categories": info.get("categories", []),
                "cover_url": image_links.get("thumbnail") or image_links.get("smallThumbnail"),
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


@app.get("/api/catalog/search")
def search_catalog(q: str = Query(min_length=1, max_length=250)):
    query = q.strip()
    if not query:
        return []
    results = []
    errors = []
    for provider_search in (google_books_search, open_library_search):
        try:
            results.extend(provider_search(query))
        except (HTTPError, URLError, TimeoutError, ValueError) as error:
            errors.append(str(error))
    if not results and errors:
        raise HTTPException(status_code=502, detail="Book catalogs are unavailable right now.")
    return results[:12]
