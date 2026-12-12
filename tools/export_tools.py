"""Export the tool catalogue from the backend to frontend JSON.

TOOLS in backend/main.py is the single source of truth for which tools exist
and what options each exposes. The browser edition cannot import Python, so
it reads assets/tools.json instead - which until now had to be produced by
hand, and so could silently drift from the backend.

Run this after changing TOOLS:

    python tools/export_tools.py

It writes both copies that the site uses:
  frontend/assets/tools.json   (v1 site, still deployed)
  site/public/assets/tools.json (v2 Astro site)
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.main import TOOLS  # noqa: E402

TARGETS = [
    ROOT / "frontend" / "assets" / "tools.json",
    ROOT / "site" / "public" / "assets" / "tools.json",
]


def main() -> None:
    # Same shape as GET /api/tools: everything except the handler, plus the id.
    payload = {
        tool_id: {k: v for k, v in spec.items() if k != "fn"} | {"id": tool_id}
        for tool_id, spec in TOOLS.items()
    }

    text = json.dumps(payload, indent=1, ensure_ascii=False)

    written = 0
    for target in TARGETS:
        if not target.parent.is_dir():
            print(f"  skipped {target.relative_to(ROOT)} (no such directory)")
            continue
        target.write_text(text, encoding="utf-8")
        print(f"  wrote {target.relative_to(ROOT)}")
        written += 1

    counts: dict[str, int] = {}
    for spec in payload.values():
        counts[spec["group"]] = counts.get(spec["group"], 0) + 1

    print(f"\n{len(payload)} tools exported to {written} file(s).")
    for group, n in counts.items():
        print(f"  {group}: {n}")

    total_opts = sum(len(s.get("opts", [])) for s in payload.values())
    print(f"  {total_opts} options in total")


if __name__ == "__main__":
    main()
