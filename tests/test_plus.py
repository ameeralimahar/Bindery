"""PagiTools Plus: allowance, license checks, queue priority, disabled default.

Run:  python tests/test_plus.py
Polar is mocked. Heavy converters are not required.
"""
import asyncio
import io
import os
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

os.environ["MAX_UPLOAD_MB"] = "1"
os.environ["MAX_TOTAL_UPLOAD_MB"] = "2"
os.environ["MAX_FILES_PER_REQUEST"] = "3"
os.environ["RATE_LIMIT_PER_MIN"] = "1000"
os.environ["ALLOWED_ORIGINS"] = "https://pagitools.com,http://localhost:4321"
os.environ["MAX_CONCURRENT_JOBS"] = "1"
os.environ["USAGE_DB"] = str(Path(__file__).resolve().parent / "_usage_plus_test.sqlite")
os.environ["PLUS_DB"] = str(Path(__file__).resolve().parent / "_plus_test.sqlite")
os.environ["LOG_DIR"] = str(Path(__file__).resolve().parent / "_log_plus_test")
os.environ.setdefault("PLUS_ENABLED", "0")

from fastapi.testclient import TestClient  # noqa: E402

from backend import plus  # noqa: E402
from backend.jobqueue import PriorityQueue  # noqa: E402
from backend.main import TOOLS, app, client_ip  # noqa: E402
from backend.usage import reset_for_tests as reset_usage  # noqa: E402

client = TestClient(app)

VALID_KEY = "PLUS-VALID-KEY"
EXPIRED_KEY = "PLUS-EXPIRED-KEY"
REVOKED_KEY = "PLUS-REVOKED-KEY"
INVALID_KEY = "PLUS-INVALID-KEY"
OUTAGE_KEY = "PLUS-OUTAGE-KEY"


def _tiny_pdf() -> bytes:
    import fitz
    doc = fitz.open()
    doc.new_page()
    data = doc.tobytes()
    doc.close()
    return data


def _enable_plus(**extra):
    os.environ["PLUS_ENABLED"] = "1"
    os.environ["POLAR_ACCESS_TOKEN"] = "polar_test_token"
    os.environ["POLAR_ORGANIZATION_ID"] = "org_test"
    os.environ["PLUS_IP_SALT"] = "unit-test-salt"
    os.environ["PLUS_FREE_DAILY"] = extra.get("free", "3")
    os.environ["PLUS_PAID_DAILY"] = extra.get("paid", "100")
    os.environ["POLAR_SERVER"] = "sandbox"
    plus.reset_for_tests()
    db = Path(os.environ["PLUS_DB"])
    if db.exists():
        db.unlink()


def _disable_plus():
    os.environ["PLUS_ENABLED"] = "0"
    plus.reset_for_tests()


def _mock_validate(key: str) -> dict:
    if key == VALID_KEY:
        return {"ok": True, "reason": "valid"}
    if key == EXPIRED_KEY:
        return {"ok": False, "reason": "expired"}
    if key == REVOKED_KEY:
        return {"ok": False, "reason": "revoked"}
    if key == OUTAGE_KEY:
        return {"ok": False, "reason": "unavailable"}
    return {"ok": False, "reason": "invalid"}


def _fake_word(files, opts):
    name, _data = files[0]
    return [(Path(name).stem + ".docx", b"PK-word")]


class DisabledDefaultTests(unittest.TestCase):
    def setUp(self):
        _disable_plus()
        reset_usage()

    def test_plus_endpoint_is_off_without_configuration(self):
        r = client.get("/api/plus")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"enabled": False})
        status = client.get("/api/plus/status")
        self.assertEqual(status.json(), {"enabled": False})

    def test_server_tool_is_unlimited_and_batch_still_works_when_off(self):
        original = TOOLS["pdf_to_word"]["fn"]
        TOOLS["pdf_to_word"]["fn"] = _fake_word
        try:
            pdf = _tiny_pdf()
            headers = {"X-Forwarded-For": "203.0.113.80"}
            for _ in range(4):
                r = client.post(
                    "/api/run/pdf_to_word",
                    files={"files": ("in.pdf", io.BytesIO(pdf), "application/pdf")},
                    data={"options": "{}"},
                    headers=headers,
                )
                self.assertEqual(r.status_code, 200, r.text)
            batch = client.post(
                "/api/run/pdf_to_word",
                files=[
                    ("files", ("a.pdf", io.BytesIO(pdf), "application/pdf")),
                    ("files", ("b.pdf", io.BytesIO(pdf), "application/pdf")),
                ],
                data={"options": "{}"},
                headers=headers,
            )
            self.assertEqual(batch.status_code, 200, batch.text)
        finally:
            TOOLS["pdf_to_word"]["fn"] = original

    def test_queue_endpoint_hidden_when_off(self):
        r = client.get("/api/queue/abcdefgh")
        self.assertEqual(r.status_code, 404)


class AllowanceTests(unittest.TestCase):
    def setUp(self):
        _enable_plus(free="3")
        plus.validate_override = _mock_validate
        original = TOOLS["pdf_to_word"]["fn"]
        TOOLS["pdf_to_word"]["fn"] = _fake_word
        self._original = original

    def tearDown(self):
        TOOLS["pdf_to_word"]["fn"] = self._original
        plus.validate_override = None
        _disable_plus()

    def _convert(self, ip="203.0.113.90", key=None):
        headers = {"X-Forwarded-For": ip}
        if key:
            headers["X-License-Key"] = key
        pdf = _tiny_pdf()
        return client.post(
            "/api/run/pdf_to_word",
            files={"files": ("in.pdf", io.BytesIO(pdf), "application/pdf")},
            data={"options": "{}"},
            headers=headers,
        )

    def test_free_allowance_is_three_per_day(self):
        for i in range(3):
            r = self._convert()
            self.assertEqual(r.status_code, 200, r.text)
            self.assertEqual(r.headers.get("x-plus-remaining"), str(2 - i))
        blocked = self._convert()
        self.assertEqual(blocked.status_code, 402)
        detail = blocked.json()["detail"]
        self.assertEqual(detail["code"], "free_limit")
        self.assertIn("free conversions", detail["message"].lower())

    def test_failed_conversion_does_not_consume_allowance(self):
        def boom(files, opts):
            raise ValueError("Conversion failed")

        TOOLS["pdf_to_word"]["fn"] = boom
        fail = self._convert(ip="203.0.113.91")
        self.assertEqual(fail.status_code, 400)
        TOOLS["pdf_to_word"]["fn"] = _fake_word
        status = client.get("/api/plus/status", headers={"X-Forwarded-For": "203.0.113.91"})
        self.assertEqual(status.json()["remaining"], 3)
        ok = self._convert(ip="203.0.113.91")
        self.assertEqual(ok.status_code, 200)

    def test_counters_store_hash_not_raw_ip_or_key(self):
        self._convert(ip="198.51.100.20", key=VALID_KEY)
        blob = plus.stored_blob()
        self.assertNotIn(b"198.51.100.20", blob)
        self.assertNotIn(VALID_KEY.encode(), blob)
        self.assertNotIn(b"polar_test_token", blob)

    def test_free_batch_is_rejected(self):
        pdf = _tiny_pdf()
        r = client.post(
            "/api/run/pdf_to_word",
            files=[
                ("files", ("a.pdf", io.BytesIO(pdf), "application/pdf")),
                ("files", ("b.pdf", io.BytesIO(pdf), "application/pdf")),
            ],
            data={"options": "{}"},
            headers={"X-Forwarded-For": "203.0.113.92"},
        )
        self.assertEqual(r.status_code, 402)
        self.assertEqual(r.json()["detail"]["code"], "batch_plus")
        self.assertIn("Plus", r.json()["detail"]["message"])

    def test_plus_batch_and_higher_cap(self):
        pdf = _tiny_pdf()
        r = client.post(
            "/api/run/pdf_to_word",
            files=[
                ("files", ("a.pdf", io.BytesIO(pdf), "application/pdf")),
                ("files", ("b.pdf", io.BytesIO(pdf), "application/pdf")),
            ],
            data={"options": "{}"},
            headers={"X-Forwarded-For": "203.0.113.93", "X-License-Key": VALID_KEY},
        )
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.headers.get("x-plus-paid"), "1")
        status = client.get(
            "/api/plus/status",
            headers={"X-Forwarded-For": "203.0.113.93", "X-License-Key": VALID_KEY},
        )
        self.assertTrue(status.json()["paid"])
        self.assertEqual(status.json()["remaining"], 98)


class LicenseTests(unittest.TestCase):
    def setUp(self):
        _enable_plus()
        plus.validate_override = _mock_validate

    def tearDown(self):
        plus.validate_override = None
        _disable_plus()

    def test_status_reports_expired_revoked_and_invalid(self):
        for key, reason in (
            (EXPIRED_KEY, "expired"),
            (REVOKED_KEY, "revoked"),
            (INVALID_KEY, "invalid"),
        ):
            r = client.get(
                "/api/plus/status",
                headers={"X-License-Key": key, "X-Forwarded-For": "203.0.113.94"},
            )
            self.assertEqual(r.status_code, 200)
            self.assertFalse(r.json()["paid"])
            self.assertEqual(r.json()["license"], reason)

    def test_valid_key_unlocks_plus(self):
        r = client.get(
            "/api/plus/status",
            headers={"X-License-Key": VALID_KEY, "X-Forwarded-For": "203.0.113.95"},
        )
        self.assertTrue(r.json()["paid"])
        self.assertEqual(r.json()["license"], "valid")
        self.assertEqual(r.json()["limit"], 100)

    def test_polar_outage_is_graceful(self):
        r = client.get(
            "/api/plus/status",
            headers={"X-License-Key": OUTAGE_KEY, "X-Forwarded-For": "203.0.113.96"},
        )
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["paid"])
        self.assertEqual(r.json()["license"], "unavailable")

    def test_validate_result_is_cached(self):
        calls = {"n": 0}

        def counting(key: str) -> dict:
            calls["n"] += 1
            return {"ok": True, "reason": "valid"}

        plus.validate_override = counting
        plus.reset_for_tests()
        self.assertTrue(plus.check_license(VALID_KEY)["ok"])
        self.assertTrue(plus.check_license(VALID_KEY)["ok"])
        self.assertEqual(calls["n"], 1)


class ClientIpTests(unittest.TestCase):
    def test_untrusted_peer_cannot_spoof_forwarded_headers(self):
        req = SimpleNamespace(
            headers={"x-real-ip": "1.2.3.4", "x-forwarded-for": "8.8.8.8"},
            client=SimpleNamespace(host="203.0.113.50"),
        )
        self.assertEqual(client_ip(req), "203.0.113.50")

    def test_trusted_proxy_uses_real_ip(self):
        req = SimpleNamespace(
            headers={"x-real-ip": "198.51.100.9", "x-forwarded-for": "198.51.100.9"},
            client=SimpleNamespace(host="127.0.0.1"),
        )
        self.assertEqual(client_ip(req), "198.51.100.9")


class QueuePriorityTests(unittest.TestCase):
    def test_plus_job_runs_before_waiting_free_job(self):
        async def scenario():
            queue = PriorityQueue(bound=8)
            order = []

            release = asyncio.Event()

            async def job(job_id, paid, hold=False):
                waiter = await queue.acquire(job_id, paid)
                order.append(job_id)
                if hold:
                    await release.wait()
                await queue.release(waiter)

            holder = asyncio.create_task(job("hold", False, hold=True))
            await asyncio.sleep(0.01)
            free = asyncio.create_task(job("freewait", False))
            await asyncio.sleep(0.01)
            paid = asyncio.create_task(job("paidwait", True))
            await asyncio.sleep(0.01)
            snap = queue.snapshot("freewait")
            self.assertEqual(snap["state"], "queued")
            paid_snap = queue.snapshot("paidwait")
            self.assertEqual(paid_snap["state"], "queued")
            self.assertLess(paid_snap["position"], snap["position"])
            release.set()
            await asyncio.gather(holder, free, paid)
            self.assertEqual(order, ["hold", "paidwait", "freewait"])

        asyncio.run(scenario())

    def test_cancelled_waiter_does_not_stall_the_queue(self):
        async def scenario():
            queue = PriorityQueue(bound=2)
            release = asyncio.Event()

            async def hold():
                waiter = await queue.acquire("hold", False)
                await release.wait()
                await queue.release(waiter)

            holder = asyncio.create_task(hold())
            await asyncio.sleep(0.01)
            waiting = asyncio.create_task(queue.acquire("gone", False))
            await asyncio.sleep(0.01)
            waiting.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await waiting
            nxt = asyncio.create_task(queue.acquire("next", True))
            await asyncio.sleep(0.01)
            self.assertEqual(queue.snapshot("next")["state"], "queued")
            release.set()
            waiter = await nxt
            await queue.release(waiter)
            await holder

        asyncio.run(scenario())

    def test_duplicate_job_id_is_rejected(self):
        from backend.jobqueue import JobConflict

        async def scenario():
            queue = PriorityQueue(bound=2)
            first = await queue.acquire("same-id", False)
            with self.assertRaises(JobConflict):
                await queue.acquire("same-id", True)
            await queue.release(first)

        asyncio.run(scenario())

    def test_queue_endpoint_reports_unknown_job_when_plus_on(self):
        _enable_plus()
        try:
            r = client.get("/api/queue/missing1")
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["state"], "unknown")
        finally:
            _disable_plus()


if __name__ == "__main__":
    unittest.main(verbosity=2)
