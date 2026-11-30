"""Renders SVG scenes to JPEG product images with headless Chromium (Playwright).

    python database/seeds/render/render.py out_dir name1.svg name2.svg ...   (debug use)

The catalogue generator imports `Renderer` and renders hundreds of scenes through one browser page.
"""
from __future__ import annotations

import io
import sys
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

CANVAS = 800      # SVG drawing size
OUTPUT = 640      # saved JPEG size (crisp on retina product pages, ~40-70 KB each)


class Renderer:
    def __init__(self) -> None:
        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch()
        self._page = self._browser.new_page(viewport={"width": CANVAS, "height": CANVAS})

    def render(self, svg: str, out: Path, quality: int = 84) -> None:
        html = f'<html><body style="margin:0;background:#fff">{svg}</body></html>'
        self._page.set_content(html)
        png = self._page.screenshot(clip={"x": 0, "y": 0, "width": CANVAS, "height": CANVAS})
        img = Image.open(io.BytesIO(png)).convert("RGB").resize((OUTPUT, OUTPUT), Image.LANCZOS)
        out.parent.mkdir(parents=True, exist_ok=True)
        img.save(out, "JPEG", quality=quality, optimize=True, progressive=True)

    def close(self) -> None:
        self._browser.close()
        self._pw.stop()


if __name__ == "__main__":
    out_dir = Path(sys.argv[1])
    r = Renderer()
    for f in sys.argv[2:]:
        r.render(Path(f).read_text(), out_dir / (Path(f).stem + ".jpg"))
    r.close()
