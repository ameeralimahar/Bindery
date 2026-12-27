"""Print anonymous daily usage counts from the server SQLite file.

Usage:
    USAGE_DB=/data/usage.sqlite python -m backend.usage_stats
    USAGE_DB=/data/usage.sqlite python -m backend.usage_stats --day 2026-12-27
"""
from __future__ import annotations

import argparse
import os
import sys

from backend.usage import db_path, rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Show anonymous PagiTools usage counts (tool name and count only)."
    )
    parser.add_argument("--day", help="UTC date YYYY-MM-DD; omit for every stored day")
    parser.add_argument(
        "--db",
        default=db_path(),
        help="SQLite path (defaults to the USAGE_DB environment variable)",
    )
    args = parser.parse_args(argv)
    if args.db:
        os.environ["USAGE_DB"] = args.db
    path = db_path()
    if not path:
        print("USAGE_DB is not set.", file=sys.stderr)
        return 1
    data = rows(args.day)
    if not data:
        print("No usage counts recorded.")
        return 0
    print(f"{'day':<12} {'tool':<20} count")
    total = 0
    for day, tool, count in data:
        print(f"{day:<12} {tool:<20} {count}")
        total += count
    print(f"{'':<12} {'total':<20} {total}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
