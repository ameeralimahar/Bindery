"""Backend hardening tests: health, CORS, upload limits, rate limit, sanitizers.

Run:  python tests/test_backend.py
These tests import the FastAPI app, so they need the backend dependencies.
Heavy converters (LibreOffice, OCR, pdf2docx) are not required.
"""
import io
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

# Keep limits small and deterministic before the app module is imported.
os.environ["MAX_UPLOAD_MB"] = "1"
os.environ["MAX_TOTAL_UPLOAD_MB"] = "2"
os.environ["MAX_FILES_PER_REQUEST"] = "3"
os.environ["RATE_LIMIT_PER_MIN"] = "1000"
os.environ["ALLOWED_ORIGINS"] = "https://pagitools.com,https://www.pagitools.com,https://bindery.work.gd,https://www.bindery.work.gd,http://localhost:4321"
os.environ["MAX_CONCURRENT_JOBS"] = "1"
os.environ["USAGE_DB"] = str(Path(__file__).resolve().parent / "_usage_test.sqlite")
os.environ["LOG_DIR"] = str(Path(__file__).resolve().parent / "_log_test")

from fastapi.testclient import TestClient  # noqa: E402

from backend.main import (  # noqa: E402
    LIMITER,
    USAGE_LIMITER,
    TOOLS,
    app,
    clamp_options,
    sanitize_filename,
)
from backend.usage import reset_for_tests, rows as usage_rows  # noqa: E402

client = TestClient(app)


def _tiny_pdf() -> bytes:
    import fitz
    doc = fitz.open()
    doc.new_page()
    data = doc.tobytes()
    doc.close()
    return data


class HealthTests(unittest.TestCase):
    def test_health_ok(self):
        r = client.get("/api/health")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"ok": True})


class CorsTests(unittest.TestCase):
    def test_preflight_allows_configured_origin(self):
        r = client.options(
            "/api/run/merge",
            headers={
                "Origin": "https://bindery.work.gd",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
        self.assertIn(r.status_code, (200, 204))
        self.assertEqual(r.headers.get("access-control-allow-origin"), "https://bindery.work.gd")
        allow_methods = r.headers.get("access-control-allow-methods", "")
        for method in ("GET", "POST", "OPTIONS"):
            self.assertIn(method, allow_methods)

    def test_get_exposes_download_headers(self):
        r = client.get("/api/health", headers={"Origin": "https://www.bindery.work.gd"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get("access-control-allow-origin"), "https://www.bindery.work.gd")
        exposed = r.headers.get("access-control-expose-headers", "")
        self.assertIn("X-Filename", exposed)
        self.assertIn("Content-Disposition", exposed)

    def test_pagitools_origins_are_allowed(self):
        for origin in ("https://pagitools.com", "https://www.pagitools.com"):
            r = client.get("/api/health", headers={"Origin": origin})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.headers.get("access-control-allow-origin"), origin)

    def test_unknown_origin_is_not_reflected(self):
        r = client.get("/api/health", headers={"Origin": "https://evil.example"})
        self.assertEqual(r.status_code, 200)
        self.assertNotEqual(r.headers.get("access-control-allow-origin"), "https://evil.example")
        self.assertNotEqual(r.headers.get("access-control-allow-origin"), "*")


class UploadLimitTests(unittest.TestCase):
    def test_content_length_over_total_is_rejected_early(self):
        r = client.post(
            "/api/run/compress",
            content=b"x" * (4 * 1024 * 1024),
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(r.status_code, 413)
        self.assertEqual(r.json()["detail"], "Upload too large")

    def test_oversized_file_is_rejected_while_streaming(self):
        big = b"%PDF-1.4\n" + b"a" * (1024 * 1024 + 50)
        r = client.post(
            "/api/run/compress",
            files={"files": ("big.pdf", io.BytesIO(big), "application/pdf")},
            data={"options": "{}"},
        )
        self.assertEqual(r.status_code, 413)

    def test_too_many_files_are_rejected(self):
        pdf = _tiny_pdf()
        files = [("files", (f"{i}.pdf", io.BytesIO(pdf), "application/pdf")) for i in range(4)]
        r = client.post("/api/run/merge", files=files, data={"options": "{}"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Too many files", r.json()["detail"])

    def test_thumbs_rejects_oversized_upload(self):
        big = b"%PDF-1.4\n" + b"a" * (1024 * 1024 + 50)
        r = client.post(
            "/api/thumbs",
            files={"file": ("big.pdf", io.BytesIO(big), "application/pdf")},
        )
        self.assertEqual(r.status_code, 413)


class RateLimitTests(unittest.TestCase):
    def test_run_is_rate_limited_per_ip(self):
        pdf = _tiny_pdf()
        headers = {"X-Forwarded-For": "203.0.113.9"}
        previous = LIMITER.limit
        LIMITER.limit = 5
        last = None
        try:
            for _ in range(6):
                last = client.post(
                    "/api/thumbs",
                    files={"file": ("tiny.pdf", io.BytesIO(pdf), "application/pdf")},
                    headers=headers,
                )
        finally:
            LIMITER.limit = previous
        self.assertEqual(last.status_code, 429)
        self.assertEqual(last.json()["detail"], "Too many requests")

    def test_health_is_not_rate_limited(self):
        headers = {"X-Real-IP": "203.0.113.10"}
        for _ in range(8):
            r = client.get("/api/health", headers=headers)
            self.assertEqual(r.status_code, 200)

    def test_usage_pings_do_not_consume_job_budget(self):
        pdf = _tiny_pdf()
        headers = {"X-Forwarded-For": "203.0.113.11"}
        previous_jobs = LIMITER.limit
        previous_usage = USAGE_LIMITER.limit
        LIMITER.limit = 2
        USAGE_LIMITER.limit = 3
        try:
            for _ in range(3):
                r = client.post("/api/usage", json={"tool": "merge"}, headers=headers)
                self.assertEqual(r.status_code, 200)
            blocked = client.post("/api/usage", json={"tool": "merge"}, headers=headers)
            self.assertEqual(blocked.status_code, 429)
            thumbs = client.post(
                "/api/thumbs",
                files={"file": ("tiny.pdf", io.BytesIO(pdf), "application/pdf")},
                headers=headers,
            )
            self.assertEqual(thumbs.status_code, 200)
            run = client.post(
                "/api/run/compress",
                files={"files": ("tiny.pdf", io.BytesIO(pdf), "application/pdf")},
                data={"options": "{}"},
                headers=headers,
            )
            self.assertEqual(run.status_code, 200)
        finally:
            LIMITER.limit = previous_jobs
            USAGE_LIMITER.limit = previous_usage


class SanitizeAndClampTests(unittest.TestCase):
    def test_filename_sanitization(self):
        self.assertEqual(sanitize_filename('a"b\r\n.pdf'), "a_b_.pdf")
        self.assertEqual(sanitize_filename("../../etc/passwd"), "passwd")
        self.assertEqual(sanitize_filename("ok name.pdf"), "ok name.pdf")
        self.assertEqual(sanitize_filename(""), "download")
        self.assertNotIn("\n", sanitize_filename("x\ny.pdf"))
        self.assertNotIn('"', sanitize_filename('quote".pdf'))

    def test_clamped_params(self):
        opts = clamp_options(TOOLS["pdf_to_images"], {"dpi": 9999, "quality": 0, "pages": "1-2"})
        self.assertEqual(opts["dpi"], 400)
        self.assertEqual(opts["quality"], 1)
        opts = clamp_options(TOOLS["compress"], {"dpi": -10, "quality": 250})
        self.assertEqual(opts["dpi"], 36)
        self.assertEqual(opts["quality"], 100)

    def test_page_range_length_is_capped(self):
        with self.assertRaises(ValueError):
            clamp_options(TOOLS["rotate"], {"pages": "1," * 300})

    def test_compress_clamps_and_succeeds(self):
        pdf = _tiny_pdf()
        r = client.post(
            "/api/run/compress",
            files={"files": ("in.pdf", io.BytesIO(pdf), "application/pdf")},
            data={"options": '{"level":"custom","dpi":9999,"quality":0}'},
            headers={"X-Forwarded-For": "203.0.113.20"},
        )
        self.assertEqual(r.status_code, 200)
        disp = r.headers.get("content-disposition", "")
        self.assertIn("filename=", disp)
        self.assertNotIn("\n", disp)
        self.assertNotIn("\r", disp)
        self.assertTrue(r.headers.get("x-filename"))

    def test_unsafe_download_name_is_sanitized(self):
        pdf = _tiny_pdf()
        r = client.post(
            "/api/run/compress",
            files={"files": ('evil"\r\nname.pdf', io.BytesIO(pdf), "application/pdf")},
            data={"options": "{}"},
            headers={"X-Forwarded-For": "203.0.113.21"},
        )
        self.assertEqual(r.status_code, 200)
        name = r.headers.get("x-filename", "")
        self.assertNotIn('"', name)
        self.assertNotIn("\n", name)
        self.assertNotIn("\r", name)


class ErrorHardeningTests(unittest.TestCase):
    def test_500_does_not_leak_traceback(self):
        original = TOOLS["compress"]["fn"]

        def boom(files, opts):
            raise RuntimeError("secret-traceback-value")

        TOOLS["compress"]["fn"] = boom
        try:
            pdf = _tiny_pdf()
            r = client.post(
                "/api/run/compress",
                files={"files": ("in.pdf", io.BytesIO(pdf), "application/pdf")},
                data={"options": "{}"},
                headers={"X-Forwarded-For": "203.0.113.30"},
            )
            self.assertEqual(r.status_code, 500)
            body = r.text
            self.assertNotIn("secret-traceback-value", body)
            self.assertNotIn("Traceback", body)
            self.assertEqual(r.json()["detail"], "The job failed")
        finally:
            TOOLS["compress"]["fn"] = original


class UsageCountTests(unittest.TestCase):
    def setUp(self):
        reset_for_tests()
        db = Path(os.environ["USAGE_DB"])
        if db.exists():
            db.unlink()

    def test_usage_event_counts_tool_only(self):
        r = client.post(
            "/api/usage",
            json={"tool": "merge"},
            headers={"Origin": "https://pagitools.com", "X-Forwarded-For": "203.0.113.40"},
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"ok": True})
        stored = usage_rows()
        self.assertEqual(len(stored), 1)
        day, tool, count = stored[0]
        self.assertEqual(tool, "merge")
        self.assertEqual(count, 1)
        self.assertRegex(day, r"^\d{4}-\d{2}-\d{2}$")

    def test_usage_rejects_unknown_tool_and_extra_fields_are_ignored(self):
        r = client.post("/api/usage", json={"tool": "not_a_tool"})
        self.assertEqual(r.status_code, 400)
        r = client.post(
            "/api/usage",
            json={"tool": "compress", "filename": "secret.pdf", "ip": "1.2.3.4"},
        )
        self.assertEqual(r.status_code, 200)
        stored = usage_rows()
        self.assertEqual(stored[0][1], "compress")
        blob = Path(os.environ["USAGE_DB"]).read_bytes()
        self.assertNotIn(b"secret.pdf", blob)
        self.assertNotIn(b"1.2.3.4", blob)

    def test_usage_is_not_public(self):
        r = client.get("/api/usage")
        self.assertEqual(r.status_code, 404)

    def test_successful_run_increments_count(self):
        pdf = _tiny_pdf()
        r = client.post(
            "/api/run/compress",
            files={"files": ("in.pdf", io.BytesIO(pdf), "application/pdf")},
            data={"options": "{}"},
            headers={"X-Forwarded-For": "203.0.113.41"},
        )
        self.assertEqual(r.status_code, 200)
        tools = {tool: count for _, tool, count in usage_rows()}
        self.assertGreaterEqual(tools.get("compress", 0), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
