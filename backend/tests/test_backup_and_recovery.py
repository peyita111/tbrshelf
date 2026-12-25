import base64
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import BackgroundTasks, HTTPException
from fastapi.testclient import TestClient

import main


class BackupAndRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {'TBR_LOCAL': '1'}, clear=True)
        self.env.start()
        self.directory = tempfile.TemporaryDirectory()
        self.old_dir, self.old_db = main.DATA_DIR, main.DB_PATH
        main.DATA_DIR = Path(self.directory.name)
        main.DB_PATH = main.DATA_DIR / 'books.sqlite3'
        main.initialize_db()

    def tearDown(self):
        main.DATA_DIR, main.DB_PATH = self.old_dir, self.old_db
        self.directory.cleanup()
        self.env.stop()

    def test_delete_restore_keeps_metadata_and_uploaded_cover(self):
        book = main.create_book(main.BookCreate(title='A test story', format='epub'), BackgroundTasks())
        image = b'\x89PNG\r\n\x1a\nexample-image-bytes'
        with TestClient(main.app) as client:
            upload = client.put(f"/api/books/{book['id']}/uploaded-cover", content=image, headers={'Content-Type': 'image/png'})
            self.assertEqual(upload.status_code, 200)
            book = upload.json()
            self.assertEqual(client.delete(f"/api/books/{book['id']}").status_code, 204)
            self.assertEqual(client.get('/api/books').json(), [])
            self.assertEqual(client.get('/api/trash').json()[0]['title'], 'A test story')
            restored = client.post(f"/api/trash/{book['id']}/restore")
            self.assertEqual(restored.status_code, 200)
            self.assertEqual(restored.json()['format'], 'epub')
            self.assertEqual(client.get(book['cover_url']).content, image)
            self.assertEqual(client.get('/api/trash').json(), [])

    def test_backup_restore_detects_concurrent_changes_and_keeps_other_books(self):
        saved = main.create_book(main.BookCreate(title='Saved', format='physical'), BackgroundTasks())
        other = main.create_book(main.BookCreate(title='Other', format='physical'), BackgroundTasks())
        changed = main.update_book(saved['id'], main.BookUpdate(title='Changed', expected_updated_at=saved['updated_at']))
        payload = main.RestoreBook(book=main.BackupBook(**saved), expected_updated_at=saved['updated_at'])
        with self.assertRaises(HTTPException) as conflict:
            main.restore_backup_book(payload)
        self.assertEqual(conflict.exception.status_code, 409)
        payload.expected_updated_at = changed['updated_at']
        restored = main.restore_backup_book(payload)
        self.assertEqual(restored['title'], 'Saved')
        self.assertEqual(main.get_book(other['id'])['title'], 'Other')

    def test_backup_cover_is_required_and_validated(self):
        book = main.create_book(main.BookCreate(title='Cover test', format='physical'), BackgroundTasks())
        book['cover_url'] = f"/api/books/{book['id']}/uploaded-cover?v=123"
        payload = main.RestoreBook(book=main.BackupBook(**book), expected_updated_at=book['updated_at'])
        with self.assertRaises(HTTPException):
            main.restore_backup_book(payload)
        payload.image_base64 = base64.b64encode(b'not an image').decode()
        with self.assertRaises(HTTPException):
            main.restore_backup_book(payload)


if __name__ == '__main__':
    unittest.main()
