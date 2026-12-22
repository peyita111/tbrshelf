import asyncio
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import URLError

from fastapi import BackgroundTasks, HTTPException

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

    def add_book(self, title="The Sample Book"):
        tasks = BackgroundTasks()
        book = main.create_book(main.BookCreate(title=title, format="physical"), tasks)
        return book, tasks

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

    def test_color_proxy_only_fetches_google_books_cover_urls(self):
        blocked = [
            "http://books.google.com/books/content?id=1",
            "https://books.google.com.evil.example/books/content?id=1",
            "https://books.google.com:8443/books/content?id=1",
            "https://127.0.0.1/books/content?id=1",
            "https://books.google.com/another/path",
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
        with patch.object(main, "get_book", return_value={"cover_url": "https://books.google.com/books/content?id=1"}), patch.object(main, "build_opener") as opener:
            opener.return_value.open.return_value = response
            result = main.cover_for_color("book-id")
        self.assertEqual(result.body, b"cover bytes")
        self.assertEqual(result.media_type, "image/jpeg")
        self.assertIsNone(main.NoCoverRedirects().redirect_request(None, None, 302, "", {}, "https://example.org"))


if __name__ == "__main__":
    unittest.main()
