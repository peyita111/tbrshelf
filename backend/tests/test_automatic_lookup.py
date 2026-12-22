import asyncio
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

from fastapi import BackgroundTasks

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

    def test_spine_image_is_saved_without_changing_the_cover(self):
        book, _tasks = self.add_book()
        saved = main.update_book(book["id"], main.BookUpdate(spine_image="https://example.org/spine.jpg"))
        self.assertEqual(saved["spine_image"], "https://example.org/spine.jpg")
        self.assertIsNone(saved["cover_url"])


if __name__ == "__main__":
    unittest.main()
