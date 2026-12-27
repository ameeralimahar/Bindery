"""PagiTools Plus: free daily allowance, license keys, and hashed counters.

The paid feature stays off unless PLUS_ENABLED is set and Polar is configured.
Counters store only a salted hash of the visitor IP or license key. Raw IPs
and raw license keys are never written to disk or logs.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("bindery")

SERVER_TOOLS = {"pdf_to_word", "office_to_pdf"}

POLAR_BASE = {
    "sandbox": "https://sandbox-api.polar.sh",
    "production": "https://api.polar.sh",
}

# Tests replace this to avoid calling Polar.
validate_override: Callable[[str], dict[str, Any]] | None = None
activate_override: Callable[[str, str], dict[str, Any]] | None = None

_LOCK = threading.Lock()
_CONN: sqlite3.Connection | None = None
_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def _truthy(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "on", "yes"}


def polar_token() -> str:
    return (os.environ.get("POLAR_ACCESS_TOKEN") or "").strip()


def polar_org() -> str:
    return (os.environ.get("POLAR_ORGANIZATION_ID") or "").strip()


def polar_benefit_ids() -> list[str]:
    raw = (os.environ.get("POLAR_BENEFIT_IDS") or os.environ.get("POLAR_BENEFIT_ID") or "").strip()
    return [part.strip() for part in raw.split(",") if part.strip()]


def polar_server() -> str:
    value = (os.environ.get("POLAR_SERVER") or "sandbox").strip().lower()
    return value if value in POLAR_BASE else "sandbox"


def polar_api_base() -> str:
    override = (os.environ.get("POLAR_API_BASE") or "").strip().rstrip("/")
    if override:
        return override
    return POLAR_BASE[polar_server()]


def ip_salt() -> str:
    return (os.environ.get("PLUS_IP_SALT") or "").strip()


def enabled() -> bool:
    """Paid limits run only when explicitly turned on and Polar is configured."""
    if not _truthy("PLUS_ENABLED"):
        return False
    return bool(polar_token() and polar_org() and ip_salt())


def free_daily() -> int:
    try:
        return max(0, int(os.environ.get("PLUS_FREE_DAILY", "3")))
    except ValueError:
        return 3


def paid_daily() -> int:
    try:
        return max(1, int(os.environ.get("PLUS_PAID_DAILY", "100")))
    except ValueError:
        return 100


def cache_seconds() -> int:
    try:
        return max(15, int(os.environ.get("PLUS_LICENSE_CACHE_SECONDS", "300")))
    except ValueError:
        return 300


def counter_ttl_hours() -> int:
    try:
        return max(1, int(os.environ.get("PLUS_COUNTER_TTL_HOURS", "48")))
    except ValueError:
        return 48


def queue_max() -> int:
    # One running job plus two waiters keeps a 120s conversion inside Caddy's 360s timeout.
    try:
        return max(1, min(2, int(os.environ.get("PLUS_QUEUE_MAX", "2"))))
    except ValueError:
        return 2


def queue_wait_seconds() -> int:
    try:
        return max(30, int(os.environ.get("PLUS_QUEUE_WAIT_SECONDS", "180")))
    except ValueError:
        return 180


def checkout_links() -> dict[str, str]:
    return {
        "week": (os.environ.get("POLAR_CHECKOUT_WEEK") or "").strip(),
        "month": (os.environ.get("POLAR_CHECKOUT_MONTH") or "").strip(),
        "year": (os.environ.get("POLAR_CHECKOUT_YEAR") or "").strip(),
    }


def db_path() -> str:
    explicit = (os.environ.get("PLUS_DB") or "").strip()
    if explicit:
        return explicit
    usage = (os.environ.get("USAGE_DB") or "").strip()
    if usage:
        return str(Path(usage).with_name("plus.sqlite"))
    return ""


def hash_value(value: str, salt: str | None = None) -> str:
    key = (salt if salt is not None else ip_salt()).encode("utf-8")
    return hmac.new(key, value.encode("utf-8"), hashlib.sha256).hexdigest()


def _connect() -> sqlite3.Connection | None:
    global _CONN
    path = db_path()
    if not path:
        return None
    if _CONN is not None:
        return _CONN
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS counters (
            bucket TEXT NOT NULL,
            day TEXT NOT NULL,
            count INTEGER NOT NULL,
            updated_at REAL NOT NULL,
            PRIMARY KEY (bucket, day)
        )
        """
    )
    conn.commit()
    _CONN = conn
    return conn


def reset_for_tests() -> None:
    global _CONN
    with _LOCK:
        if _CONN is not None:
            _CONN.close()
            _CONN = None
        _CACHE.clear()


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _gc(conn: sqlite3.Connection) -> None:
    cutoff = time.time() - counter_ttl_hours() * 3600
    conn.execute("DELETE FROM counters WHERE updated_at < ?", (cutoff,))


def current_count(bucket: str) -> int:
    with _LOCK:
        conn = _connect()
        if conn is None:
            return 0
        _gc(conn)
        row = conn.execute(
            "SELECT count FROM counters WHERE bucket = ? AND day = ?",
            (bucket, _today()),
        ).fetchone()
        conn.commit()
        return int(row[0]) if row else 0


def reserve(bucket: str, amount: int, limit: int) -> bool:
    """Take `amount` slots if they fit under `limit`. Returns False when exhausted."""
    if amount <= 0:
        return True
    with _LOCK:
        conn = _connect()
        if conn is None:
            return False
        _gc(conn)
        day = _today()
        row = conn.execute(
            "SELECT count FROM counters WHERE bucket = ? AND day = ?",
            (bucket, day),
        ).fetchone()
        used = int(row[0]) if row else 0
        if used + amount > limit:
            conn.commit()
            return False
        now = time.time()
        conn.execute(
            """
            INSERT INTO counters (bucket, day, count, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(bucket, day) DO UPDATE SET
                count = count + excluded.count,
                updated_at = excluded.updated_at
            """,
            (bucket, day, amount, now),
        )
        conn.commit()
        return True


def refund(bucket: str, amount: int) -> None:
    if amount <= 0:
        return
    try:
        with _LOCK:
            conn = _connect()
            if conn is None:
                return
            day = _today()
            conn.execute(
                """
                UPDATE counters
                SET count = MAX(0, count - ?), updated_at = ?
                WHERE bucket = ? AND day = ?
                """,
                (amount, time.time(), bucket, day),
            )
            conn.commit()
    except Exception:
        log.exception("plus counter refund failed")


def remaining(bucket: str, limit: int) -> int:
    return max(0, limit - current_count(bucket))


def stored_blob() -> bytes:
    path = db_path()
    if not path or not Path(path).is_file():
        return b""
    return Path(path).read_bytes()


def _cache_get(key_hash: str) -> dict[str, Any] | None:
    hit = _CACHE.get(key_hash)
    if not hit:
        return None
    expires, payload = hit
    if expires < time.time():
        _CACHE.pop(key_hash, None)
        return None
    return payload


def _cache_put(key_hash: str, payload: dict[str, Any], ttl: float | None = None) -> None:
    _CACHE[key_hash] = (time.time() + (ttl if ttl is not None else cache_seconds()), payload)


def _polar_request(path: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    req = urllib.request.Request(
        polar_api_base() + path,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": "Bearer " + polar_token(),
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Polar-Version": "2026-10",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = json.loads(resp.read().decode("utf-8") or "{}")
            return resp.status, payload if isinstance(payload, dict) else {}
    except urllib.error.HTTPError as exc:
        detail: Any = ""
        try:
            detail = json.loads(exc.read().decode("utf-8") or "{}")
        except Exception:
            detail = {}
        if isinstance(detail, dict):
            return exc.code, detail
        return exc.code, {"detail": str(detail)}
    except Exception:
        log.warning("polar license request unavailable")
        return 0, {}


def _reason_from_polar(status: int, payload: dict[str, Any]) -> dict[str, Any]:
    detail = str(payload.get("detail") or "").lower()
    if status == 0:
        return {"ok": False, "reason": "unavailable"}
    if status in (400, 403, 404):
        if "activat" in detail:
            return {"ok": False, "reason": "activation_required"}
        if "expir" in detail:
            return {"ok": False, "reason": "expired"}
        if "revok" in detail or "disabled" in detail:
            return {"ok": False, "reason": "revoked"}
        if status == 403 and "limit" in detail:
            return {"ok": False, "reason": "activation_limit"}
        return {"ok": False, "reason": "invalid"}
    if status >= 400:
        log.warning("polar license check failed with HTTP %s", status)
        return {"ok": False, "reason": "unavailable"}
    key_status = str(payload.get("status") or "").lower()
    expires_at = payload.get("expires_at")
    if key_status in {"revoked", "disabled"}:
        return {"ok": False, "reason": "revoked"}
    if expires_at:
        try:
            stamp = str(expires_at).replace("Z", "+00:00")
            if datetime.fromisoformat(stamp) <= datetime.now(timezone.utc):
                return {"ok": False, "reason": "expired"}
        except ValueError:
            pass
    if key_status and key_status != "granted":
        return {"ok": False, "reason": "invalid"}
    allowed = polar_benefit_ids()
    benefit = str(payload.get("benefit_id") or "")
    if allowed and benefit and benefit not in allowed:
        return {"ok": False, "reason": "invalid"}
    return {"ok": True, "reason": "valid", "benefit_id": benefit}


def _polar_activate(key: str, device_id: str) -> dict[str, Any]:
    status, payload = _polar_request(
        "/v1/license-keys/activate",
        {
            "key": key,
            "organization_id": polar_org(),
            "label": "PagiTools browser",
            "conditions": {"device": device_id[:80]},
        },
    )
    if status in (200, 201) and payload.get("id"):
        return {"ok": True, "activation_id": str(payload["id"])}
    reason = _reason_from_polar(status, payload)
    if reason.get("reason") == "invalid" and status == 403:
        return {"ok": False, "reason": "activation_limit"}
    return reason


def _polar_validate(key: str, activation_id: str = "", device_id: str = "") -> dict[str, Any]:
    body: dict[str, Any] = {
        "key": key,
        "organization_id": polar_org(),
    }
    if activation_id:
        body["activation_id"] = activation_id
        if device_id:
            body["conditions"] = {"device": device_id[:80]}
    status, payload = _polar_request("/v1/license-keys/validate", body)
    result = _reason_from_polar(status, payload)
    if result.get("ok"):
        if activation_id:
            result["activation_id"] = activation_id
        return result
    # Keys with Limit Activations cannot be validated until this browser is activated.
    if result.get("reason") in {"activation_required", "invalid"} and device_id and not activation_id:
        activated = _polar_activate(key, device_id)
        if activated.get("ok") and activated.get("activation_id"):
            return _polar_validate(key, str(activated["activation_id"]), device_id)
        if activated.get("reason") in {"activation_limit", "expired", "revoked", "unavailable"}:
            return activated
    return result


def check_license(key: str, activation_id: str = "", device_id: str = "") -> dict[str, Any]:
    """Validate a license key. Never logs the raw key."""
    key = (key or "").strip()
    activation_id = (activation_id or "").strip()
    device_id = (device_id or "").strip()
    if not key:
        return {"ok": False, "reason": "missing"}
    if len(key) > 200:
        return {"ok": False, "reason": "invalid"}
    key_hash = hash_value("license:" + key + ":" + activation_id + ":" + device_id)
    cached = _cache_get(key_hash)
    if cached is not None:
        return cached
    if validate_override is not None:
        result = validate_override(key)
        if result.get("ok") and activation_id:
            result = dict(result)
            result["activation_id"] = activation_id
        elif (
            not result.get("ok")
            and result.get("reason") == "activation_required"
            and device_id
            and activate_override is not None
        ):
            activated = activate_override(key, device_id)
            if activated.get("ok"):
                result = {"ok": True, "reason": "valid", "activation_id": activated.get("activation_id")}
            else:
                result = activated
    else:
        result = _polar_validate(key, activation_id, device_id)
    ttl = 30.0 if result.get("reason") == "unavailable" else None
    _cache_put(key_hash, result, ttl)
    return result


def public_config() -> dict[str, Any]:
    if not enabled():
        return {"enabled": False}
    links = checkout_links()
    return {
        "enabled": True,
        "freeDaily": free_daily(),
        "plusDaily": paid_daily(),
        "maxUploadMb": int(os.environ.get("MAX_UPLOAD_MB", "25")),
        "checkout": links,
        "prices": {"week": 5, "month": 5, "year": 36, "currency": "USD"},
        "polarServer": polar_server(),
    }
