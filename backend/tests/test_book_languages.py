import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import BackgroundTasks

import main


class BookLanguageTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {"TBR_LOCAL": "1"})
        self.environment.start()
        self.temporary = tempfile.TemporaryDirectory()
        self.old_dir, self.old_path = main.DATA_DIR, main.DB_PATH
        main.DATA_DIR = Path(self.temporary.name)
        main.DB_PATH = main.DATA_DIR / "books.sqlite3"
        main.initialize_db()

    def tearDown(self):
        main.DATA_DIR, main.DB_PATH = self.old_dir, self.old_path
        self.temporary.cleanup()
        self.environment.stop()

    def add_book(self):
        book = main.create_book(main.BookCreate(title="The Sample Book", format="physical"), BackgroundTasks())
        return main.update_book(book["id"], main.BookUpdate(authors=["A Writer"], isbn="9781250818119", metadata_source="Open Library", metadata_id="/works/OL123W"))

    def test_language_codes_and_ambiguous_records(self):
        self.assertEqual(main.language_from_codes([{"key": "/languages/fre"}]), "fr")
        self.assertEqual(main.language_from_codes(["spa"]), "es")
        self.assertEqual(main.language_from_codes(["deu"]), "other")
        self.assertIsNone(main.language_from_codes(["eng", "spa"]))
        self.assertIsNone(main.language_from_codes(["eng", "mul"]))
        self.assertIsNone(main.language_from_codes(["und"]))

    def test_matching_isbn_edition_supplies_language(self):
        book = self.add_book()
        edition = {"title": "The Sample Book", "works": [{"key": "/works/OL123W"}], "languages": [{"key": "/languages/spa"}]}
        with patch.object(main, "fetch_json", return_value=edition):
            updated = main.detect_book_language(book["id"])
        self.assertEqual(updated["language"], "es")
        self.assertIsNotNone(updated["language_checked_at"])

    def test_wrong_isbn_edition_is_not_used(self):
        book = self.add_book()
        wrong = {"title": "Another Book", "languages": [{"key": "/languages/fre"}]}
        search = {"docs": [{"author_name": ["A Writer"], "editions": {"docs": [{"title": "The Sample Book", "language": ["eng"]}]}}]}
        with patch.object(main, "fetch_json", side_effect=[wrong, search]):
            self.assertEqual(main.find_book_language(book), "en")
        with patch.object(main, "fetch_json", side_effect=[wrong, {"docs": []}]):
            self.assertIsNone(main.find_book_language(book))

    def test_search_does_not_use_a_different_authors_edition(self):
        book = self.add_book()
        wrong = {"title": "A Different Title", "languages": [{"key": "/languages/fre"}]}
        search = {"docs": [{"author_name": ["Someone Else"], "editions": {"docs": [{"title": "The Sample Book", "language": ["eng"]}]}}]}
        with patch.object(main, "fetch_json", side_effect=[wrong, search]):
            self.assertIsNone(main.find_book_language(book))

    def test_manual_choice_and_concurrent_edits_are_preserved(self):
        book = self.add_book()

        def choose_during_lookup(_book):
            main.update_book(book["id"], main.BookUpdate(language="fr"))
            return "en"

        with patch.object(main, "find_book_language", side_effect=choose_during_lookup):
            updated = main.detect_book_language(book["id"])
        self.assertEqual(updated["language"], "fr")
        with patch.object(main, "find_book_language") as lookup:
            self.assertEqual(main.detect_book_language(book["id"])["language"], "fr")
            lookup.assert_not_called()

    def test_unknown_language_is_kept_and_can_be_set_manually(self):
        book = self.add_book()
        with patch.object(main, "find_book_language", return_value=None):
            unknown = main.detect_book_language(book["id"])
        self.assertIsNone(unknown["language"])
        self.assertIsNotNone(unknown["language_checked_at"])
        updated = main.update_book(book["id"], main.BookUpdate(language="es", expected_updated_at=unknown["updated_at"]))
        self.assertEqual(updated["language"], "es")


if __name__ == "__main__":
    unittest.main()
