"""Anonymous daily usage counts.

Stores only a UTC date, a tool name and a count. No IP addresses, file names,
user identifiers or document contents are written. The SQLite file is meant
to live on a persistent volume; a missing path disables counting rather than
failing a conversion.
"""
from __future__ import annotations

import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

_LOCK = threading.Lock()
_CONN: sqlite3.Connection | None = None


def db_path() -> str:
    return (os.environ.get("USAGE_DB") or "").strip()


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
        CREATE TABLE IF NOT EXISTS usage (
            day TEXT NOT NULL,
            tool TEXT NOT NULL,
            count INTEGER NOT NULL,
            PRIMARY KEY (day, tool)
        )
        """
    )
    conn.commit()
    _CONN = conn
    return conn


def record(tool: str) -> None:
    """Increment today's count for a known tool. Never raises to the caller."""
    try:
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with _LOCK:
            conn = _connect()
            if conn is None:
                return
            conn.execute(
                """
                INSERT INTO usage (day, tool, count) VALUES (?, ?, 1)
                ON CONFLICT(day, tool) DO UPDATE SET count = count + 1
                """,
                (day, tool),
            )
            conn.commit()
    except Exception:
        pass


def rows(day: str | None = None) -> list[tuple[str, str, int]]:
    path = db_path()
    if not path or not Path(path).is_file():
        return []
    conn = sqlite3.connect(path)
    try:
        if day:
            cur = conn.execute(
                "SELECT day, tool, count FROM usage WHERE day = ? ORDER BY tool",
                (day,),
            )
        else:
            cur = conn.execute(
                "SELECT day, tool, count FROM usage ORDER BY day, tool"
            )
        return [(str(d), str(t), int(c)) for d, t, c in cur.fetchall()]
    finally:
        conn.close()


def reset_for_tests() -> None:
    """Close the cached connection so tests can point USAGE_DB elsewhere."""
    global _CONN
    with _LOCK:
        if _CONN is not None:
            _CONN.close()
            _CONN = None
