import json
import os
import unittest
from contextlib import contextmanager
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError

from fastapi import HTTPException
from fastapi.testclient import TestClient

import main
from scripts.prepare_online_migration import COLUMNS, sql_for_books


CONFIG = {
    "TBR_HOSTED": "1",
    "DATABASE_URL": "postgresql://example.invalid/test",
    "SUPABASE_URL": "https://example.supabase.co",
    "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_test",
    "SHELF_OWNER_USER_ID": "b0e10cd5-6d44-4aba-996d-941087034122",
}


@main.app.post("/api/testing-write")
def test_write_route():
    return {"written": True}


class HostedAccessTests(unittest.TestCase):
    def test_misconfigured_host_fails_closed_for_reads_and_writes(self):
        for environment in ({}, {"VERCEL": "1"}):
            with self.subTest(environment=environment), patch.dict(os.environ, environment, clear=True), TestClient(main.app) as client:
                self.assertEqual(client.get("/api/health").status_code, 503)
                self.assertEqual(client.post("/api/testing-write").status_code, 503)

    def test_only_owner_can_use_any_write_route(self):
        with patch.dict(os.environ, CONFIG, clear=True), patch.object(main, "is_owner", side_effect=lambda token: token == "Bearer owner"), TestClient(main.app) as client:
            self.assertEqual(client.get("/api/health").status_code, 200)
            for method, path in (("post", "/api/testing-write"), ("patch", "/api/books/1"), ("delete", "/api/books/1")):
                with self.subTest(method=method):
                    self.assertEqual(getattr(client, method)(path).status_code, 401)
                    self.assertEqual(getattr(client, method)(path, headers={"Authorization": "Bearer other"}).status_code, 401)
            self.assertEqual(client.post("/api/books", json={"title": "A book", "format": "undecided"}).status_code, 401)
            self.assertEqual(client.post("/api/catalog/preview", json={"title": "A book"}).status_code, 401)
            self.assertEqual(client.patch("/api/books/1", json={"format": "undecided"}).status_code, 401)
            self.assertEqual(client.post("/api/books/1/detect-language").status_code, 401)
            self.assertEqual(client.put("/api/books/1/uploaded-cover", content=b"image", headers={"Content-Type": "image/png"}).status_code, 401)
            self.assertEqual(client.get('/api/trash').status_code, 401)
            self.assertEqual(client.post('/api/trash/example/restore').status_code, 401)
            self.assertEqual(client.post('/api/backup/restore-book', json={}).status_code, 401)
            self.assertEqual(client.post("/api/testing-write", headers={"Authorization": "Bearer owner"}).status_code, 200)
            self.assertEqual(client.get("/api/access").json(), {"can_edit": False, "auth_required": True})
            self.assertEqual(client.get("/api/access", headers={"Authorization": "Bearer owner"}).json(), {"can_edit": True, "auth_required": True})

    def test_owner_token_is_validated_by_supabase_and_must_match_user_id(self):
        response = MagicMock()
        response.__enter__.return_value = response
        response.read.return_value = json.dumps({"id": CONFIG["SHELF_OWNER_USER_ID"]}).encode()
        with patch.dict(os.environ, CONFIG, clear=True), patch.object(main, "urlopen", return_value=response) as call:
            self.assertFalse(main.is_owner(None))
            self.assertFalse(main.is_owner("Basic owner"))
            self.assertTrue(main.is_owner("Bearer verified-token"))
            request = call.call_args.args[0]
            self.assertEqual(request.full_url, CONFIG["SUPABASE_URL"] + "/auth/v1/user")
            self.assertEqual(request.get_header("Authorization"), "Bearer verified-token")
            response.read.return_value = json.dumps({"id": "11111111-1111-1111-1111-111111111111"}).encode()
            self.assertFalse(main.is_owner("Bearer valid-other-user"))
            call.side_effect = HTTPError(request.full_url, 401, "expired", {}, None)
            self.assertFalse(main.is_owner("Bearer expired"))

    def test_invalid_auth_provider_url_does_not_enable_online_mode(self):
        config = {**CONFIG, "SUPABASE_URL": "https://example.supabase.co.attacker.example"}
        with patch.dict(os.environ, config, clear=True):
            self.assertIsNone(main.hosted_configuration())

    def test_database_password_is_encoded_and_missing_password_fails_closed(self):
        config = {**CONFIG, "DATABASE_URL": "postgresql://postgres:[YOUR-PASSWORD]@db.example/postgres"}
        with patch.dict(os.environ, config, clear=True):
            self.assertIsNone(main.hosted_configuration())
            with patch.dict(os.environ, {"DATABASE_PASSWORD": "space @ /?"}):
                self.assertEqual(main.database_connection_string(), "postgresql://postgres:space%20%40%20%2F%3F@db.example/postgres")
                self.assertIsNotNone(main.hosted_configuration())

    def test_diagnostics_name_missing_settings_without_logging_credentials(self):
        config = {**CONFIG, "SUPABASE_URL": "not-a-valid-project-url", "DATABASE_URL": "postgres://example:[YOUR-PASSWORD]@host/db"}
        with patch.dict(os.environ, config, clear=True), self.assertLogs("main", level="WARNING") as logs:
            self.assertIsNone(main.hosted_configuration())
        self.assertIn("SUPABASE_URL", logs.output[0])
        self.assertIn("DATABASE_PASSWORD", logs.output[0])
        self.assertNotIn("not-a-valid-project-url", logs.output[0])
        self.assertNotIn("postgres://", logs.output[0])

    def test_database_connection_checks_do_not_log_connection_details_or_password(self):
        config = {
            **CONFIG,
            "DATABASE_URL": "postgresql://postgres.example:[YOUR-PASSWORD]@pooler.example/postgres",
            "DATABASE_PASSWORD": " secret-password ",
        }
        with patch.dict(os.environ, config, clear=True), self.assertLogs("main", level="WARNING") as logs:
            main.log_database_connection_diagnostics()
        self.assertIn("expected_pooler_user=True", logs.output[0])
        self.assertIn("password_has_outer_whitespace=True", logs.output[0])
        self.assertNotIn("secret-password", logs.output[0])
        self.assertNotIn("postgresql://", logs.output[0])

    def test_postgres_queries_use_null_safe_comparisons(self):
        raw = MagicMock()
        db = main.PostgresConnection(raw)
        db.execute("SELECT * FROM books WHERE id = ? AND title IS ? AND isbn IS ?", ("1", "Title", None))
        raw.execute.assert_called_once_with(
            "SELECT * FROM books WHERE id = %s AND title IS NOT DISTINCT FROM %s AND isbn IS NOT DISTINCT FROM %s",
            ("1", "Title", None),
        )

    def test_first_hosted_color_edit_adds_only_the_optional_column(self):
        db = MagicMock()
        cursor = db.execute.return_value
        cursor.rowcount = 1
        cursor.fetchone.side_effect = [None, {"id": "1", "authors": "[]", "genre_tags": "[]", "spine_color": "#d6a588"}]

        @contextmanager
        def connection():
            yield db

        with patch.dict(os.environ, CONFIG, clear=True), patch.object(main, "connect_db", connection):
            result = main.update_book("1", main.BookUpdate(spine_color="#d6a588"))
        self.assertEqual(result["spine_color"], "#d6a588")
        queries = [call.args[0] for call in db.execute.call_args_list]
        self.assertIn("ALTER TABLE public.books ADD COLUMN IF NOT EXISTS spine_color TEXT", queries)
        self.assertFalse(any("DROP " in query or "DELETE " in query for query in queries))

    def test_hosted_language_migration_only_adds_missing_columns(self):
        db = MagicMock()
        db.execute.return_value.fetchall.return_value = [{"column_name": "language"}]
        with patch.dict(os.environ, CONFIG, clear=True):
            main.ensure_language_columns(db)
        queries = [call.args[0] for call in db.execute.call_args_list]
        self.assertIn("ALTER TABLE public.books ADD COLUMN IF NOT EXISTS language_checked_at TEXT", queries)
        self.assertNotIn("ALTER TABLE public.books ADD COLUMN IF NOT EXISTS language TEXT", queries)
        self.assertFalse(any("DROP " in query or "DELETE " in query for query in queries))

    def test_uploaded_cover_table_is_private_in_hosted_mode(self):
        db = MagicMock()
        db.execute.return_value.fetchone.return_value = {"name": None}
        with patch.dict(os.environ, CONFIG, clear=True):
            main.ensure_cover_uploads_table(db)
        queries = [call.args[0] for call in db.execute.call_args_list]
        self.assertTrue(any("CREATE TABLE IF NOT EXISTS public.book_cover_uploads" in query for query in queries))
        self.assertIn("ALTER TABLE public.book_cover_uploads ENABLE ROW LEVEL SECURITY", queries)
        self.assertIn("REVOKE ALL ON TABLE public.book_cover_uploads FROM PUBLIC, anon, authenticated", queries)

    def test_color_edit_reports_a_missing_database_permission(self):
        class NoAlterPermission(Exception):
            sqlstate = "42501"

        db = MagicMock()
        db.execute.return_value.fetchone.return_value = None

        def execute(sql, values=()):
            if sql.startswith("ALTER TABLE"):
                raise NoAlterPermission()
            return db.execute.return_value

        db.execute.side_effect = execute

        @contextmanager
        def connection():
            yield db

        with patch.dict(os.environ, CONFIG, clear=True), patch.object(main, "connect_db", connection):
            with self.assertRaises(HTTPException) as error:
                main.update_book("1", main.BookUpdate(spine_color="#d6a588"))
        self.assertEqual(error.exception.status_code, 503)
        self.assertIn("one-time database update", error.exception.detail)
        self.assertFalse(any(call.args[0].startswith("UPDATE") for call in db.execute.call_args_list))

    def test_import_quotes_text_and_locks_down_direct_table_access(self):
        row = {name: None for name in COLUMNS}
        row.update(id="1", title="Author's book'; DROP TABLE books; --", authors="[]", format="physical", status="to_read", genre_tags="[]", genre_source="manual", lookup_status="idle", added_at="now", updated_at="now", synopsis_manually_edited=0)
        sql = sql_for_books([row])
        self.assertIn("Author''s book''; DROP TABLE books; --", sql)
        self.assertIn("ALTER TABLE public.books ENABLE ROW LEVEL SECURITY", sql)
        self.assertIn("REVOKE ALL ON TABLE public.books FROM PUBLIC, anon, authenticated", sql)
        self.assertIn("public.books already exists; refusing to overwrite it", sql)
        self.assertIn("<> 1", sql)


if __name__ == "__main__":
    unittest.main()
