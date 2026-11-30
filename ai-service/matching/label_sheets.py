"""Builds blind labelling sheets for product matching.

For each anchor, the matcher's top picks are mixed with random eligible candidates (same role for
"pairs well with", same category for "more like this"), shuffled, and drawn as image pairs with neutral
captions (no scores, no reasons, no source). A person then labels each pair GOOD or POOR in
eval/labels.json; `python -m matching.evaluate` scores the matcher against those labels.

    python -m matching.label_sheets            # writes eval/pairs.json and eval/sheets/*.jpg
"""

from __future__ import annotations

import json
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from .profiles import SEEDS, catalogue_profiles
from .scoring import COMPLEMENTS, complements, similar

OUT = Path(__file__).with_name("eval")
TOP, RANDOM = 3, 3


def _font(size: int):
    for f in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arial.ttf"):
        try:
            return ImageFont.truetype(f, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _image(raw: dict, colour: str | None) -> Image.Image:
    v = next((v for v in raw["variants"] if colour and v["colourName"] == colour), raw["variants"][0])
    return Image.open(SEEDS / "images" / v["image"]).convert("RGB").resize((220, 220))


def build(seed: int = 11) -> list[dict]:
    rng = random.Random(seed)
    profiles, raw = catalogue_profiles(with_vectors=True)
    pool = list(profiles.values())
    pairs: list[dict] = []

    # "Pairs well with": anchors spread over garment and home uses
    wanted = ["KURTA", "KURTA", "SAREE", "DRESS", "SHIRT", "LEHENGA", "CURTAIN", "BEDSHEET"]
    used: set[str] = set()
    for use in wanted:
        anchor = next(p for p in sorted(pool, key=lambda p: (p.price, p.id)) if use in p.usage and p.id not in used and p.colours and rng.random() < 0.6)
        used.add(anchor.id)
        colour = anchor.colours[0]
        top = complements(anchor, pool, TOP, colour=colour)
        roles = {t for u in anchor.usage for t in COMPLEMENTS.get(u, {})}
        top_ids = {m.product_id for m in top}
        eligible = [p for p in pool if p.id != anchor.id and p.id not in top_ids and set(p.usage) & roles]
        rand = complements(anchor, rng.sample(eligible, min(RANDOM, len(eligible))), RANDOM, per_seller=99, colour=colour)
        for m, src in [*((m, "matcher") for m in top), *((m, "random") for m in rand)]:
            pairs.append({"task": "complement", "anchor": anchor.id, "candidate": m.product_id, "anchorColour": colour.name, "candidateColour": m.colour, "role": m.role, "source": src, "score": m.score})

    # "More like this"
    for use in ["KURTA", "SAREE", "SHIRT", "DUPATTA", "CURTAIN", "DRESS"]:
        anchor = next(p for p in sorted(pool, key=lambda p: (-p.price, p.id)) if use in p.usage and p.id not in used and rng.random() < 0.5)
        used.add(anchor.id)
        top = similar(anchor, pool, TOP)
        top_ids = {m.product_id for m in top}
        same_cat = [p for p in pool if p.id != anchor.id and p.id not in top_ids and p.category.split("-")[0] == anchor.category.split("-")[0]]
        rand = similar(anchor, rng.sample(same_cat, min(RANDOM, len(same_cat))) + [anchor], RANDOM, per_seller=99)
        for m, src in [*((m, "matcher") for m in top), *((m, "random") for m in rand)]:
            pairs.append({"task": "similar", "anchor": anchor.id, "candidate": m.product_id, "anchorColour": None, "candidateColour": None, "role": None, "source": src, "score": m.score})

    rng.shuffle(pairs)
    for i, p in enumerate(pairs):
        p["id"] = f"m{i + 1:03d}"
    OUT.mkdir(exist_ok=True)
    (OUT / "pairs.json").write_text(json.dumps(pairs, indent=1), encoding="utf-8")
    draw_sheets(pairs, profiles, raw)
    return pairs


def draw_sheets(pairs: list[dict], profiles, raw, per_sheet: int = 12) -> None:
    sheets = OUT / "sheets"
    sheets.mkdir(exist_ok=True)
    f, small = _font(15), _font(13)
    for s in range(0, len(pairs), per_sheet):
        chunk = pairs[s : s + per_sheet]
        W, rowh = 1000, 250
        img = Image.new("RGB", (W, rowh * len(chunk)), "white")
        d = ImageDraw.Draw(img)
        for r, p in enumerate(chunk):
            y = r * rowh
            a, c = profiles[p["anchor"]], profiles[p["candidate"]]
            img.paste(_image(raw[p["anchor"]], p["anchorColour"]), (10, y + 15))
            img.paste(_image(raw[p["candidate"]], p["candidateColour"]), (490, y + 15))
            q = "pair well?" if p["task"] == "complement" else "a good alternative?"
            d.text((240, y + 20), f"{p['id']}  {q}", fill="black", font=f)
            d.text((240, y + 50), f"A: {a.name[:30]}", fill="black", font=small)
            d.text((240, y + 70), f"   {a.material.lower()}, {a.pattern.lower()}, {a.gsm} gsm", fill="#444", font=small)
            d.text((240, y + 90), f"   for {', '.join(u.lower() for u in a.usage[:3])}", fill="#444", font=small)
            d.text((720, y + 20), f"B: {c.name[:26]}", fill="black", font=small)
            d.text((720, y + 40), f"   {c.material.lower()}, {c.pattern.lower()}, {c.gsm} gsm", fill="#444", font=small)
            d.text((720, y + 60), f"   for {', '.join(u.lower() for u in c.usage[:3])}", fill="#444", font=small)
            if p["role"]:
                d.text((720, y + 80), f"   used {p['role']}", fill="#444", font=small)
            d.text((720, y + 100), f"   ₹{c.price:,.0f} vs A ₹{a.price:,.0f}", fill="#444", font=small)
            d.line((0, y + rowh - 1, W, y + rowh - 1), fill="#ddd")
        img.save(sheets / f"sheet-{s // per_sheet + 1}.jpg", quality=85)




if __name__ == "__main__":
    ps = build()
    print(f"{len(ps)} pairs -> {OUT / 'pairs.json'} and {len(list((OUT / 'sheets').glob('*.jpg')))} sheets")
