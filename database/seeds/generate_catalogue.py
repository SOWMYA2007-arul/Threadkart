"""
ThreadKart sample-catalogue generator (deterministic).

Outputs
  database/seeds/catalogue.json   categories, sample sellers, products, variants, collections
  database/seeds/images/*.jpg     rendered product images (one per colour, plus garment close-ups)

Two parts:
  * fabrics by the metre (the original sample catalogue; its data is kept byte-identical because
    evaluation labels refer to these products), and
  * ready-made garments (garment_catalogue.py): sarees, lehengas, suits, kurtis, western wear,
    men's kurtas, T-shirts and nightwear, with sizes.

Images are original illustrations rendered by render/ (SVG drawn in code, rasterised by headless
Chromium): draped fabric with real print motifs, woven texture, zari borders and fold lighting;
garments on a dress form, a hanger or as a flat-lay. They are labelled as illustrations in the UI.
To use real photos instead, put them in database/seeds/photos/<file name>.jpg (same names as in
images/) and re-run the seed: photos there take precedence.

All sellers are fictional. No GSTINs are generated (to avoid colliding with real ones).
Reviews and orders are NOT part of the catalogue: they come from real checkouts, or from the
clearly labelled demo-activity script (backend/scripts/seed-demo.ts).

Usage:  python database/seeds/generate_catalogue.py [--no-render]
Needs Pillow and Playwright for Python with Chromium (pip install pillow playwright; playwright install chromium).
"""
from __future__ import annotations

import hashlib
import json
import math
import random
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent
IMG_DIR = ROOT / "images"
SIZE = 420
rng = random.Random(20261120)

# --------------------------------------------------------------------------- colours
COLOURS = [
    ("Ivory", "#F4EFE3", "WHITE"), ("Off White", "#ECE6D8", "WHITE"), ("Pure White", "#FAFAF7", "WHITE"),
    ("Beige", "#D8C7A6", "BEIGE"), ("Sand", "#C9B48F", "BEIGE"), ("Mustard", "#D4A017", "YELLOW"),
    ("Turmeric", "#E0A526", "YELLOW"), ("Lemon", "#E9DA6F", "YELLOW"), ("Rust", "#B7472A", "ORANGE"),
    ("Saffron", "#F08A24", "ORANGE"), ("Peach", "#F4B79A", "ORANGE"), ("Coral", "#E8705F", "PINK"),
    ("Rani Pink", "#D1246E", "PINK"), ("Blush", "#EDBFC4", "PINK"), ("Maroon", "#6E1F2A", "RED"),
    ("Crimson", "#B0182B", "RED"), ("Sindoor Red", "#C8102E", "RED"), ("Bottle Green", "#1F5135", "GREEN"),
    ("Mint", "#A8D5BA", "GREEN"), ("Olive", "#6B7A3A", "GREEN"), ("Parrot Green", "#5DAE3B", "GREEN"),
    ("Peacock Blue", "#0F6E83", "BLUE"), ("Navy", "#1F2A5A", "BLUE"), ("Indigo", "#2E3A87", "BLUE"),
    ("Sky Blue", "#8CC4E8", "BLUE"), ("Powder Blue", "#B7CCE0", "BLUE"), ("Lavender", "#B9A6D6", "PURPLE"),
    ("Wine", "#5B1A3A", "PURPLE"), ("Purple", "#5E2E86", "PURPLE"), ("Chocolate", "#4E3326", "BROWN"),
    ("Coffee", "#6F4E37", "BROWN"), ("Charcoal", "#36383C", "GREY"), ("Ash Grey", "#A3A6A8", "GREY"),
    ("Black", "#151515", "BLACK"), ("Antique Gold", "#B8913B", "GOLD"),
]
CBY = {c[0]: c for c in COLOURS}

OWNERS = {"ganga": "Ramesh Prasad", "kaveri": "Lakshmi Narayanan", "sanganer": "Mohan Lal Chhipa", "awadh": "Nasreen Fatima", "tapti": "Jignesh Shah", "noyyal": "Senthil Kumar", "bhagalpur": "Arvind Jha", "panipat": "Sunil Goyal", "malwa": "Prakash Jain", "rangoli": "Kavita Sharma", "vivah": "Ritu Malhotra", "tant": "Subhasis Basak", "ikat": "Ravi Gajam", "coastal": "Ancy Fernandes", "knit": "Murugesan P", "nidra": "Shobha Iyer", "silkhouse": "Manjunath Gowda"}  # fictional people


def pick_colours(names: list[str], k: int) -> list[tuple[str, str, str]]:
    return [CBY[n] for n in rng.sample(names, min(k, len(names)))]

PASTELS = ["Mint", "Powder Blue", "Blush", "Peach", "Lavender", "Lemon", "Sky Blue", "Ivory"]
BRIGHTS = ["Rani Pink", "Saffron", "Parrot Green", "Turmeric", "Peacock Blue", "Crimson", "Mustard", "Coral"]
DEEPS = ["Maroon", "Navy", "Bottle Green", "Wine", "Purple", "Indigo", "Chocolate", "Black"]
NEUTRALS = ["Ivory", "Off White", "Beige", "Sand", "Ash Grey", "Charcoal", "Coffee", "Pure White"]
SHIRTING = ["Pure White", "Sky Blue", "Powder Blue", "Navy", "Ash Grey", "Lavender", "Blush", "Olive"]
SUITING = ["Charcoal", "Navy", "Black", "Coffee", "Ash Grey", "Olive", "Beige"]

# --------------------------------------------------------------------------- drawing
def hex_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]

def shade(rgb, f: float):
    return tuple(max(0, min(255, int(c * f))) for c in rgb)

def mix(a, b, t: float):
    return tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3))

def accent_for(base_rgb):
    lum = 0.299 * base_rgb[0] + 0.587 * base_rgb[1] + 0.114 * base_rgb[2]
    choices = DEEPS if lum > 150 else ["Ivory", "Antique Gold", "Turmeric", "Blush", "Mint"]
    return hex_rgb(CBY[rng.choice(choices)][1])

def weave_texture(img: Image.Image, strength: float = 0.06, step: int = 3):
    d = ImageDraw.Draw(img, "RGBA")
    a = int(255 * strength)
    for x in range(0, SIZE, step):
        d.line([(x, 0), (x, SIZE)], fill=(0, 0, 0, a // 2))
    for y in range(0, SIZE, step):
        d.line([(0, y), (SIZE, y)], fill=(255, 255, 255, a // 2))

def slub_texture(img, base):
    d = ImageDraw.Draw(img)
    for _ in range(260):
        y = rng.randint(0, SIZE)
        x = rng.randint(-40, SIZE)
        d.line([(x, y), (x + rng.randint(20, 90), y)], fill=shade(base, rng.uniform(0.86, 1.12)), width=rng.choice([1, 1, 2]))

def flower(d, cx, cy, r, petal, centre):
    for k in range(5):
        ang = k * 2 * math.pi / 5
        px, py = cx + r * 0.55 * math.cos(ang), cy + r * 0.55 * math.sin(ang)
        d.ellipse([px - r * 0.45, py - r * 0.45, px + r * 0.45, py + r * 0.45], fill=petal)
    d.ellipse([cx - r * 0.28, cy - r * 0.28, cx + r * 0.28, cy + r * 0.28], fill=centre)

def paisley(d, cx, cy, s, fill, inner):
    pts = []
    for t in range(0, 360, 12):
        a = math.radians(t)
        r = s * (0.55 + 0.45 * math.cos(a / 2) ** 2)
        pts.append((cx + r * math.cos(a) * 0.7, cy + r * math.sin(a)))
    pts.append((cx + s * 0.9, cy - s * 1.1))
    d.polygon(pts, fill=fill)
    d.ellipse([cx - s * 0.25, cy - s * 0.2, cx + s * 0.25, cy + s * 0.3], fill=inner)

def draw_swatch(pattern: str, base_hex: str, path: Path, gold: bool = False):
    base = hex_rgb(base_hex)
    acc = hex_rgb(CBY["Antique Gold"][1]) if gold else accent_for(base)
    img = Image.new("RGB", (SIZE, SIZE), base)
    d = ImageDraw.Draw(img)

    if pattern == "SOLID":
        weave_texture(img)
    elif pattern == "SLUB":
        slub_texture(img, base)
        weave_texture(img, 0.04)
    elif pattern == "TWILL":
        dark = sum(base) < 200
        line = mix(base, (255, 255, 255), 0.12) if dark else shade(base, 0.88)
        for i in range(-SIZE, SIZE, 6):
            d.line([(i, 0), (i + SIZE, SIZE)], fill=line, width=2)
    elif pattern == "STRIPES":
        w = rng.choice([10, 16, 24])
        for x in range(0, SIZE, w * 2):
            d.rectangle([x, 0, x + max(3, w // 3), SIZE], fill=acc)
        weave_texture(img, 0.05)
    elif pattern == "CHECKS":
        w = rng.choice([18, 28, 40])
        for x in range(0, SIZE, w):
            d.rectangle([x, 0, x + w // 4, SIZE], fill=mix(base, acc, 0.55))
        for y in range(0, SIZE, w):
            d.rectangle([0, y, SIZE, y + w // 4], fill=mix(base, acc, 0.55))
        weave_texture(img, 0.04)
    elif pattern == "POLKA":
        s = rng.choice([22, 30])
        for yi, y in enumerate(range(0, SIZE + s, s)):
            for x in range(0, SIZE + s, s):
                ox = s // 2 if yi % 2 else 0
                d.ellipse([x + ox - 4, y - 4, x + ox + 4, y + 4], fill=acc)
    elif pattern == "FLORAL":
        for _ in range(26):
            flower(d, rng.randint(0, SIZE), rng.randint(0, SIZE), rng.randint(16, 30), acc, shade(acc, 0.6) if not gold else base)
        for _ in range(40):
            x, y = rng.randint(0, SIZE), rng.randint(0, SIZE)
            d.ellipse([x - 5, y - 2, x + 5, y + 2], fill=mix(base, (60, 110, 60), 0.6))
    elif pattern == "PAISLEY":
        for yi, y in enumerate(range(30, SIZE, 70)):
            for x in range(30, SIZE, 80):
                paisley(d, x + (40 if yi % 2 else 0), y, 18, acc, base)
    elif pattern == "GEOMETRIC":
        s = 42
        for y in range(0, SIZE + s, s):
            for x in range(0, SIZE + s, s):
                d.polygon([(x, y - s // 2), (x + s // 2, y), (x, y + s // 2), (x - s // 2, y)], outline=acc, width=3)
    elif pattern == "IKAT":
        s = 56
        for y in range(0, SIZE + s, s):
            for x in range(0, SIZE + s, s):
                d.polygon([(x, y - s // 2), (x + s // 3, y), (x, y + s // 2), (x - s // 3, y)], fill=acc)
        img = img.filter(ImageFilter.GaussianBlur(1.6))
        d = ImageDraw.Draw(img)
        for x in range(0, SIZE, 7):
            d.line([(x, 0), (x, SIZE)], fill=shade(base, 0.95))
    elif pattern == "ETHNIC":  # block-print butis in rows
        for yi, y in enumerate(range(20, SIZE, 44)):
            for x in range(20, SIZE, 44):
                cx = x + (22 if yi % 2 else 0)
                d.ellipse([cx - 7, y - 7, cx + 7, y + 7], fill=acc)
                d.ellipse([cx - 3, y - 3, cx + 3, y + 3], fill=base)
        d.rectangle([0, SIZE - 46, SIZE, SIZE - 38], fill=acc)
    elif pattern == "ABSTRACT":
        for _ in range(18):
            x, y = rng.randint(-40, SIZE), rng.randint(-40, SIZE)
            w, h = rng.randint(40, 140), rng.randint(20, 80)
            d.ellipse([x, y, x + w, y + h], fill=mix(base, acc, rng.uniform(0.3, 0.8)))
        img = img.filter(ImageFilter.GaussianBlur(2.5))
    elif pattern == "EMBROIDERED":
        weave_texture(img, 0.05)
        thread = mix(base, (255, 255, 255), 0.65) if not gold else acc
        for yi, y in enumerate(range(18, SIZE, 36)):
            for x in range(18, SIZE, 36):
                cx = x + (18 if yi % 2 else 0)
                for k in range(6):
                    a = k * math.pi / 3
                    d.line([(cx, y), (cx + 9 * math.cos(a), y + 9 * math.sin(a))], fill=thread, width=2)
    elif pattern == "ZARI":  # brocade buti with gold border
        weave_texture(img, 0.05)
        g = hex_rgb(CBY["Antique Gold"][1])
        for yi, y in enumerate(range(28, SIZE - 70, 52)):
            for x in range(28, SIZE, 52):
                paisley(d, x + (26 if yi % 2 else 0), y, 10, g, base)
        d.rectangle([0, SIZE - 70, SIZE, SIZE], fill=g)
        for x in range(0, SIZE, 18):
            d.polygon([(x, SIZE - 70), (x + 9, SIZE - 56), (x + 18, SIZE - 70)], fill=base)
    else:
        weave_texture(img)

    # soft fold shading so it reads as cloth
    shadow = Image.new("L", (SIZE, SIZE), 0)
    sd = ImageDraw.Draw(shadow)
    for i in range(SIZE):
        sd.line([(i, 0), (i, SIZE)], fill=int(18 * (1 + math.sin(i / 55))))
    img = Image.composite(Image.new("RGB", (SIZE, SIZE), (0, 0, 0)), img, shadow)
    # The old Pillow swatch is no longer saved (images come from render/); it is still drawn because
    # drawing consumes the shared random stream, and the fabric products' data must not change.
    if path is not None:
        img.save(path, "JPEG", quality=80, optimize=True)

# --------------------------------------------------------------------------- taxonomy
CATEGORIES = [
    # slug, name, parent, description
    ("cotton", "Cotton", None, "Everyday breathable cottons: cambric, poplin, mulmul and khadi."),
    ("cotton-cambric", "Cambric", "cotton", None), ("cotton-poplin", "Poplin", "cotton", None),
    ("cotton-mulmul", "Mulmul", "cotton", None), ("cotton-khadi", "Khadi", "cotton", None),
    ("silk", "Silk", None, "Handwoven and mill silks from India's weaving clusters."),
    ("silk-banarasi", "Banarasi", "silk", None), ("silk-tussar", "Tussar", "silk", None), ("silk-chanderi", "Chanderi", "silk", None),
    ("linen", "Linen", None, "Pure and blended linens for shirts, dresses and summer suits."),
    ("polyester-blends", "Polyester & Blends", None, "Georgette, chiffon, crepe and rayon: fluid drapes, easy care."),
    ("blends-georgette", "Georgette", "polyester-blends", None), ("blends-chiffon", "Chiffon", "polyester-blends", None),
    ("blends-crepe", "Crepe", "polyester-blends", None), ("blends-rayon", "Rayon", "polyester-blends", None),
    ("dress-materials", "Dress Materials", None, "Unstitched suit sets: top, bottom and dupatta fabric together."),
    ("saree-materials", "Saree Materials", None, "Unstitched sarees with blouse piece."),
    ("shirting-suiting", "Shirting & Suiting", None, "Fabrics for shirts, trousers, blazers and suits."),
    ("shirting", "Shirting", "shirting-suiting", None), ("suiting", "Suiting", "shirting-suiting", None),
    ("printed-fabrics", "Printed Fabrics", None, "Hand block, kalamkari and digital prints by the metre."),
    ("prints-block", "Hand Block Print", "printed-fabrics", None), ("prints-digital", "Digital Print", "printed-fabrics", None),
    ("embroidered-fabrics", "Embroidered Fabrics", None, "Chikankari, schiffli and thread-work fabrics."),
    ("embroidered-chikankari", "Chikankari", "embroidered-fabrics", None), ("embroidered-schiffli", "Schiffli", "embroidered-fabrics", None),
    ("home-furnishing", "Home Furnishing", None, "Curtain, upholstery and bed-linen fabrics."),
    ("home-curtain", "Curtain Fabric", "home-furnishing", None), ("home-upholstery", "Upholstery", "home-furnishing", None),
    ("home-bed-linen", "Bed Linen", "home-furnishing", None),
]

SELLERS = [
    ("ganga", "Ganga Handloom House", "WEAVER", "Varanasi, Uttar Pradesh", "Third-generation Banarasi weavers working with a cluster of 40 handlooms."),
    ("kaveri", "Kaveri Silk Weavers", "WEAVER", "Kanchipuram, Tamil Nadu", "Pure mulberry silk sarees woven on pit looms with traditional korvai borders."),
    ("sanganer", "Sanganer Print Studio", "MANUFACTURER", "Jaipur, Rajasthan", "Hand block printing with natural and azo-free dyes on cotton and mulmul."),
    ("awadh", "Awadh Chikan Karigar", "MANUFACTURER", "Lucknow, Uttar Pradesh", "Hand chikankari on georgette, cotton and mul by women artisans."),
    ("tapti", "Tapti Textile Traders", "WHOLESALER", "Surat, Gujarat", "Wholesale georgette, chiffon, crepe and digital prints; bulk orders welcome."),
    ("noyyal", "Noyyal Cotton Mills", "MANUFACTURER", "Erode, Tamil Nadu", "Mill-made cottons, shirting and wide-width bed sheeting."),
    ("bhagalpur", "Bhagalpur Tussar Collective", "WEAVER", "Bhagalpur, Bihar", "Tussar silk and linen woven by a weavers' collective."),
    ("panipat", "Panipat Home Looms", "MANUFACTURER", "Panipat, Haryana", "Curtain, upholstery and furnishing fabrics in wide widths."),
    ("malwa", "Malwa Suiting Co.", "TRADER", "Bhilwara, Rajasthan", "Suiting and shirting from Bhilwara's mills, by the metre or the bale."),
]

CARE = {
    "cotton": "Gentle machine wash cold with similar colours. Dry in shade. Warm iron. Expect 2–3% shrinkage on first wash unless pre-shrunk.",
    "silk": "Dry clean only. Store wrapped in muslin away from direct sunlight. Iron on silk setting with a pressing cloth.",
    "linen": "Hand or gentle machine wash cold. Line dry. Iron while slightly damp. Softens with every wash.",
    "synthetic": "Hand wash cold or gentle cycle. Do not wring. Dry flat in shade. Low iron.",
    "embroidered": "Hand wash cold with mild detergent or dry clean. Do not scrub embroidery. Iron on reverse.",
    "home": "Dry clean recommended for curtains and upholstery. Vacuum regularly. Avoid prolonged direct sunlight.",
    "wool": "Dry clean only. Steam press. Store with moth repellent.",
}
SHIP_METRE = "Cut to order and dispatched in 2–3 business days. Fabric is sent as one continuous length."
SHIP_PIECE = "Dispatched in 2–4 business days, folded in tissue."

# Product templates ------------------------------------------------------------
# name_parts: (adjectives, base noun). Each template yields `count` products.
T = []
def tpl(**kw):
    T.append(kw)

tpl(cat="cotton-cambric", sellers=["noyyal", "sanganer"], count=8, names=[("Soft", "Pure Cotton Cambric"), ("Combed", "Cotton Cambric"), ("Premium", "Cambric Cotton")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID"], weave="PLAIN", gsm=(80, 100), widths=[44, 58], price=(95, 180),
    usage=["KURTA", "DRESS", "LINING", "SHIRT"], occasion=["CASUAL"], texture="Smooth, lightweight", care="cotton", colours=PASTELS + NEUTRALS + BRIGHTS, wholesale=0.6)
tpl(cat="cotton-poplin", sellers=["noyyal"], count=6, names=[("Mercerised", "Cotton Poplin"), ("Crisp", "Poplin"), ("Fine", "Cotton Poplin")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID", "STRIPES"], weave="PLAIN", gsm=(110, 130), widths=[58], price=(130, 220),
    usage=["SHIRT", "DRESS", "UNIFORM"], occasion=["CASUAL", "FORMAL"], texture="Crisp with a subtle sheen", care="cotton", colours=SHIRTING + BRIGHTS, wholesale=0.8)
tpl(cat="cotton-mulmul", sellers=["sanganer", "noyyal"], count=7, names=[("Featherlight", "Mulmul Cotton"), ("Sheer", "Cotton Mulmul"), ("Summer", "Mul Cotton")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID", "FLORAL", "ETHNIC"], weave="PLAIN", gsm=(55, 75), widths=[44], price=(110, 210),
    usage=["KURTA", "DRESS", "DUPATTA", "KIDSWEAR"], occasion=["CASUAL"], texture="Very soft, airy, slightly sheer", care="cotton", colours=PASTELS + ["Ivory", "Off White"], wholesale=0.4)
tpl(cat="cotton-khadi", sellers=["bhagalpur", "ganga"], count=5, names=[("Handspun", "Khadi Cotton"), ("Organic", "Khadi"), ("Handloom", "Khadi Cotton")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID", "SLUB", "CHECKS"], weave="PLAIN", gsm=(130, 170), widths=[44], price=(190, 360),
    usage=["KURTA", "SHIRT", "JACKET"], occasion=["CASUAL", "FESTIVE"], texture="Textured, slubbed, breathable", care="cotton", colours=NEUTRALS + ["Mustard", "Indigo", "Rust", "Olive"], wholesale=0.3, handloom=True)
tpl(cat="silk-banarasi", sellers=["ganga"], count=8, names=[("Handwoven", "Banarasi Silk Brocade"), ("Katan", "Banarasi Silk"), ("Zari Buti", "Banarasi Silk")],
    material="SILK", fibres=[("Silk", 100)], patterns=["ZARI"], weave="JACQUARD", gsm=(70, 110), widths=[44], price=(950, 2600),
    usage=["LEHENGA", "BLOUSE", "JACKET", "KURTA"], occasion=["BRIDAL", "FESTIVE"], texture="Rich, structured brocade with metallic zari", care="silk", colours=DEEPS + ["Crimson", "Rani Pink", "Sindoor Red", "Peacock Blue", "Mustard"], wholesale=0.2, gold=True, handloom=True)
tpl(cat="silk-tussar", sellers=["bhagalpur"], count=6, names=[("Natural", "Tussar Silk"), ("Handloom", "Tussar Silk"), ("Ghicha", "Tussar Silk")],
    material="SILK", fibres=[("Tussar Silk", 100)], patterns=["SOLID", "SLUB", "STRIPES"], weave="PLAIN", gsm=(70, 100), widths=[44], price=(600, 1400),
    usage=["SAREE_BLOUSE", "KURTA", "JACKET", "DUPATTA"], occasion=["FESTIVE", "FORMAL"], texture="Dull-gold natural sheen, slubbed", care="silk", colours=["Beige", "Sand", "Antique Gold", "Rust", "Maroon", "Bottle Green", "Charcoal"], wholesale=0.3, handloom=True)
tpl(cat="silk-chanderi", sellers=["ganga", "bhagalpur"], count=6, names=[("Silk Cotton", "Chanderi"), ("Pure", "Chanderi Silk"), ("Buti", "Chanderi")],
    material="SILK", fibres=[("Silk", 60), ("Cotton", 40)], patterns=["SOLID", "ZARI"], weave="PLAIN", gsm=(50, 70), widths=[44], price=(290, 620),
    usage=["KURTA", "DUPATTA", "DRESS"], occasion=["FESTIVE", "CASUAL"], texture="Sheer, glossy, lightweight", care="silk", colours=PASTELS + ["Mustard", "Rani Pink"], wholesale=0.4, gold=True, handloom=True)
tpl(cat="linen", sellers=["bhagalpur", "malwa"], count=9, names=[("Pure", "Linen"), ("European Flax", "Linen"), ("Cotton Linen", "Blend"), ("Washed", "Linen")],
    material="LINEN", fibres=[("Linen", 100)], patterns=["SOLID", "SLUB", "CHECKS", "STRIPES"], weave="PLAIN", gsm=(140, 200), widths=[58], price=(360, 920),
    usage=["SHIRT", "DRESS", "TROUSER", "KURTA"], occasion=["CASUAL", "FORMAL"], texture="Crisp, textured, cool to wear", care="linen", colours=NEUTRALS + ["Sky Blue", "Olive", "Rust", "Navy", "Mint"], wholesale=0.6)
tpl(cat="blends-georgette", sellers=["tapti", "awadh"], count=8, names=[("Faux", "Georgette"), ("Viscose", "Georgette"), ("Pure", "Georgette")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["SOLID", "FLORAL", "ABSTRACT"], weave="PLAIN", gsm=(55, 75), widths=[44, 58], price=(140, 330),
    usage=["SAREE", "DUPATTA", "DRESS", "KURTA"], occasion=["FESTIVE", "PARTY"], texture="Fluid, grainy, flowing drape", care="synthetic", colours=BRIGHTS + DEEPS + PASTELS, wholesale=0.8)
tpl(cat="blends-chiffon", sellers=["tapti"], count=5, names=[("Sheer", "Chiffon"), ("Soft", "Chiffon"), ("Printed", "Chiffon")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["SOLID", "FLORAL", "POLKA"], weave="PLAIN", gsm=(30, 45), widths=[44], price=(120, 280),
    usage=["DUPATTA", "SAREE", "DRESS"], occasion=["PARTY", "FESTIVE"], texture="Very sheer, light, floaty", care="synthetic", colours=PASTELS + BRIGHTS, wholesale=0.8)
tpl(cat="blends-crepe", sellers=["tapti"], count=5, names=[("Moss", "Crepe"), ("Satin Back", "Crepe"), ("American", "Crepe")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["SOLID", "ABSTRACT", "GEOMETRIC"], weave="CREPE", gsm=(80, 120), widths=[44, 58], price=(160, 350),
    usage=["DRESS", "KURTA", "TOP"], occasion=["PARTY", "CASUAL", "FORMAL"], texture="Pebbly surface, matte, wrinkle resistant", care="synthetic", colours=DEEPS + BRIGHTS, wholesale=0.8)
tpl(cat="blends-rayon", sellers=["tapti", "sanganer"], count=6, names=[("Printed", "Rayon"), ("Soft", "Rayon Slub"), ("Viscose", "Rayon")],
    material="VISCOSE", fibres=[("Viscose Rayon", 100)], patterns=["FLORAL", "ETHNIC", "SOLID", "GEOMETRIC"], weave="PLAIN", gsm=(100, 130), widths=[44, 58], price=(90, 175),
    usage=["KURTA", "DRESS", "PALAZZO", "TOP"], occasion=["CASUAL"], texture="Silky soft, cool, drapey", care="synthetic", colours=BRIGHTS + PASTELS, wholesale=0.7)
tpl(cat="dress-materials", sellers=["sanganer", "awadh", "tapti"], count=9, unit="SET", names=[("Block Print Cotton", "Suit Set"), ("Chikankari Georgette", "Suit Set"), ("Chanderi", "Suit Set with Dupatta"), ("Mulmul", "Unstitched Suit")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["ETHNIC", "FLORAL", "EMBROIDERED", "PAISLEY"], weave="PLAIN", gsm=(70, 120), widths=[44], price=(650, 2800),
    usage=["SALWAR_SUIT"], occasion=["CASUAL", "FESTIVE"], texture="Coordinated set", care="cotton", colours=PASTELS + BRIGHTS, wholesale=0.4,
    pack="Top 2.5 m + bottom 2.5 m + dupatta 2.25 m")
tpl(cat="saree-materials", sellers=["kaveri"], count=7, unit="PIECE", names=[("Pure Silk", "Kanjivaram Saree"), ("Korvai Border", "Kanjivaram Silk Saree"), ("Temple Border", "Silk Saree")],
    material="SILK", fibres=[("Mulberry Silk", 100)], patterns=["ZARI"], weave="JACQUARD", gsm=(90, 130), widths=[47], price=(6500, 24000),
    usage=["SAREE"], occasion=["BRIDAL", "FESTIVE"], texture="Heavy, lustrous, structured", care="silk", colours=["Crimson", "Maroon", "Peacock Blue", "Bottle Green", "Mustard", "Rani Pink", "Purple"], wholesale=0.1, gold=True, handloom=True,
    pack="5.5 m saree + 0.8 m blouse piece")
tpl(cat="saree-materials", sellers=["sanganer", "tapti"], count=6, unit="PIECE", names=[("Hand Block", "Cotton Saree"), ("Printed", "Georgette Saree"), ("Mulmul", "Cotton Saree")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["ETHNIC", "FLORAL", "PAISLEY"], weave="PLAIN", gsm=(60, 90), widths=[46], price=(750, 2400),
    usage=["SAREE"], occasion=["CASUAL", "FESTIVE"], texture="Soft, easy drape", care="cotton", colours=BRIGHTS + PASTELS, wholesale=0.5, pack="5.5 m saree + 0.8 m blouse piece")
tpl(cat="shirting", sellers=["malwa", "noyyal"], count=9, names=[("Giza Cotton", "Shirting"), ("Oxford", "Shirting"), ("Twill", "Shirting"), ("Linen Blend", "Shirting"), ("Dobby", "Shirting")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID", "STRIPES", "CHECKS"], weave="TWILL", gsm=(100, 140), widths=[58], price=(180, 460),
    usage=["SHIRT"], occasion=["FORMAL", "CASUAL"], texture="Smooth, crisp hand", care="cotton", colours=SHIRTING, wholesale=0.8)
tpl(cat="suiting", sellers=["malwa"], count=7, names=[("Poly Viscose", "Suiting"), ("Wool Blend", "Suiting"), ("Herringbone", "Suiting"), ("Tropical Wool", "Suiting")],
    material="POLYESTER", fibres=[("Polyester", 65), ("Viscose", 35)], patterns=["TWILL", "SOLID", "CHECKS"], weave="TWILL", gsm=(230, 320), widths=[58], price=(280, 1800),
    usage=["TROUSER", "BLAZER", "SUIT"], occasion=["FORMAL"], texture="Firm, smooth, holds a crease", care="wool", colours=SUITING, wholesale=0.9)
tpl(cat="prints-block", sellers=["sanganer"], count=9, names=[("Sanganeri", "Hand Block Print Cotton"), ("Dabu", "Mud Resist Print"), ("Bagru", "Block Print"), ("Indigo", "Block Print Cotton")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["ETHNIC", "FLORAL", "PAISLEY"], weave="PLAIN", gsm=(95, 130), widths=[44], price=(160, 330),
    usage=["KURTA", "DRESS", "SHIRT", "CUSHION"], occasion=["CASUAL"], texture="Soft, hand-printed with slight irregularities", care="cotton", colours=["Indigo", "Ivory", "Rust", "Mustard", "Rani Pink", "Bottle Green", "Off White"], wholesale=0.5, handloom=False)
tpl(cat="prints-digital", sellers=["tapti"], count=7, names=[("Digital Print", "Crepe"), ("Digital Print", "Georgette"), ("Tropical", "Digital Print"), ("Abstract", "Digital Print")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["ABSTRACT", "FLORAL", "GEOMETRIC"], weave="PLAIN", gsm=(70, 110), widths=[44, 58], price=(180, 390),
    usage=["DRESS", "KURTA", "TOP", "SCARF"], occasion=["PARTY", "CASUAL"], texture="Smooth with vivid print", care="synthetic", colours=BRIGHTS + DEEPS, wholesale=0.8)
tpl(cat="embroidered-chikankari", sellers=["awadh"], count=8, names=[("Hand Chikankari", "Georgette"), ("Chikankari", "Cotton"), ("Lucknowi Chikan", "Mul"), ("Jaali Chikankari", "Fabric")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["EMBROIDERED"], weave="PLAIN", gsm=(70, 110), widths=[44], price=(460, 1250),
    usage=["KURTA", "DRESS", "DUPATTA"], occasion=["FESTIVE", "CASUAL"], texture="Delicate shadow and raised hand embroidery", care="embroidered", colours=PASTELS + ["Pure White", "Ivory", "Navy", "Maroon"], wholesale=0.3, handloom=False)
tpl(cat="embroidered-schiffli", sellers=["tapti"], count=5, names=[("Schiffli", "Cotton"), ("Eyelet", "Schiffli"), ("Floral Schiffli", "Embroidery")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["EMBROIDERED", "FLORAL"], weave="PLAIN", gsm=(90, 120), widths=[44], price=(220, 460),
    usage=["DRESS", "TOP", "KIDSWEAR"], occasion=["CASUAL"], texture="Machine embroidered, eyelet detailing", care="embroidered", colours=PASTELS + ["Pure White"], wholesale=0.7)
tpl(cat="home-curtain", sellers=["panipat"], count=6, names=[("Blackout", "Curtain Fabric"), ("Sheer Voile", "Curtain Fabric"), ("Jacquard", "Curtain Fabric"), ("Linen Look", "Curtain Fabric")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["SOLID", "GEOMETRIC", "FLORAL"], weave="JACQUARD", gsm=(180, 300), widths=[54, 58], price=(220, 650),
    usage=["CURTAIN"], occasion=["HOME"], texture="Heavy drape, light filtering to blackout", care="home", colours=NEUTRALS + ["Bottle Green", "Navy", "Mustard", "Wine"], wholesale=0.8)
tpl(cat="home-upholstery", sellers=["panipat"], count=5, names=[("Velvet", "Upholstery"), ("Chenille", "Upholstery"), ("Heavy Jacquard", "Upholstery")],
    material="POLYESTER", fibres=[("Polyester", 100)], patterns=["SOLID", "GEOMETRIC", "PAISLEY"], weave="JACQUARD", gsm=(300, 500), widths=[54], price=(450, 1200),
    usage=["SOFA", "CUSHION", "CHAIR"], occasion=["HOME"], texture="Dense, durable, soft pile", care="home", colours=DEEPS + ["Mustard", "Charcoal", "Beige", "Peacock Blue"], wholesale=0.8)
tpl(cat="home-bed-linen", sellers=["noyyal", "panipat"], count=5, names=[("Percale", "Bed Sheeting"), ("Sateen", "Bed Sheeting"), ("Printed", "Double Bed Sheeting")],
    material="COTTON", fibres=[("Cotton", 100)], patterns=["SOLID", "STRIPES", "FLORAL"], weave="SATIN", gsm=(120, 160), widths=[90, 108], price=(260, 520),
    usage=["BEDSHEET", "DUVET_COVER", "PILLOW_COVER"], occasion=["HOME"], texture="Smooth, cool and durable", care="cotton", colours=NEUTRALS + PASTELS, wholesale=0.9)

DESC_OPENERS = {
    "CASUAL": "an easy everyday fabric",
    "FESTIVE": "a fabric made for celebrations",
    "BRIDAL": "an heirloom-quality fabric for weddings",
    "FORMAL": "a polished fabric for workwear",
    "PARTY": "a fabric with evening appeal",
    "HOME": "a hard-wearing furnishing fabric",
}
USAGE_LABEL = {
    "KURTA": "kurtas", "DRESS": "dresses", "LINING": "linings", "SHIRT": "shirts", "UNIFORM": "uniforms", "DUPATTA": "dupattas",
    "KIDSWEAR": "kidswear", "JACKET": "jackets", "LEHENGA": "lehengas", "BLOUSE": "blouses", "SAREE_BLOUSE": "saree blouses",
    "TROUSER": "trousers", "SAREE": "sarees", "TOP": "tops", "PALAZZO": "palazzos", "SALWAR_SUIT": "salwar suits",
    "BLAZER": "blazers", "SUIT": "suits", "CUSHION": "cushion covers", "SCARF": "scarves", "CURTAIN": "curtains",
    "SOFA": "sofas", "CHAIR": "chairs", "BEDSHEET": "bedsheets", "DUVET_COVER": "duvet covers", "PILLOW_COVER": "pillow covers",
}
PATTERN_WORD = {"SOLID": "solid", "SLUB": "slub-textured", "TWILL": "twill-woven", "STRIPES": "striped", "CHECKS": "checked", "POLKA": "polka dot",
                "FLORAL": "floral", "PAISLEY": "paisley", "GEOMETRIC": "geometric", "IKAT": "ikat", "ETHNIC": "ethnic buti", "ABSTRACT": "abstract",
                "EMBROIDERED": "embroidered", "ZARI": "zari-woven"}
DB_PATTERN = {"SLUB": "SOLID", "TWILL": "SOLID", "ZARI": "ETHNIC"}  # map drawing style -> catalogue pattern value

# Fibres and pattern must agree with the product name ("Cotton Linen Blend" is never 100% linen).
NAME_FIBRES = [
    ("Cotton Linen", [("Linen", 55), ("Cotton", 45)]), ("Linen Blend", [("Cotton", 60), ("Linen", 40)]),
    ("Wool Blend", [("Wool", 40), ("Polyester", 60)]), ("Tropical Wool", [("Wool", 30), ("Polyester", 70)]), ("Pure Chanderi", [("Silk", 100)]),
    ("Viscose Georgette", [("Viscose", 100)]), ("Pure Georgette", [("Silk", 100)]),
    ("Georgette", [("Polyester", 100)]), ("Chanderi", [("Silk", 60), ("Cotton", 40)]),
    ("Crepe", [("Polyester", 100)]),
]
NAME_PATTERN = [("Chikan", ["EMBROIDERED"]), ("Block Print", ["ETHNIC", "PAISLEY", "FLORAL"]), ("Hand Block", ["ETHNIC", "PAISLEY"]),
                ("Chanderi", ["ZARI", "SOLID"]), ("Mulmul", ["FLORAL", "ETHNIC"]), ("Printed", ["FLORAL", "ABSTRACT", "PAISLEY"]),
                ("Dabu", ["ETHNIC"]), ("Bagru", ["ETHNIC", "PAISLEY"]), ("Herringbone", ["TWILL"]), ("Oxford", ["SOLID"]),
                ("Twill", ["TWILL", "STRIPES"]), ("Abstract", ["ABSTRACT"]), ("Tropical Wool", ["SOLID", "TWILL"]), ("Tropical", ["FLORAL", "ABSTRACT"]), ("Eyelet", ["EMBROIDERED"])]
MATERIAL_OF = {"Cotton": "COTTON", "Linen": "LINEN", "Silk": "SILK", "Tussar Silk": "SILK", "Mulberry Silk": "SILK",
               "Polyester": "POLYESTER", "Viscose": "VISCOSE", "Viscose Rayon": "VISCOSE", "Wool": "WOOL"}

def fibres_for(name: str, t) -> list:
    for kw, f in NAME_FIBRES:
        if kw in name and not (t["cat"] == "saree-materials" and "Kanjivaram" in name):
            return f
    return t["fibres"]

def pattern_for(base_name: str, t) -> str:
    for kw, opts in NAME_PATTERN:
        if kw in base_name:
            allowed = [o for o in opts if o in t["patterns"]] or opts
            return rng.choice(allowed)
    return rng.choice(t["patterns"])

RENDER_JOBS: list[dict] = []


def _seed_of(file: str) -> int:
    return int(hashlib.md5(file.encode()).hexdigest()[:6], 16)


def fabric_job(t: dict, draw_pattern: str, chex: str, file: str, name: str) -> dict:
    """How a fabric product is photographed: motif, texture, sheen, border, scene."""
    kind = {"SOLID": "solid", "SLUB": "solid", "TWILL": "solid", "STRIPES": "stripes", "CHECKS": "checks", "POLKA": "polka",
            "FLORAL": "floral", "PAISLEY": "paisley", "GEOMETRIC": "geometric", "ETHNIC": "block", "ABSTRACT": "abstract",
            "EMBROIDERED": "chikankari", "ZARI": "zari_buti", "IKAT": "ikat"}[draw_pattern]
    if draw_pattern == "ETHNIC" and "Mulmul" in name:
        kind = "ditsy"
    if "Brocade" in name or "Katan" in name:
        kind = "brocade"
    if "Kanjivaram" in name or "Temple" in name or "Korvai" in name:
        kind = "temple"
    if "Schiffli" in name or "Eyelet" in name:
        kind = "chikankari" if draw_pattern == "EMBROIDERED" else kind
    cat = t["cat"]
    silk = t["material"] == "SILK" or "Silk" in name
    kw = {
        "texture": "slub" if (draw_pattern == "SLUB" or cat in ("cotton-khadi", "silk-tussar", "linen")) else "weave",
        "sheen": 0.32 if silk and draw_pattern != "SLUB" else (0.22 if "Sateen" in name or "Satin" in name or "Velvet" in name else
                                                               (0.08 if cat in ("blends-georgette", "blends-chiffon", "blends-crepe") else 0.0)),
        "scale": 1.45 if cat.startswith("home-") else (0.65 if cat in ("shirting", "suiting") else 1.0),
        "border": "zari" if cat == "silk-banarasi" and kind == "brocade" else None,
    }
    if cat == "saree-materials":  # sold as a saree piece: show it draped
        return {"file": file, "scene": "saree", "colour": chex, "kind": kind, "seed": _seed_of(file),
                "kw": {"border": "temple" if kind == "temple" else ("zari" if silk else "printed"), "sheen": kw["sheen"], "texture": kw["texture"]}}
    return {"file": file, "scene": "fabric", "colour": chex, "kind": kind, "seed": _seed_of(file), "kw": kw}


def render_all(jobs: list[dict]) -> None:
    """Renders every job to images/ with headless Chromium."""
    from render import garments as gm, scenes
    from render.render import Renderer
    scene_fn = {"fabric": scenes.fabric, "fabric_detail": scenes.fabric_closeup, "saree": gm.saree, "lehenga": gm.lehenga,
                "anarkali": gm.anarkali, "kurta_set": gm.kurta_set, "western_dress": gm.western_dress, "crop_top": gm.crop_top,
                "tshirt": gm.tshirt, "blouse": gm.blouse, "dupatta": gm.dupatta, "nighty": gm.nighty, "night_suit": gm.night_suit}
    for f in IMG_DIR.glob("*.jpg"):
        f.unlink()
    r = Renderer()
    try:
        for n, j in enumerate(jobs, 1):
            kw = dict(j["kw"])
            kind = kw.pop("kind_override", None) or j["kind"]
            r.render(scene_fn[j["scene"]](j["colour"], kind, j["seed"], **kw), IMG_DIR / j["file"])
            if n % 50 == 0:
                print(f"  rendered {n}/{len(jobs)}", flush=True)
    finally:
        r.close()


def slugify(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")

def round_price(p: float) -> float:
    return float(int(round(p / 5.0)) * 5) if p < 2000 else float(int(round(p / 50.0)) * 50)

def build():
    IMG_DIR.mkdir(exist_ok=True)
    products, used_slugs = [], set()
    sku_seq = 1000
    for t in T:
        unit = t.get("unit", "METRE")
        for i in range(t["count"]):
            seller = t["sellers"][i % len(t["sellers"])]
            adj, noun = t["names"][i % len(t["names"])]
            base_name = f"{adj} {noun}"
            draw_pattern = pattern_for(base_name, t)
            fibres = fibres_for(base_name, t)
            main = max(fibres, key=lambda f: f[1])[0]
            material = MATERIAL_OF.get(main, t["material"])
            pat_word = PATTERN_WORD[draw_pattern]
            plain_name = draw_pattern in ("SOLID", "SLUB", "TWILL", "ZARI", "EMBROIDERED") or any(k in base_name for k, _ in NAME_PATTERN) or pat_word.split()[0].lower() in base_name.lower()
            name = base_name if plain_name else f"{pat_word.title()} {base_name}"
            colour_count = 1 if unit != "METRE" and rng.random() < 0.5 else rng.choice([1, 2, 3, 3, 4])
            colours = pick_colours([c for c in t["colours"] if c in CBY], colour_count)
            if slugify(name) in used_slugs:
                name = f"{name} – {colours[0][0]}"
            base_slug = slugify(name)
            slug = base_slug
            n = 2
            while slug in used_slugs:
                slug = f"{base_slug}-{n}"
                n += 1
            used_slugs.add(slug)
            key = slug
            gsm = rng.randint(*t["gsm"])
            width = rng.choice(t["widths"])
            price = round_price(rng.uniform(*t["price"]))
            is_wholesale = rng.random() < t["wholesale"]
            wholesale_only = is_wholesale and unit == "METRE" and rng.random() < 0.15
            occasion = rng.sample(t["occasion"], k=min(len(t["occasion"]), rng.choice([1, 2])))
            usage = rng.sample(t["usage"], k=min(len(t["usage"]), rng.choice([2, 3])))
            fibre_text = " / ".join(f"{p}% {f.lower()}" for f, p in fibres)
            uses = ", ".join(USAGE_LABEL.get(u, u.lower()) for u in usage)
            desc = (
                f"{name} is {DESC_OPENERS.get(occasion[0], 'a versatile fabric')}: {fibre_text}, {gsm} GSM, "
                f"{width}\" wide{'' if unit == 'METRE' else ''}. {t['texture']}. Well suited to {uses}."
            )
            if t.get("handloom"):
                desc += " Handwoven, so small irregularities in the weave are a mark of the loom, not a defect."
            if t.get("pack"):
                desc += f" Set contents: {t['pack']}."
            if wholesale_only:
                desc += " Sold wholesale only."
            variants = []
            for vi, (cname, chex, cfam) in enumerate(colours):
                sku_seq += 1
                vprice = round_price(price * rng.uniform(0.95, 1.08)) if vi else price
                moq = (rng.choice([20, 25, 50]) if wholesale_only else 1.0) if unit == "METRE" else 1.0
                step = 0.5 if unit == "METRE" else 1.0
                tiers = []
                if is_wholesale:
                    if unit == "METRE":
                        tiers = [(25, 0.92), (50, 0.86), (100, 0.79)] if not wholesale_only else [(50, 0.95), (100, 0.88), (250, 0.8)]
                    else:
                        tiers = [(5, 0.93), (10, 0.87), (25, 0.8)]
                stock = (rng.choice([0, 6, 18, 40, 85, 160, 320, 600]) if unit == "METRE" else rng.choice([0, 2, 4, 8, 15, 30]))
                if wholesale_only:
                    stock = max(stock, 400)
                file = f"{slug}-{slugify(cname)}.jpg"
                draw_swatch(draw_pattern, chex, None, gold=t.get("gold", False))
                RENDER_JOBS.append(fabric_job(t, draw_pattern, chex, file, base_name))
                variants.append({
                    "sku": f"TK-{seller[:3].upper()}-{sku_seq}",
                    "colourName": cname, "colourHex": chex, "colourFamily": cfam,
                    "designName": None if draw_pattern in ("SOLID", "SLUB", "TWILL") else f"{pat_word.title()} {rng.choice(['I', 'II', 'III'])}",
                    "widthInches": width, "packLabel": t.get("pack"),
                    "basePrice": vprice, "mrp": round_price(vprice * rng.choice([1.0, 1.0, 1.15, 1.25])),
                    "moq": moq, "qtyStep": step, "stock": stock,
                    "lowStockThreshold": 10 if unit == "METRE" else 2,
                    "tiers": [{"minQuantity": q, "unitPrice": round_price(vprice * f)} for q, f in tiers],
                    "image": file,
                })
            products.append({
                "key": key, "seller": seller, "category": t["cat"], "name": name, "slug": slug, "description": desc,
                "material": material, "fibres": [{"fibre": f, "percentage": p} for f, p in fibres],
                "pattern": DB_PATTERN.get(draw_pattern, draw_pattern), "weaveType": t["weave"], "texture": t["texture"], "gsm": gsm,
                "usageTags": usage, "occasionTags": occasion, "priceUnit": unit,
                "retail": not wholesale_only, "wholesale": is_wholesale, "handloom": bool(t.get("handloom")),
                "care": CARE[t["care"]], "shipping": SHIP_METRE if unit == "METRE" else SHIP_PIECE,
                "publishedDaysAgo": rng.choice([rng.randint(0, 14), rng.randint(15, 60), rng.randint(15, 160)]),
                "variants": variants,
            })

    from garment_catalogue import GARMENT_CATEGORIES, GARMENT_SELLERS, build_garments
    garments, garment_jobs = build_garments(sku_seq, used_slugs)
    fabric_count = len(products)
    by = lambda pred: [p["key"] for p in products[:fabric_count] if pred(p)]
    collections = [
        {"slug": "wedding-season", "name": "Wedding Season Edit", "kind": "FESTIVAL",
         "description": "Brocades, Kanjivarams and hand embroidery for the wedding calendar.",
         "startsOffsetDays": -20, "endsOffsetDays": 40,
         "products": by(lambda p: "BRIDAL" in p["occasionTags"] or p["category"] == "embroidered-chikankari")[:18]},
        {"slug": "winter-layers", "name": "Winter Layers", "kind": "SEASONAL",
         "description": "Heavier weaves for the cooler months: khadi, tussar and suiting.",
         "startsOffsetDays": -20, "endsOffsetDays": 100,
         "products": by(lambda p: p["gsm"] >= 130 and p["category"] not in ("home-bed-linen", "home-curtain", "home-upholstery"))[:18]},
        {"slug": "handloom-heroes", "name": "Handloom Heroes", "kind": "CURATED",
         "description": "Woven by hand in Varanasi, Kanchipuram and Bhagalpur.",
         "startsOffsetDays": None, "endsOffsetDays": None,
         "products": by(lambda p: p["handloom"])[:18]},
        {"slug": "summer-breathables", "name": "Summer Breathables", "kind": "SEASONAL",
         "description": "Mulmul, cambric and linen for hot days. (Out of season now: hidden until March.)",
         "startsOffsetDays": 100, "endsOffsetDays": 220,
         "products": by(lambda p: p["category"] in ("cotton-mulmul", "cotton-cambric", "linen"))[:18]},
    ]
    gby = lambda pred: [p["key"] for p in garments if pred(p)]
    collections += [
        {"slug": "festive-ethnic-edit", "name": "Festive Ethnic Edit", "kind": "FESTIVAL",
         "description": "Silk sarees, lehenga cholis and Mastani Anarkalis for the wedding and festival season.",
         "startsOffsetDays": -20, "endsOffsetDays": 60,
         "products": gby(lambda p: p["category"] in ("sarees", "lehenga-cholis", "anarkali-suits") and ("FESTIVE" in p["occasionTags"] or "BRIDAL" in p["occasionTags"]))[:18]},
        {"slug": "everyday-comfort", "name": "Everyday Comfort", "kind": "CURATED",
         "description": "Cotton kurtis, tees and nightwear you'll live in.",
         "startsOffsetDays": None, "endsOffsetDays": None,
         "products": gby(lambda p: p["category"] in ("kurtis", "tshirts", "nighties", "night-suits"))[:18]},
    ]
    products = products + garments
    apply_label_fixes(products)

    data = {
        "_note": "Generated by generate_catalogue.py. Fictional sellers; illustrated (not photographed) product images; no reviews.",
        "categories": [{"slug": s, "name": n, "parent": p, "description": d, "sortOrder": i, "taxRate": 5.0} for i, (s, n, p, d) in enumerate(CATEGORIES + GARMENT_CATEGORIES)],
        "sellers": [{"key": k, "businessName": n, "sellerType": t, "displayLocation": loc, "description": d,
                     "ownerName": OWNERS[k], "email": f"{k}@sample.threadkart.local"} for k, n, t, loc, d in SELLERS + GARMENT_SELLERS],
        "products": products,
        "collections": collections,
    }
    (ROOT / "catalogue.json").write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    n_var = sum(len(p["variants"]) for p in products)
    jobs = RENDER_JOBS + garment_jobs
    print(f"{len(products)} products ({fabric_count} fabrics, {len(garments)} garments), {n_var} variants, "
          f"{len(jobs)} images, {len(collections)} collections")
    if "--no-render" not in sys.argv:
        render_all(jobs)

# Reviewed corrections (label audit, 30 Nov 2026): the generator gives names a print word they already contain, and
# takes the pattern from the drawing style rather than the name. Applied by slug at the end, so nothing else
# changes: slugs and image files stay the same (they are built from the original names).
LABEL_FIXES = {
    "striped-crew-neck-tee": {"pattern": "STRIPES"},
    "floral-maxi-nighty": {"pattern": "FLORAL"},
    "chikankari-salwar-suit": {"pattern": "EMBROIDERED"},
    "chikankari-kurta-set-for-men": {"pattern": "EMBROIDERED"},
    "embroidered-bridal-choli": {"pattern": "EMBROIDERED"},
    "bandhani-bandhani-georgette-dupatta": {"name": "Bandhani Georgette Dupatta"},
    "ditsy-floral-floral-a-line-midi-dress": {"name": "Ditsy Floral A-Line Midi Dress"},
}


def apply_label_fixes(products: list[dict]) -> None:
    found = set()
    for p in products:
        fix = LABEL_FIXES.get(p["slug"])
        if not fix:
            continue
        found.add(p["slug"])
        if "name" in fix:
            p["description"] = p["description"].replace(p["name"], fix["name"])
            for x in p.get("extraImages", []):  # close-up alt text uses the name in lower case
                x["alt"] = x["alt"].replace(p["name"].lower(), fix["name"].lower())
            p["name"] = fix["name"]
        if "pattern" in fix:
            p["pattern"] = fix["pattern"]
    missing = set(LABEL_FIXES) - found
    if missing:
        raise SystemExit(f"label fixes refer to unknown products: {sorted(missing)}")


if __name__ == "__main__":
    build()
