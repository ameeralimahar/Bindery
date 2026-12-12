"""Tests for the desktop (Pillow) image tools.

The browser engine is tested separately by site/scripts/test-image-tools.mjs.
Both suites deliberately assert the same numbers - the same GPS coordinates,
the same output dimensions - because the whole point of declaring the tools
once in TOOLS is that the two editions agree.

Run: python tests/test_image_tools.py
"""
import io
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from PIL import Image  # noqa: E402

from backend.main import (  # noqa: E402
    img_compress, img_convert, img_crop, img_exif, img_heic, img_resize, img_rotate,
)

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))


def make(fmt="JPEG", size=(400, 300), mode="RGB", exif=None):
    img = Image.new(mode, size)
    px = img.load()
    for y in range(size[1]):
        for x in range(size[0]):
            px[x, y] = ((x * 7) % 256, (y * 11) % 256, ((x + y) * 5) % 256) + (
                (200,) if mode == "RGBA" else ()
            )
    buf = io.BytesIO()
    kw = {"quality": 95} if fmt == "JPEG" else {}
    if exif is not None:
        kw["exif"] = exif
    img.save(buf, fmt, **kw)
    return buf.getvalue()


def dims(data):
    return Image.open(io.BytesIO(data)).size


def make_heic():
    try:
        import pillow_heif
        pillow_heif.register_heif_opener()
    except ImportError:
        return None
    img = Image.new("RGB", (240, 160), (30, 90, 200))
    buf = io.BytesIO()
    img.save(buf, "HEIF", quality=80)
    return buf.getvalue()


def main():
    jpeg = make("JPEG")
    png_alpha = make("PNG", mode="RGBA")

    # A JPEG carrying orientation 6 (rotate 90) and GPS N51 30 0 / W0 7 30.
    ex = Image.Exif()
    ex[0x0112] = 6
    ex[0x0110] = "iPhone 12"
    ex[0x8825] = {1: "N", 2: (51.0, 30.0, 0.0), 3: "W", 4: (0.0, 7.0, 30.0)}
    jpeg_exif = make("JPEG", exif=ex.tobytes())

    # --- compress
    _, d = img_compress([("p.jpg", jpeg)], {"mode": "quality", "quality": 50, "format": "jpeg"})[0]
    check("compress reduces size", len(d) < len(jpeg), f"{len(jpeg)} -> {len(d)} bytes")

    _, d = img_compress([("p.jpg", jpeg)], {"mode": "target", "target_kb": 12, "format": "jpeg"})[0]
    check("compress hits target size", len(d) <= 12 * 1024, f"{len(d) / 1024:.1f} KB (limit 12)")

    # An image that cannot be improved must come back as the original, not bigger.
    tiny = make("JPEG", size=(16, 16))
    n, d = img_compress([("t.jpg", tiny)], {"mode": "quality", "quality": 100, "format": "keep"})[0]
    check("compress never returns a bigger file", len(d) <= len(tiny), f"{len(tiny)} -> {len(d)} bytes")

    # --- convert
    n, d = img_convert([("a.png", png_alpha)], {"format": "jpeg", "quality": 90, "background": "#ffffff"})[0]
    check("convert png->jpeg flattens alpha",
          n.endswith(".jpg") and Image.open(io.BytesIO(d)).mode == "RGB",
          f"{n}, mode {Image.open(io.BytesIO(d)).mode}")

    # --- resize
    _, d = img_resize([("p.jpg", jpeg)], {"mode": "max", "max_px": 100, "format": "png"})[0]
    check("resize caps longest edge", max(dims(d)) == 100, f"{dims(d)}")

    _, d = img_resize([("p.jpg", jpeg)], {"mode": "max", "max_px": 5000, "format": "png"})[0]
    check("resize does not enlarge by default", dims(d) == (400, 300), f"{dims(d)}")

    _, d = img_resize([("p.jpg", jpeg)], {"mode": "percent", "percent": 50, "format": "png"})[0]
    check("resize by percent", dims(d) == (200, 150), f"{dims(d)}")

    # --- crop
    _, d = img_crop([("p.jpg", jpeg)], {"x": 0, "y": 0, "width": 200, "ratio": "1:1", "format": "png"})[0]
    check("crop honours 1:1 preset", dims(d) == (200, 200), f"{dims(d)}")

    # --- rotate
    _, d = img_rotate([("p.jpg", jpeg)], {"angle": "90", "flip": "none", "format": "png"})[0]
    check("rotate 90 swaps dimensions", dims(d) == (300, 400), f"{dims(d)}")

    # --- exif
    _, d = img_exif([("photo.jpg", jpeg_exif)], {"mode": "report", "output": "json"})[0]
    rep = json.loads(d)
    gps = rep.get("gps") or {}
    check("exif report decodes GPS",
          abs(gps.get("lat", 0) - 51.5) < 1e-4 and abs(gps.get("lon", 0) + 0.125) < 1e-4,
          f"lat {gps.get('lat')} lon {gps.get('lon')} (expected 51.5 / -0.125)")

    _, d = img_exif([("photo.jpg", jpeg_exif)], {"mode": "strip"})[0]
    remaining = dict(Image.open(io.BytesIO(d)).getexif())
    check("exif strip removes every tag", len(remaining) == 0, f"{len(remaining)} tags remain")
    check("exif orientation baked into pixels", dims(d) == (300, 400),
          f"{dims(d)} (stored 400x300, orientation 6)")

    # --- heic
    heic = make_heic()
    if heic is None:
        check("heic converts to jpeg", True, "skipped: pillow-heif not installed")
    else:
        n, d = img_heic([("IMG_0421.HEIC", heic)], {"format": "jpeg", "quality": 90})[0]
        check("heic converts to jpeg", n.endswith(".jpg") and dims(d) == (240, 160), f"{n} {dims(d)}")

        try:
            img_heic([("x.png", png_alpha)], {"format": "jpeg"})
            check("heic tool rejects non-heic", False, "accepted a PNG")
        except ValueError as e:
            check("heic tool rejects non-heic", "not a HEIC" in str(e), str(e)[:60])

    # --- catalogue agreement
    catalogue = json.loads((ROOT / "site" / "public" / "assets" / "tools.json").read_text("utf-8"))
    img_ids = sorted(k for k in catalogue if k.startswith("img_"))
    check("all image tools are in the catalogue", len(img_ids) == 7, ", ".join(img_ids))

    failed = 0
    for name, ok, detail in RESULTS:
        print(f"{'  ok  ' if ok else ' FAIL '} {name}")
        if detail:
            print(f"        {detail}")
        if not ok:
            failed += 1

    print(f"\n{len(RESULTS) - failed}/{len(RESULTS)} desktop image checks passed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
