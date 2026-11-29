"""Build icons from logo.svg: python scripts/generate_icons.py.

Requires Pillow for development only. Supports absolute M/L/C/Z paths.
"""

from pathlib import Path
import re
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
SCALE = 16
BACKGROUND = "#faf8f3"


def polygon(data):
    tokens = iter(re.findall(r"[A-Za-z]|-?\d+(?:\.\d+)?", data))
    points = []

    def point():
        return float(next(tokens)), float(next(tokens))

    for command in tokens:
        if command in ("M", "L"):
            points.append(point())
        elif command == "C":
            start = points[-1]
            a, b, end = point(), point(), point()
            for step in range(1, 65):
                t = step / 64
                points.append(tuple(
                    (1-t)**3 * start[i] + 3*(1-t)**2*t*a[i]
                    + 3*(1-t)*t*t*b[i] + t**3*end[i]
                    for i in (0, 1)
                ))
        elif command != "Z":
            raise ValueError(f"Unsupported SVG path command: {command}")
    return [(x*SCALE, y*SCALE) for x, y in points]


def main():
    source = (ROOT / "logo.svg").read_text(encoding="utf-8-sig")
    root = ET.fromstring(source)
    paths = root.findall(".//{http://www.w3.org/2000/svg}path")
    ink = root.find("{http://www.w3.org/2000/svg}g").attrib["fill"]
    favicon = source.replace(
        '  <g ',
        f'  <rect width="64" height="64" rx="14" fill="{BACKGROUND}"/>\n  <g ',
        1,
    )
    (ROOT / "favicon.svg").write_text(favicon, encoding="utf-8")
    canvas = Image.new("RGBA", (64*SCALE, 64*SCALE), BACKGROUND)
    draw = ImageDraw.Draw(canvas)
    for path in paths:
        draw.polygon(polygon(path.attrib["d"]), fill=ink)
    for name, size in (
        ("favicon-32x32.png", 32), ("apple-touch-icon.png", 180),
        ("icon-192.png", 192), ("icon-512.png", 512),
    ):
        canvas.resize((size, size), Image.Resampling.LANCZOS).save(ROOT / name)
    canvas.resize((48, 48), Image.Resampling.LANCZOS).save(
        ROOT / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48)]
    )


if __name__ == "__main__":
    main()
