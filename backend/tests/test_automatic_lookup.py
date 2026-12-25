import asyncio
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import URLError

from fastapi import BackgroundTasks, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

import main


MATCH = {
    "provider": "Open Library",
    "provider_id": "/works/OL123W",
    "title": "The Sample Book",
    "authors": ["A. Writer"],
    "published_date": "2020",
    "page_count": 320,
    "synopsis": None,
    "categories": ["Mystery", "Fiction", "Suspense"],
    "cover_url": "https://covers.openlibrary.org/b/id/123-L.jpg",
    "isbn": "1234567890",
}


class AutomaticLookupTests(unittest.TestCase):
    def setUp(self):
        self.local_env = patch.dict(os.environ, {"TBR_LOCAL": "1"})
        self.local_env.start()
        self.temp = tempfile.TemporaryDirectory()
        self.old_data_dir = main.DATA_DIR
        self.old_db_path = main.DB_PATH
        main.DATA_DIR = Path(self.temp.name)
        main.DB_PATH = main.DATA_DIR / "books.sqlite3"
        main.initialize_db()

    def tearDown(self):
        main.DATA_DIR = self.old_data_dir
        main.DB_PATH = self.old_db_path
        self.temp.cleanup()
        self.local_env.stop()

    def add_book(self, title="The Sample Book"):
        tasks = BackgroundTasks()
        book = main.create_book(main.BookCreate(title=title, format="physical"), tasks)
        return book, tasks

    def test_reviewed_add_saves_the_user_reviewed_fields_without_background_overwrite(self):
        tasks = BackgroundTasks()
        payload = main.BookCreate(title="A reviewed title", format="epub", reviewed=True,
                                  authors=["A. Writer"], published_date="2021", page_count=456,
                                  synopsis="My edited description.", synopsis_manually_edited=True,
                                  genre_tags=["Mystery", "Family"], genre_source="manual",
                                  cover_url="https://example.org/cover.jpg", isbn="9780061120084",
                                  language="en", metadata_source="Open Library", metadata_id="/works/OL123W")
        saved = main.create_book(payload, tasks)
        self.assertEqual(tasks.tasks, [])
        self.assertEqual(main.get_book(saved["id"])["synopsis"], "My edited description.")
        self.assertEqual(saved["authors"], ["A. Writer"])
        self.assertEqual(saved["page_count"], 456)
        self.assertEqual(saved["genre_tags"], ["Mystery", "Family"])
        self.assertEqual(saved["cover_url"], "https://example.org/cover.jpg")
        self.assertEqual(saved["isbn"], "9780061120084")
        self.assertEqual(saved["language"], "en")
        self.assertTrue(saved["synopsis_manually_edited"])
        self.assertEqual(saved["lookup_status"], "found")

    def test_reviewed_add_rejects_invalid_isbn_or_cover_without_creating_a_book(self):
        for changes in ({"isbn": "9780000000000"}, {"cover_url": "http://example.org/cover.jpg"},
                        {"cover_url": "https://user:pass@example.org/cover.jpg"}):
            with self.subTest(changes=changes), self.assertRaises(HTTPException) as error:
                main.create_book(main.BookCreate(title="A book", format="physical", reviewed=True, **changes), BackgroundTasks())
            self.assertEqual(error.exception.status_code, 422)
        self.assertEqual(main.list_books(), [])

    def test_preview_enriches_a_match_without_saving_any_books(self):
        result = {"synopsis": "A mystery about a haunted house.", "source": "Literal", "url": "https://literal.club/book/example"}
        payload = main.CatalogPreview(title="A book", authors=["A. Writer"], provider="Open Library", provider_id="/works/OL123W")
        with patch.object(main, "find_description", return_value=result) as lookup:
            preview = main.catalog_preview(payload)
        lookup.assert_called_once_with("A book", ["A. Writer"], None, "Open Library", "/works/OL123W")
        self.assertEqual(preview["synopsis"], result["synopsis"])
        self.assertIn("Mystery", preview["themes"])
        self.assertEqual(main.list_books(), [])

    def test_stale_edits_do_not_overwrite_a_newer_change(self):
        book, _ = self.add_book()
        changed = main.update_book(book["id"], main.BookUpdate(title="Updated elsewhere", expected_updated_at=book["updated_at"]))
        with self.assertRaises(HTTPException) as conflict:
            main.update_book(book["id"], main.BookUpdate(title="Stale edit", expected_updated_at=book["updated_at"]))
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(main.get_book(book["id"])["title"], "Updated elsewhere")
        saved = main.update_book(book["id"], main.BookUpdate(title="Reviewed edit", expected_updated_at=changed["updated_at"]))
        self.assertEqual(saved["title"], "Reviewed edit")

    def test_add_saves_immediately_then_fills_catalog_details(self):
        book, tasks = self.add_book()
        self.assertEqual(book["lookup_status"], "pending")
        self.assertEqual(main.get_book(book["id"])["title"], "The Sample Book")
        with patch.object(main, "search_catalog", return_value=[dict(MATCH)]), patch.object(
            main, "open_library_description", return_value="A catalog synopsis."
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["lookup_status"], "found")
        self.assertEqual(saved["authors"], ["A. Writer"])
        self.assertEqual(saved["synopsis"], "A catalog synopsis.")
        self.assertEqual(saved["cover_url"], MATCH["cover_url"])
        self.assertEqual(saved["genre_tags"], ["Mystery", "Fiction", "Suspense"])

    def test_missing_cover_uses_matching_google_result_without_replacing_details(self):
        book, tasks = self.add_book()
        library = {**MATCH, "cover_url": None, "synopsis": "Original synopsis."}
        google = {**MATCH, "provider": "Google Books", "provider_id": "google-id", "cover_url": "https://books.google.com/books/content?id=google-id", "synopsis": None, "page_count": None}
        with patch.object(main, "search_catalog", return_value=[library, google]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["metadata_source"], "Open Library")
        self.assertEqual(saved["synopsis"], "Original synopsis.")
        self.assertEqual(saved["cover_url"], google["cover_url"])

    def test_fallback_cover_requires_matching_identity_or_isbn(self):
        primary = {**MATCH, "cover_url": None, "isbn": None}
        candidate = {**MATCH, "provider": "Google Books", "authors": ["Other Author"], "isbn": None}
        self.assertIsNone(main.fallback_cover_for_match(primary, [candidate], "The Sample Book"))
        self.assertIsNotNone(main.fallback_cover_for_match(primary, [{**candidate, "authors": ["A. Writer"]}], "The Sample Book"))
        self.assertIsNotNone(main.fallback_cover_for_match(primary, [{**candidate, "provider": "Literal", "authors": ["A. Writer"]}], "The Sample Book"))
        exact = {**candidate, "isbn": "9780061120084"}
        self.assertIsNotNone(main.fallback_cover_for_match(primary, [exact], "0061120081"))
        self.assertIsNone(main.fallback_cover_for_match(primary, [exact], "9780140328721"))

    def test_cover_choice_does_not_cancel_or_get_overwritten_by_lookup(self):
        book, tasks = self.add_book()
        custom = "https://example.org/my-cover.jpg"
        updated = main.update_book(book["id"], main.BookUpdate(cover_url=custom))
        self.assertEqual(updated["lookup_status"], "pending")
        with patch.object(main, "search_catalog", return_value=[{**MATCH, "synopsis": "A synopsis."}]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["cover_url"], custom)
        self.assertEqual(saved["synopsis"], "A synopsis.")
        self.assertEqual(saved["metadata_source"], "Open Library")
        self.assertEqual(saved["lookup_status"], "found")

    def test_uploaded_cover_is_saved_separately_and_removed_with_the_book(self):
        image = b"\x89PNG\r\n\x1a\n" + b"test image bytes"
        with TestClient(main.app) as client:
            book, tasks = self.add_book()
            response = client.put(f"/api/books/{book['id']}/uploaded-cover", params={"expected_updated_at": book["updated_at"]}, content=image, headers={"Content-Type": "image/png"})
            self.assertEqual(response.status_code, 200, response.text)
            updated = response.json()
            self.assertEqual(updated["lookup_status"], "pending")
            self.assertTrue(updated["cover_url"].startswith(f"/api/books/{book['id']}/uploaded-cover?v="))
            self.assertNotIn("image_data", updated)
            cover = client.get(updated["cover_url"])
            self.assertEqual((cover.status_code, cover.content, cover.headers["content-type"]), (200, image, "image/png"))
            self.assertIn("immutable", cover.headers["cache-control"])
            self.assertEqual(client.put(f"/api/books/{book['id']}/uploaded-cover", params={"expected_updated_at": book["updated_at"]}, content=image, headers={"Content-Type": "image/png"}).status_code, 409)
            self.assertEqual(client.put(f"/api/books/{book['id']}/uploaded-cover", content=b"not an image", headers={"Content-Type": "image/png"}).status_code, 415)
            self.assertEqual(client.put(f"/api/books/{book['id']}/uploaded-cover", content=b"x" * (main.MAX_COVER_UPLOAD_BYTES + 1), headers={"Content-Type": "image/png"}).status_code, 413)
            replacement = b"\xff\xd8\xff" + b"new test image bytes"
            replaced = client.put(f"/api/books/{book['id']}/uploaded-cover", params={"expected_updated_at": updated["updated_at"]}, content=replacement, headers={"Content-Type": "image/jpeg"})
            self.assertEqual(replaced.status_code, 200)
            new_url = replaced.json()["cover_url"]
            self.assertNotEqual(new_url, updated["cover_url"])
            self.assertEqual(client.get(updated["cover_url"]).status_code, 404)
            self.assertEqual(client.get(new_url).content, replacement)
            with patch.object(main, "search_catalog", return_value=[{**MATCH, "synopsis": "A synopsis."}]):
                asyncio.run(tasks())
            saved = main.get_book(book["id"])
            self.assertEqual(saved["cover_url"], new_url)
            self.assertEqual(saved["synopsis"], "A synopsis.")
            self.assertEqual(client.delete(f"/api/books/{book['id']}").status_code, 204)
            self.assertEqual(client.get(new_url).status_code, 404)

    def test_cover_upload_reports_missing_database_permissions_without_changing_book(self):
        class NoCreatePermission(Exception):
            sqlstate = "42501"

        with TestClient(main.app) as client:
            book, _ = self.add_book()
            with patch.object(main, "ensure_cover_uploads_table", side_effect=NoCreatePermission()):
                response = client.put(f"/api/books/{book['id']}/uploaded-cover", content=b"\x89PNG\r\n\x1a\ncover", headers={"Content-Type": "image/png"})
            self.assertEqual(response.status_code, 503)
            self.assertIn("one-time database update", response.json()["detail"])
            self.assertIsNone(main.get_book(book["id"])["cover_url"])

    def test_google_cover_search_reports_service_failure_and_keeps_result_order(self):
        matches = [{**MATCH, "provider": "Google Books", "title": title} for title in ("First", "Second")]
        with patch.object(main, "google_books_search", return_value=matches):
            self.assertEqual(main.google_cover_search("title"), matches)
        with patch.object(main, "google_books_search", side_effect=URLError("offline")):
            with self.assertRaises(HTTPException) as error:
                main.google_cover_search("title")
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("upload", error.exception.detail.lower())

    def test_literal_search_parses_metadata_and_rejects_unsafe_cover_urls(self):
        rows = [
            {"title": "Silver Nitrate", "slug": "silver-nitrate-123", "cover": "https://assets.literal.club/cover/2/book.jpg",
             "isbn13": "9780593355367", "publishedDate": "2023-07-18", "pageCount": 320,
             "description": "A synopsis.", "authors": [{"name": "Silvia Moreno-Garcia"}]},
            {"title": "Unsafe cover", "slug": "../unsafe", "cover": "javascript:alert(1)", "authors": []},
        ]
        with patch.object(main, "literal_query", return_value={"searchBookV2": rows}):
            result = main.literal_books_search("Silver Nitrate")
        self.assertEqual(result[0]["provider"], "Literal")
        self.assertEqual(result[0]["authors"], ["Silvia Moreno-Garcia"])
        self.assertEqual(result[0]["cover_url"], rows[0]["cover"])
        self.assertEqual(result[0]["page_count"], 320)
        self.assertIsNone(result[1]["cover_url"])
        self.assertIsNone(result[1]["provider_id"])

    def test_cover_picker_uses_available_catalogs_without_a_google_key(self):
        literal = {**MATCH, "provider": "Literal", "provider_id": "sample-book", "cover_url": "https://assets.literal.club/cover/2/a.jpg"}
        library = {**MATCH, "cover_url": "https://covers.openlibrary.org/b/id/456-L.jpg"}
        unrelated = {**literal, "title": "Another book", "authors": ["Another author"], "cover_url": "https://assets.literal.club/cover/2/other.jpg"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(main, "literal_books_search", return_value=[literal, literal, unrelated]), patch.object(
            main, "open_library_cover_search", return_value=[library]
        ), patch.object(main, "google_books_search") as google, TestClient(main.app) as client:
            response = client.get("/api/catalog/covers", params={"q": "The Sample Book", "author": "A. Writer"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual([item["cover_url"] for item in response.json()], [literal["cover_url"], library["cover_url"]])
        google.assert_not_called()

    def test_cover_picker_survives_one_provider_failing_and_validates_isbn(self):
        literal = {**MATCH, "provider": "Literal", "isbn": "0061120081", "cover_url": "https://assets.literal.club/cover/2/a.jpg"}
        wrong = {**MATCH, "isbn": "9780140328721", "cover_url": "https://covers.openlibrary.org/b/id/999-L.jpg"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(main, "literal_books_search", return_value=[literal, wrong]), patch.object(
            main, "open_library_cover_search", side_effect=URLError("offline")
        ):
            result = main.search_covers("9780061120084", "")
            self.assertEqual([item["cover_url"] for item in result], [literal["cover_url"]])
            with self.assertRaises(HTTPException) as error:
                main.search_covers("9780061120085", "")
        self.assertEqual(error.exception.status_code, 422)

    def test_cover_picker_rejects_another_authors_same_title_without_a_match(self):
        wrong = {**MATCH, "title": "We Are All Witches", "authors": ["Mairi Kidd"],
                 "isbn": None, "cover_url": "https://example.org/wrong.jpg"}
        unrelated = {**wrong, "title": "We Are All Weird", "authors": ["Seth Godin"],
                     "cover_url": "https://example.org/unrelated.jpg"}
        unknown = {**wrong, "authors": [], "cover_url": "https://example.org/unknown.jpg"}
        right = {**wrong, "title": "We Are All Witches: Everyday Magic", "authors": ["Lida Pavlova"],
                 "cover_url": "https://example.org/right.jpg"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(
            main, "literal_books_search", return_value=[wrong, unrelated, unknown]
        ), patch.object(main, "open_library_cover_search", return_value=[]):
            self.assertEqual(main.search_covers("We Are All Witches", "Lida Pavlova"), [unknown])
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(
            main, "literal_books_search", return_value=[wrong, right]
        ), patch.object(main, "open_library_cover_search", return_value=[]):
            self.assertEqual(main.search_covers("We Are All Witches", "Lida Pavlova"), [right])

    def test_cover_picker_exact_isbn_takes_priority_over_author(self):
        edition = {**MATCH, "isbn": "9780061120084", "authors": ["A. Writer"],
                   "cover_url": "https://example.org/edition.jpg"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(
            main, "literal_books_search", return_value=[edition]
        ), patch.object(main, "open_library_cover_search", return_value=[]):
            self.assertEqual(main.search_covers("9780061120084", "Another Author"), [edition])

    def test_cover_picker_can_use_a_configured_google_key_if_other_catalogs_fail(self):
        google_match = {**MATCH, "provider": "Google Books", "provider_id": "google-id",
                        "cover_url": "https://books.google.com/books/content?id=google-id"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": "configured"}), patch.object(
            main, "literal_books_search", side_effect=URLError("offline")
        ), patch.object(main, "open_library_cover_search", side_effect=URLError("offline")), patch.object(
            main, "google_books_search", return_value=[google_match]
        ) as google:
            self.assertEqual(main.search_covers("The Sample Book", "A. Writer"), [google_match])
            google.assert_called_once_with("The Sample Book")
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(
            main, "literal_books_search", side_effect=URLError("offline")
        ), patch.object(main, "open_library_cover_search", side_effect=URLError("offline")):
            with self.assertRaises(HTTPException) as error:
                main.search_covers("The Sample Book", "A. Writer")
        self.assertEqual(error.exception.status_code, 503)

    def test_open_library_cover_picker_includes_edition_covers(self):
        work = {**MATCH, "isbn": None}
        editions = {"entries": [
            {"key": "/books/OL456M", "title": "The Sample Book", "covers": [789], "publish_date": "2021", "isbn_13": ["9780061120084"]},
            {"key": "/books/OL999M", "title": "No image", "covers": [-1]},
        ]}
        with patch.object(main, "open_library_search", return_value=[work]), patch.object(main, "fetch_json", return_value=editions):
            matches = main.open_library_cover_search("The Sample Book")
        self.assertEqual(len(matches), 2)
        self.assertEqual(matches[1]["provider_id"], "/books/OL456M")
        self.assertEqual(matches[1]["cover_url"], "https://covers.openlibrary.org/b/id/789-L.jpg?default=false")
        self.assertEqual(matches[1]["isbn"], "9780061120084")

    def test_new_book_can_use_literal_when_other_catalogs_are_down(self):
        book, tasks = self.add_book("The Sample Book")
        literal = {**MATCH, "provider": "Literal", "provider_id": "sample-book", "synopsis": "A synopsis.",
                   "cover_url": "https://assets.literal.club/cover/2/a.jpg"}
        with patch.dict(os.environ, {"GOOGLE_BOOKS_API_KEY": ""}), patch.object(main, "open_library_search", side_effect=URLError("offline")), patch.object(
            main, "literal_books_search", return_value=[literal]
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["cover_url"], literal["cover_url"])
        self.assertEqual(saved["metadata_source"], "Literal")
        self.assertEqual(saved["synopsis_source_url"], "https://literal.club/book/sample-book")

    def test_undecided_book_can_move_formats_without_losing_its_details(self):
        tasks = BackgroundTasks()
        book = main.create_book(main.BookCreate(title="The Sample Book", format="undecided"), tasks)
        self.assertEqual(main.get_book(book["id"])["format"], "undecided")

        # Choosing a format while metadata is still loading must not interrupt the lookup.
        moved = main.update_book(book["id"], main.BookUpdate(format="physical", expected_updated_at=book["updated_at"]))
        self.assertEqual(moved["lookup_status"], "pending")
        with patch.object(main, "search_catalog", return_value=[{**MATCH, "synopsis": "A synopsis."}]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["format"], "physical")
        self.assertEqual(saved["authors"], ["A. Writer"])
        self.assertEqual(saved["cover_url"], MATCH["cover_url"])
        self.assertEqual(saved["synopsis"], "A synopsis.")

        for target in ("undecided", "epub", "audiobook", "physical"):
            with self.subTest(target=target):
                saved = main.update_book(book["id"], main.BookUpdate(format=target, expected_updated_at=saved["updated_at"]))
                self.assertEqual(saved["format"], target)
                self.assertEqual(saved["synopsis"], "A synopsis.")
        self.assertEqual(len(main.list_books()), 1)
        with self.assertRaises(ValidationError):
            main.BookCreate(title="Book", format="invalid")

    def test_isbn_add_uses_the_exact_edition_and_saves_its_title(self):
        book, tasks = self.add_book("978-0-06-112008-4")
        self.assertEqual(book["isbn"], "9780061120084")
        wrong = {**MATCH, "title": "A different book", "isbn": "9780140328721", "synopsis": "Wrong."}
        correct = {**MATCH, "title": "The Right Book", "isbn": "0061120081", "synopsis": "Right."}
        with patch.object(main, "search_catalog", return_value=[wrong, correct]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "The Right Book")
        self.assertEqual(saved["isbn"], "9780061120084")
        self.assertEqual(saved["synopsis"], "Right.")
        self.assertEqual(saved["lookup_status"], "found")

    def test_title_and_isbn_are_saved_separately_and_find_the_exact_edition(self):
        title = "¿Por qué son tan lindos los caballos?"
        isbn = "9786319058208"
        book, tasks = self.add_book(f"{title} + 978-631-905820-8")
        self.assertEqual(book["title"], title)
        self.assertEqual(book["isbn"], isbn)
        match = {**MATCH, "title": title, "authors": ["Julieta Correa"], "isbn": isbn, "synopsis": "A synopsis."}
        wrong = {**MATCH, "title": "Another book", "isbn": "9780140328721"}
        with patch.object(main, "search_catalog", return_value=[wrong, match]) as search:
            asyncio.run(tasks())
        search.assert_called_once_with(isbn)
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], title)
        self.assertEqual(saved["isbn"], isbn)
        self.assertEqual(saved["authors"], ["Julieta Correa"])
        self.assertEqual(saved["lookup_status"], "found")

    def test_title_and_isbn_remain_available_when_no_match_is_found(self):
        book, tasks = self.add_book("A Missing Book + 978-631-905820-8")
        with patch.object(main, "search_catalog", return_value=[]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "A Missing Book")
        self.assertEqual(saved["isbn"], "9786319058208")
        self.assertEqual(saved["lookup_status"], "not_found")

    def test_title_and_isbn_do_not_silently_apply_a_different_book(self):
        book, tasks = self.add_book("A Different Title + 978-631-905820-8")
        match = {**MATCH, "title": "The Sample Book", "isbn": "9786319058208", "synopsis": "A synopsis."}
        with patch.object(main, "search_catalog", return_value=[match]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "A Different Title")
        self.assertEqual(saved["lookup_status"], "not_found")
        self.assertEqual(saved["authors"], [])

    def test_combined_query_supports_find_details_for_an_existing_book(self):
        match = {**MATCH, "isbn": "9786319058208"}
        with patch.object(main, "open_library_search", return_value=[match]) as search, patch.object(
            main, "literal_books_search", return_value=[]
        ), patch.object(main, "google_books_search", return_value=[]):
            results = main.search_catalog("¿Por qué son tan lindos los caballos? + 978-631-905820-8")
        search.assert_called_once_with("9786319058208")
        self.assertEqual(len(results), 1)
        self.assertTrue(results[0]["query_matches_isbn"])

    def test_title_and_isbn_parser_keeps_normal_titles_and_accepts_labels(self):
        for query in ("The Sample Book ISBN-13: 978-0-06-112008-4", "9780061120084 (The Sample Book)"):
            with self.subTest(query=query):
                self.assertEqual(main.split_book_query(query), ("The Sample Book", "9780061120084"))
        self.assertEqual(main.split_book_query("1984"), ("1984", None))
        self.assertEqual(main.split_book_query("The Sample Book 9780061120085"), ("The Sample Book 9780061120085", None))

    def test_isbn_search_requires_a_matching_valid_identifier(self):
        self.assertEqual(main.normalized_isbn("ISBN 978-0-06-112008-4"), "9780061120084")
        self.assertTrue(main.same_isbn("0061120081", "9780061120084"))
        self.assertIsNone(main.normalized_isbn("9780061120085"))
        self.assertIsNone(main.normalized_isbn("1984"))
        wrong = {**MATCH, "isbn": "9780140328721"}
        self.assertIsNone(main.choose_catalog_match("9780061120084", [wrong]))
        with patch.object(main, "google_books_search", return_value=[wrong]), patch.object(
            main, "open_library_search", return_value=[{**MATCH, "isbn": "0061120081"}]
        ), patch.object(main, "literal_books_search", return_value=[]):
            results = main.search_catalog("978-0-06-112008-4")
        self.assertEqual(len(results), 1)
        self.assertTrue(results[0]["query_matches_isbn"])
        with self.assertRaises(HTTPException) as error:
            self.add_book("9780061120085")
        self.assertEqual(error.exception.status_code, 422)

    def test_open_library_isbn_uses_the_edition_cover_and_page_count(self):
        work = {"docs": [{"key": "/works/OL123W", "title": "Work title", "isbn": ["9780061120084"], "number_of_pages_median": 200}]}
        edition = {"ISBN:9780061120084": {"title": "Edition title", "authors": [{"name": "A Writer"}], "number_of_pages": 321,
                   "publish_date": "2006", "cover": {"large": "https://covers.openlibrary.org/b/id/1-L.jpg"}}}
        with patch.object(main, "fetch_json", side_effect=[work, edition]):
            result = main.open_library_search("9780061120084")[0]
        self.assertEqual((result["title"], result["page_count"], result["published_date"]), ("Edition title", 321, "2006"))
        self.assertEqual(result["provider_id"], "/works/OL123W")

    def test_work_search_does_not_claim_a_random_edition_isbn_or_page_count(self):
        work = {"docs": [{"key": "/works/OL123W", "title": "A title", "isbn": ["9780061120084"], "number_of_pages_median": 200}]}
        with patch.object(main, "fetch_json", return_value=work):
            result = main.open_library_search("A title")[0]
        self.assertIsNone(result["isbn"])
        self.assertIsNone(result["page_count"])

    def test_ambiguous_title_and_supplemented_categories_are_safe(self):
        self.assertIsNone(main.choose_catalog_match('Shared title', [
            {**MATCH, 'title': 'Shared title', 'authors': ['First Author']},
            {**MATCH, 'title': 'Shared title', 'authors': ['Second Author']},
        ]))
        base = {**MATCH, 'categories': []}
        matching = {**MATCH, 'categories': ['Mystery', 'nyt:fiction=2023', 'Witches']}
        wrong = {**MATCH, 'authors': ['Other Author'], 'isbn': '9780140328721', 'categories': ['Politics']}
        self.assertEqual(main.sourced_categories(base, [matching, wrong]), ['Mystery', 'Witches'])

    def test_description_tags_require_words_present_in_the_description(self):
        self.assertEqual(main.description_evidence_tags('A gothic horror about witches and a vampire.'), ['Horror', 'Witches', 'Vampires'])
        self.assertEqual(main.description_evidence_tags('A woman enters a house.'), [])

    def test_genre_suggestions_do_not_save_without_review(self):
        book, _ = self.add_book()
        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = b'{"output_text":"{\\"genres\\":[\\"Mystery\\"]}"}'
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'test-only'}), patch.object(main, 'urlopen', return_value=response):
            result = main.suggest_genres(book['id'])
        self.assertEqual(result['genres'], ['Mystery'])
        self.assertEqual(main.get_book(book['id'])['genre_tags'], [])
        self.assertEqual(result['based_on_updated_at'], book['updated_at'])

    def test_color_proxy_allows_catalog_image_paths_only(self):
        response = MagicMock()
        response.__enter__.return_value = response
        response.headers.get_content_type.return_value = 'image/jpeg'
        response.read.return_value = b'jpeg'
        opener = MagicMock()
        opener.open.return_value = response
        for url in ['https://images-us.bookshop.org/ingram/9781684818815.jpg?width=600', 'https://assets.literal.club/production/covers/useruploads/abc123.jpeg', 'https://d28hgpri8am2if.cloudfront.net/book_images/onix/cvr9781508287087/turbulence-9781508287087_hr.jpg', 'https://oceano.mx/img/obra/media/27877.jpg']:
            with self.subTest(url=url), patch.object(main, 'get_book', return_value={'cover_url': url}), patch.object(main, 'build_opener', return_value=opener):
                self.assertEqual(main.cover_for_color('book').body, b'jpeg')
        for url in ['https://images-us.bookshop.org.evil.test/ingram/1.jpg', 'https://images-us.bookshop.org/private/secret', 'https://assets.literal.club/other/private', 'https://d28hgpri8am2if.cloudfront.net/book_images/onix/cvr9781508287087/other-9781508287088_hr.jpg', 'https://oceano.mx/other/private.jpg']:
            with self.subTest(url=url), patch.object(main, 'get_book', return_value={'cover_url': url}), self.assertRaises(HTTPException):
                main.cover_for_color('book')

        with patch.object(main, 'get_book', return_value={'cover_url': 'https://d28hgpri8am2if.cloudfront.net/book_images/onix/cvr9781508287087/turbulence-9781508287087_hr.jpg'}), patch.object(main, 'build_opener', return_value=opener):
            response.headers.get_content_type.return_value = 'text/plain'
            response.read.return_value = b'\xff\xd8\xffexample'
            self.assertEqual(main.cover_for_color('book').media_type, 'image/jpeg')

    def test_spine_color_saves_resets_and_does_not_interrupt_lookup(self):
        book, tasks = self.add_book()
        updated = main.update_book(book["id"], main.BookUpdate(spine_color="#d6a588"))
        self.assertEqual(updated["spine_color"], "#d6a588")
        self.assertEqual(updated["lookup_status"], "pending")
        with patch.object(main, "search_catalog", return_value=[{**MATCH, "synopsis": "A synopsis."}]):
            asyncio.run(tasks())
        self.assertEqual(main.get_book(book["id"])["spine_color"], "#d6a588")
        self.assertIsNone(main.update_book(book["id"], main.BookUpdate(spine_color=None))["spine_color"])
        with self.assertRaises(ValidationError):
            main.BookUpdate(spine_color="red; unsafe")

    def test_title_and_author_are_used_to_find_a_book_without_saving_the_keyword(self):
        book, tasks = self.add_book("Sido Colette")
        self.assertEqual(book["title"], "Sido Colette")
        sido = {**MATCH, "title": "Sido", "authors": ["Colette"]}
        wrong = {**MATCH, "title": "Sido", "authors": ["Another Writer"]}
        with patch.object(main, "search_catalog", return_value=[wrong, sido]), patch.object(
            main, "open_library_description", return_value="A catalog synopsis."
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "Sido")
        self.assertEqual(saved["authors"], ["Colette"])
        self.assertEqual(saved["lookup_status"], "found")
        self.assertEqual(saved["synopsis"], "A catalog synopsis.")

    def test_author_keyword_matches_first_last_full_names_and_accents(self):
        book = {**MATCH, "title": "Silver Nitrate", "authors": ["Silvia Moreno-García"]}
        for query in ("Silver Nitrate Silvia", "Silver Nitrate Garcia", "Silver Nitrate Moreno Garcia",
                      "Silver Nitrate by Silvia Moreno-García", "Silvia Silver Nitrate"):
            with self.subTest(query=query):
                self.assertEqual(main.choose_catalog_match(query, [book]), book)
        for query in ("Silver Nitrate Stephen", "Silver Nitrate Moreno Other", "Silver Nitrate Sil"):
            with self.subTest(query=query):
                self.assertIsNone(main.choose_catalog_match(query, [book]))

    def test_ambiguous_author_keyword_waits_for_a_manual_match(self):
        first = {**MATCH, "title": "Dune", "authors": ["Frank Herbert"]}
        second = {**MATCH, "title": "Dune", "authors": ["Brian Herbert"]}
        self.assertIsNone(main.choose_catalog_match("Dune Herbert", [first, second]))
        self.assertEqual(main.choose_catalog_match("Dune Frank Herbert", [first, second]), first)

    def test_exact_title_takes_precedence_over_a_possible_author_keyword(self):
        exact = {**MATCH, "title": "Love You", "authors": ["A Writer"]}
        shorter = {**MATCH, "title": "Love", "authors": ["You Author"]}
        self.assertEqual(main.choose_catalog_match("Love You", [shorter, exact]), exact)

    def test_unmatched_author_is_not_ignored_by_fuzzy_title_matching(self):
        title = "The Very Long Sample Book With An Extended Title"
        book = {**MATCH, "title": title, "authors": ["Someone Else"]}
        self.assertIsNone(main.choose_catalog_match(f"{title} King", [book]))

    def test_author_query_matches_are_marked_for_a_manual_choice(self):
        sido = {**MATCH, "title": "Sido", "authors": ["Colette"]}
        other = {**MATCH, "title": "Other", "authors": ["Colette"]}
        with patch.object(main, "google_books_search", return_value=[]), patch.object(
            main, "open_library_search", return_value=[sido, other]
        ), patch.object(main, "literal_books_search", return_value=[]):
            matches = main.search_catalog("Sido Colette")
        self.assertTrue(matches[0]["query_matches_title_and_author"])
        self.assertFalse(matches[1]["query_matches_title_and_author"])

    def test_edit_during_author_lookup_is_not_replaced(self):
        book, tasks = self.add_book("Sido Colette")
        sido = {**MATCH, "title": "Sido", "authors": ["Colette"]}

        def edit_during_search(_title):
            main.update_book(book["id"], main.BookUpdate(title="My chosen title"))
            return [sido]

        with patch.object(main, "search_catalog", side_effect=edit_during_search), patch.object(
            main, "open_library_description", return_value="A synopsis."
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "My chosen title")
        self.assertEqual(saved["lookup_status"], "edited")

    def test_unmatched_author_query_is_kept_for_manual_editing(self):
        book, tasks = self.add_book("Sido Unknown")
        with patch.object(main, "search_catalog", return_value=[{**MATCH, "title": "Sido", "authors": ["Colette"]}]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["title"], "Sido Unknown")
        self.assertEqual(saved["lookup_status"], "not_found")

    def test_open_library_work_exposes_the_catalog_title_and_description(self):
        with patch.object(main, "fetch_json", return_value={"title": "The Sample Book", "description": {"value": "A synopsis."}}) as fetch:
            result = main.catalog_description("/works/OL123W")
        self.assertEqual(result, {"title": "The Sample Book", "synopsis": "A synopsis."})
        fetch.assert_called_once_with("https://openlibrary.org/works/OL123W.json")

        with patch.object(main, "fetch_json") as fetch:
            self.assertEqual(main.catalog_description("https://example.com"), {"title": None, "synopsis": None})
        fetch.assert_not_called()

    def test_manual_edits_win_if_they_arrive_during_lookup(self):
        book, tasks = self.add_book()

        def edit_during_search(_title):
            main.update_book(book["id"], main.BookUpdate(authors=["My chosen author"], synopsis="My own notes."))
            return [dict(MATCH)]

        with patch.object(main, "search_catalog", side_effect=edit_during_search), patch.object(
            main, "open_library_description", return_value="A catalog synopsis."
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["authors"], ["My chosen author"])
        self.assertEqual(saved["synopsis"], "My own notes.")
        self.assertEqual(saved["lookup_status"], "edited")
        self.assertIsNone(saved["cover_url"])

    def test_changing_reading_status_does_not_cancel_lookup(self):
        book, tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(status="reading"))
        with patch.object(main, "search_catalog", return_value=[dict(MATCH)]), patch.object(
            main, "open_library_description", return_value="A synopsis."
        ):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["status"], "reading")
        self.assertEqual(saved["lookup_status"], "found")

    def test_unrelated_result_is_not_automatically_applied(self):
        book, tasks = self.add_book("Dune")
        with patch.object(main, "search_catalog", return_value=[{**MATCH, "title": "Dune Messiah"}]):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["lookup_status"], "not_found")
        self.assertIsNone(saved["metadata_source"])

    def test_unavailable_catalogs_leave_the_saved_book_intact(self):
        book, tasks = self.add_book()
        with patch.object(main, "google_books_search", side_effect=URLError("offline")), patch.object(
            main, "open_library_search", side_effect=URLError("offline")
        ):
            with self.assertLogs(main.__name__, level="ERROR"):
                asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["lookup_status"], "unavailable")
        self.assertEqual(saved["title"], "The Sample Book")

    def test_existing_database_gains_lookup_status_without_losing_books(self):
        with sqlite3.connect(main.DB_PATH) as db:
            db.execute("DROP TABLE books")
            db.execute("CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT NOT NULL)")
            db.execute("INSERT INTO books (id, title) VALUES ('existing', 'Already saved')")
        main.initialize_db()
        with sqlite3.connect(main.DB_PATH) as db:
            row = db.execute("SELECT title, lookup_status FROM books WHERE id = 'existing'").fetchone()
        self.assertEqual(row, ("Already saved", "idle"))

    def test_migration_preserves_a_previously_edited_empty_description(self):
        with sqlite3.connect(main.DB_PATH) as db:
            db.execute("DROP TABLE books")
            db.execute("CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT NOT NULL, lookup_status TEXT, synopsis TEXT)")
            db.execute("INSERT INTO books (id, title, lookup_status) VALUES ('edited', 'A Book', 'edited')")
            db.execute("INSERT INTO books (id, title, lookup_status) VALUES ('found', 'Another Book', 'found')")
        main.initialize_db()
        with sqlite3.connect(main.DB_PATH) as db:
            flags = dict(db.execute("SELECT id, synopsis_manually_edited FROM books"))
        self.assertEqual(flags, {"edited": 1, "found": 0})

    def test_existing_book_can_fill_missing_description_without_replacing_edits(self):
        book, _tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(metadata_source="Open Library", metadata_id="/works/OL123W"))
        with patch.object(main, "open_library_description", return_value="A description."):
            saved = main.fill_saved_description(book["id"])
        self.assertEqual(saved["synopsis"], "A description.")

        main.update_book(book["id"], main.BookUpdate(synopsis="My description."))
        with patch.object(main, "open_library_description", return_value="A different description."):
            saved = main.fill_saved_description(book["id"])
        self.assertEqual(saved["synopsis"], "My description.")
        self.assertIsNone(saved["synopsis_source"])

    def test_new_book_uses_literal_if_open_library_has_no_description(self):
        book, tasks = self.add_book()
        fallback = {"synopsis": "A second catalog synopsis.", "source": "Literal", "url": "https://literal.club/book/sample"}
        with patch.object(main, "search_catalog", return_value=[dict(MATCH)]), patch.object(
            main, "open_library_description", return_value=None
        ), patch.object(main, "literal_description", return_value=fallback):
            asyncio.run(tasks())
        saved = main.get_book(book["id"])
        self.assertEqual(saved["synopsis"], fallback["synopsis"])
        self.assertEqual(saved["synopsis_source"], "Literal")
        self.assertEqual(saved["synopsis_source_url"], fallback["url"])
        self.assertEqual(saved["metadata_source"], "Open Library")

    def test_literal_requires_matching_title_and_author_or_exact_isbn(self):
        wrong = {"title": "The Sample Book", "authors": [{"name": "Someone Else"}],
                 "isbn10": "1234567890", "description": "Wrong author", "slug": "wrong"}
        correct = {"title": "The Sample Book", "authors": [{"name": "A Writer"}],
                   "isbn10": "9999999999", "description": "The right story", "slug": "right"}
        with patch.object(main, "literal_query", side_effect=[{"bookByIsbn": wrong}, {"searchBookV2": [wrong, correct]}, {"bookBySlug": correct}]):
            found = main.literal_description("The Sample Book", ["A. Writer"], "1234567890")
        self.assertEqual(found["synopsis"], "The right story")
        self.assertEqual(found["url"], "https://literal.club/book/right")

        with patch.object(main, "literal_query", return_value={"searchBookV2": [wrong]}):
            self.assertIsNone(main.literal_description("The Sample Book", ["A. Writer"], None))

    def test_literal_matches_ampersand_title_variant(self):
        book = {"title": "Amber & Dusk", "authors": [{"name": "Lyra Selene"}],
                "description": "A matching synopsis.", "slug": "amber-and-dusk"}
        with patch.object(main, "literal_query", side_effect=[{"searchBookV2": []}, {"searchBookV2": [book]}, {"bookBySlug": book}]) as query:
            found = main.literal_description("Amber and Dusk", ["Lyra Selene"], None)
        self.assertEqual(found["synopsis"], "A matching synopsis.")
        self.assertEqual(query.call_args_list[1].args[1], {"term": "Amber & Dusk"})

    def test_fallback_does_not_overwrite_a_concurrent_synopsis_edit(self):
        book, _tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(authors=["A. Writer"], metadata_source="Open Library", metadata_id="/works/OL123W"))

        def edit_during_lookup(*_args):
            main.update_book(book["id"], main.BookUpdate(synopsis="My own notes."))
            return {"synopsis": "An automatic synopsis.", "source": "Literal", "url": None}

        with patch.object(main, "open_library_description", return_value=None), patch.object(
            main, "literal_description", side_effect=edit_during_lookup
        ):
            saved = main.fill_saved_description(book["id"])
        self.assertEqual(saved["synopsis"], "My own notes.")
        self.assertIsNone(saved["synopsis_source"])

    def test_fallback_does_not_apply_after_the_book_identity_changes(self):
        book, _tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(authors=["A. Writer"], metadata_source="Open Library", metadata_id="/works/OL123W"))

        def change_match_during_lookup(*_args):
            main.update_book(book["id"], main.BookUpdate(title="Another Book", metadata_source="Open Library", metadata_id="/works/OL456W"))
            return {"synopsis": "The old book's synopsis.", "source": "Literal", "url": None}

        with patch.object(main, "open_library_description", return_value=None), patch.object(
            main, "literal_description", side_effect=change_match_during_lookup
        ):
            saved = main.fill_saved_description(book["id"])
        self.assertEqual(saved["title"], "Another Book")
        self.assertIsNone(saved["synopsis"])

    def test_user_can_edit_book_details_and_still_get_a_missing_description(self):
        book, _tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(metadata_source="Open Library", metadata_id="/works/OL123W"))
        main.update_book(book["id"], main.BookUpdate(title="A Corrected Title", authors=["A. Writer"]))
        fallback = {"synopsis": "A matching synopsis.", "source": "Literal", "url": None}
        with patch.object(main, "open_library_description") as old_catalog, patch.object(
            main, "literal_description", return_value=fallback
        ):
            saved = main.fill_saved_description(book["id"])
        old_catalog.assert_not_called()
        self.assertEqual(saved["title"], "A Corrected Title")
        self.assertEqual(saved["synopsis"], "A matching synopsis.")

    def test_deliberately_cleared_description_is_not_refilled(self):
        book, _tasks = self.add_book()
        main.update_book(book["id"], main.BookUpdate(synopsis="Catalog description.", metadata_source="Open Library", metadata_id="/works/OL123W"))
        main.update_book(book["id"], main.BookUpdate(synopsis=None))
        with patch.object(main, "find_description") as search:
            saved = main.fill_saved_description(book["id"])
        search.assert_not_called()
        self.assertIsNone(saved["synopsis"])

    def test_spine_image_is_saved_without_changing_the_cover(self):
        book, _tasks = self.add_book()
        saved = main.update_book(book["id"], main.BookUpdate(spine_image="https://example.org/spine.jpg"))
        self.assertEqual(saved["spine_image"], "https://example.org/spine.jpg")
        self.assertIsNone(saved["cover_url"])

    def test_color_proxy_only_fetches_trusted_catalog_cover_urls(self):
        blocked = [
            "http://books.google.com/books/content?id=1",
            "https://books.google.com.evil.example/books/content?id=1",
            "https://books.google.com:8443/books/content?id=1",
            "https://127.0.0.1/books/content?id=1",
            "https://books.google.com/another/path",
            "https://assets.literal.club.evil.example/cover/2/a.jpg",
            "https://assets.literal.club/not-a-cover/a.jpg",
            "https://assets.literal.club/cover/2/a.svg",
        ]
        with patch.object(main, "build_opener") as opener:
            for url in blocked:
                with self.subTest(url=url), patch.object(main, "get_book", return_value={"cover_url": url}):
                    with self.assertRaises(HTTPException):
                        main.cover_for_color("book-id")
            opener.assert_not_called()

        response = MagicMock()
        response.__enter__.return_value = response
        response.headers.get_content_type.return_value = "image/jpeg"
        response.read.return_value = b"cover bytes"
        for url in ("https://books.google.com/books/content?id=1", "https://assets.literal.club/cover/2/a.jpg"):
            with self.subTest(url=url), patch.object(main, "get_book", return_value={"cover_url": url}), patch.object(main, "build_opener") as opener:
                opener.return_value.open.return_value = response
                result = main.cover_for_color("book-id")
            self.assertEqual(result.body, b"cover bytes")
            self.assertEqual(result.media_type, "image/jpeg")
        self.assertIsNone(main.NoCoverRedirects().redirect_request(None, None, 302, "", {}, "https://example.org"))


if __name__ == "__main__":
    unittest.main()
