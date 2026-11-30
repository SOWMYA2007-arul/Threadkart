"""SVG building blocks for ThreadKart's sample images: colours, print motifs, zari, textures.

Everything here is original artwork drawn from geometry (no photos, no third-party images).
Each motif is an SVG <pattern> tile so it can fill any garment shape and bend with the drape.
"""
from __future__ import annotations

import colorsys
import math
import random


# ----------------------------------------------------------------------------- colour helpers
def rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def hexc(c: tuple[float, float, float]) -> str:
    return "#%02x%02x%02x" % tuple(max(0, min(255, round(v))) for v in c)


def lum(h: str) -> float:
    r, g, b = rgb(h)
    return 0.299 * r + 0.587 * g + 0.114 * b


def shade(h: str, f: float) -> str:
    """f < 1 darkens, f > 1 lightens towards white."""
    r, g, b = rgb(h)
    if f <= 1:
        return hexc((r * f, g * f, b * f))
    t = f - 1
    return hexc((r + (255 - r) * t, g + (255 - g) * t, b + (255 - b) * t))


def mix(a: str, b: str, t: float) -> str:
    ra, rb = rgb(a), rgb(b)
    return hexc(tuple(ra[i] * (1 - t) + rb[i] * t for i in range(3)))


def rotate_hue(h: str, deg: float, sat: float = 1.0, val: float = 1.0) -> str:
    r, g, b = (v / 255 for v in rgb(h))
    hh, s, v = colorsys.rgb_to_hsv(r, g, b)
    hh = (hh + deg / 360) % 1
    r2, g2, b2 = colorsys.hsv_to_rgb(hh, min(1, s * sat), min(1, v * val))
    return hexc((r2 * 255, g2 * 255, b2 * 255))


def palette(base: str, seed: int) -> dict[str, str]:
    """A print palette that suits the base colour: a contrast, a secondary and a highlight."""
    rnd = random.Random(seed)
    light = lum(base) > 150
    if light:
        contrast = rnd.choice([shade(rotate_hue(base, 180, 1.6), 0.45), "#6E1F2A", "#1F2A5A", "#1F5135", "#5B1A3A", "#B7472A"])
        second = rnd.choice([rotate_hue(base, 40, 1.5, 0.75), "#D4A017", "#0F6E83", "#C8102E", "#5DAE3B"])
    else:
        contrast = rnd.choice(["#F4EFE3", "#F3D98B", "#EDBFC4", "#A8D5BA", "#F4B79A"])
        second = rnd.choice([rotate_hue(base, 50, 1.2, 1.5), "#E0A526", "#E8705F", "#8CC4E8", "#D1246E"])
    return {"base": base, "contrast": contrast, "second": second, "leaf": mix(second, "#3F6E2A", 0.6)}


GOLD_STOPS = [("0", "#7A5A1E"), ("0.22", "#C9A04A"), ("0.45", "#F6E3A1"), ("0.6", "#B8913B"), ("0.82", "#E9C870"), ("1", "#8A6A22")]
SILVER_STOPS = [("0", "#7d7f84"), ("0.3", "#c9ccd1"), ("0.5", "#f7f8fa"), ("0.7", "#a9acb2"), ("1", "#8c8f95")]


def metal_gradient(gid: str, stops=GOLD_STOPS, angle: float = 35) -> str:
    a = math.radians(angle)
    x2, y2 = 0.5 + 0.5 * math.cos(a), 0.5 + 0.5 * math.sin(a)
    s = "".join(f'<stop offset="{o}" stop-color="{c}"/>' for o, c in stops)
    return (f'<linearGradient id="{gid}" x1="{1 - x2:.2f}" y1="{1 - y2:.2f}" x2="{x2:.2f}" y2="{y2:.2f}" '
            f'gradientUnits="objectBoundingBox">{s}</linearGradient>')


# ----------------------------------------------------------------------------- shapes
def petal_flower(cx: float, cy: float, r: float, fill: str, centre: str, n: int = 5, rot: float = 0) -> str:
    parts = []
    for i in range(n):
        a = rot + i * 360 / n
        parts.append(f'<ellipse cx="{cx}" cy="{cy - r * 0.55:.1f}" rx="{r * 0.36:.1f}" ry="{r * 0.58:.1f}" fill="{fill}" '
                     f'transform="rotate({a:.1f} {cx} {cy})"/>')
    parts.append(f'<circle cx="{cx}" cy="{cy}" r="{r * 0.24:.1f}" fill="{centre}"/>')
    return "".join(parts)


def leaf(cx: float, cy: float, s: float, fill: str, rot: float) -> str:
    return (f'<path d="M0,0 C{s * 0.5},{-s * 0.35} {s * 0.9},{-s * 0.15} {s},0 C{s * 0.9},{s * 0.15} {s * 0.5},{s * 0.35} 0,0Z" '
            f'fill="{fill}" transform="translate({cx} {cy}) rotate({rot:.1f})"/>')


def buta(cx: float, cy: float, s: float, fill: str, inner: str, rot: float = 0) -> str:
    """Paisley / mango motif."""
    d = (f"M0,{s * 0.55} C{-s * 0.55},{s * 0.5} {-s * 0.6},{-s * 0.25} {-s * 0.1},{-s * 0.45} "
         f"C{s * 0.25},{-s * 0.6} {s * 0.15},{-s * 0.95} {s * 0.42},{-s * 0.98} "
         f"C{s * 0.32},{-s * 0.7} {s * 0.62},{-s * 0.45} {s * 0.5},{-s * 0.05} C{s * 0.42},{s * 0.3} {s * 0.25},{s * 0.55} 0,{s * 0.55}Z")
    return (f'<g transform="translate({cx} {cy}) rotate({rot:.1f})"><path d="{d}" fill="{fill}"/>'
            f'<circle cx="{-s * 0.08:.1f}" cy="{s * 0.05:.1f}" r="{s * 0.2:.1f}" fill="{inner}"/>'
            f'<circle cx="{-s * 0.08:.1f}" cy="{s * 0.05:.1f}" r="{s * 0.09:.1f}" fill="{fill}"/>'
            f'<circle cx="{s * 0.2:.1f}" cy="{-s * 0.42:.1f}" r="{s * 0.06:.1f}" fill="{inner}"/></g>')


def medallion(cx: float, cy: float, r: float, a: str, b: str, c: str) -> str:
    out = [f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{a}"/>']
    for i in range(8):
        ang = i * 45
        out.append(f'<ellipse cx="{cx}" cy="{cy - r * 0.62:.1f}" rx="{r * 0.17:.1f}" ry="{r * 0.3:.1f}" fill="{b}" '
                   f'transform="rotate({ang} {cx} {cy})"/>')
    out.append(f'<circle cx="{cx}" cy="{cy}" r="{r * 0.32:.1f}" fill="{c}"/>')
    out.append(f'<circle cx="{cx}" cy="{cy}" r="{r * 0.13:.1f}" fill="{b}"/>')
    return "".join(out)


# ----------------------------------------------------------------------------- pattern tiles
def pattern_def(pid: str, kind: str, pal: dict[str, str], seed: int, scale: float = 1.0, gold_id: str = "gold") -> str:
    """Returns an SVG <pattern id=pid> for the given print kind. 'solid' returns a plain fill."""
    rnd = random.Random(seed)
    base, con, sec, lf = pal["base"], pal["contrast"], pal["second"], pal["leaf"]

    def tile(w: float, h: float, body: str, rot: float = 0) -> str:
        tr = f' patternTransform="scale({scale}) rotate({rot})"' if (scale != 1 or rot) else ""
        return (f'<pattern id="{pid}" width="{w}" height="{h}" patternUnits="userSpaceOnUse"{tr}>'
                f'<rect width="{w}" height="{h}" fill="{base}"/>{body}</pattern>')

    if kind == "solid":
        return tile(10, 10, "")
    if kind == "floral":
        b = petal_flower(30, 30, 20, con, sec, rot=rnd.uniform(0, 70)) + leaf(42, 44, 18, lf, 35) + leaf(16, 46, 15, lf, 140)
        b += petal_flower(78, 76, 13, sec, con, rot=20) + leaf(86, 88, 12, lf, 60) + f'<circle cx="70" cy="20" r="3" fill="{con}"/>'
        b += f'<circle cx="10" cy="80" r="2.5" fill="{sec}"/>'
        return tile(100, 100, b, rnd.choice([0, 15, -10]))
    if kind == "ditsy":
        b = "".join(petal_flower(x, y, 7, c, base, rot=x) for x, y, c in [(10, 10, con), (35, 28, sec), (15, 42, sec), (42, 6, con)])
        return tile(50, 50, b)
    if kind == "paisley":
        b = buta(30, 38, 26, con, sec, -20) + buta(80, 88, 22, sec, con, 160) + f'<circle cx="75" cy="30" r="4" fill="{sec}"/>'
        b += f'<circle cx="25" cy="85" r="3" fill="{con}"/>'
        return tile(100, 100, b)
    if kind == "block":
        b = medallion(25, 25, 17, con, sec, base) + medallion(75, 75, 17, con, sec, base)
        b += f'<path d="M75 15 l6 10 -6 10 -6 -10z" fill="{sec}"/><path d="M25 65 l6 10 -6 10 -6 -10z" fill="{sec}"/>'
        b += f'<rect y="48" width="100" height="2.2" fill="{con}" opacity="0.55"/>'
        return tile(100, 100, b)
    if kind == "stripes":
        w1, w2 = rnd.choice([(14, 4), (8, 8), (22, 3)])
        b = f'<rect width="{w2}" height="40" x="0" fill="{con}"/><rect width="2" height="40" x="{w2 + 4}" fill="{sec}"/>'
        return tile(w1 + w2 + 8, 40, b)
    if kind == "checks":
        b = (f'<rect width="40" height="14" fill="{con}" opacity="0.55"/><rect width="14" height="40" fill="{con}" opacity="0.55"/>'
             f'<rect y="24" width="40" height="2" fill="{sec}" opacity="0.8"/><rect x="24" width="2" height="40" fill="{sec}" opacity="0.8"/>')
        return tile(40, 40, b)
    if kind == "polka":
        r = rnd.choice([4, 6, 8])
        b = f'<circle cx="12" cy="12" r="{r}" fill="{con}"/><circle cx="36" cy="36" r="{r}" fill="{con}"/>'
        return tile(48, 48, b)
    if kind == "geometric":
        b = (f'<path d="M30 0 L60 30 L30 60 L0 30Z" fill="none" stroke="{con}" stroke-width="4"/>'
             f'<path d="M30 14 L46 30 L30 46 L14 30Z" fill="{sec}"/><circle cx="0" cy="0" r="5" fill="{con}"/>'
             f'<circle cx="60" cy="60" r="5" fill="{con}"/><circle cx="60" cy="0" r="5" fill="{con}"/><circle cx="0" cy="60" r="5" fill="{con}"/>')
        return tile(60, 60, b)
    if kind == "abstract":
        shapes = []
        for _ in range(9):
            x, y = rnd.uniform(0, 160), rnd.uniform(0, 160)
            c = rnd.choice([con, sec, shade(base, 0.75), shade(base, 1.35)])
            shapes.append(f'<path d="M{x:.0f},{y:.0f} q{rnd.uniform(20, 60):.0f},{rnd.uniform(-40, 40):.0f} {rnd.uniform(40, 90):.0f},{rnd.uniform(-10, 30):.0f}" '
                          f'stroke="{c}" stroke-width="{rnd.uniform(6, 16):.0f}" stroke-linecap="round" fill="none" opacity="0.85"/>')
        return tile(160, 160, "".join(shapes), rnd.uniform(-20, 20))
    if kind == "bandhani":
        b = ""
        for cx, cy in [(15, 15), (45, 45)]:
            for i in range(8):
                a = i * math.pi / 4
                b += f'<circle cx="{cx + 7 * math.cos(a):.1f}" cy="{cy + 7 * math.sin(a):.1f}" r="1.8" fill="{con}"/>'
            b += f'<circle cx="{cx}" cy="{cy}" r="2.2" fill="{sec}"/>'
        return tile(60, 60, b)
    if kind == "leheriya":
        b = (f'<path d="M-10 10 Q5 0 20 10 T50 10 T80 10" stroke="{con}" stroke-width="6" fill="none"/>'
             f'<path d="M-10 26 Q5 16 20 26 T50 26 T80 26" stroke="{sec}" stroke-width="4" fill="none"/>')
        return tile(60, 32, b, 35)
    if kind == "ikat":
        b = (f'<path d="M30 2 L58 30 L30 58 L2 30Z" fill="{con}" filter="url(#soft2)"/>'
             f'<path d="M30 16 L44 30 L30 44 L16 30Z" fill="{sec}" filter="url(#soft2)"/>')
        return tile(60, 60, b)
    if kind == "zari_buti":  # small gold motifs scattered on silk
        b = (f'<g fill="url(#{gold_id})">{buta(20, 22, 13, f"url(#{gold_id})", base, -15)}'
             f'{petal_flower(60, 62, 8, f"url(#{gold_id})", base, 6)}</g>')
        return tile(80, 80, b)
    if kind == "brocade":  # dense gold jacquard
        b = (f'<g opacity="0.95">{medallion(30, 30, 20, f"url(#{gold_id})", shade(base, 0.8), f"url(#{gold_id})")}'
             f'{buta(75, 72, 18, f"url(#{gold_id})", base, 30)}'
             f'<path d="M0 60 Q15 50 30 60 T60 60 T90 60" stroke="url(#{gold_id})" stroke-width="2.5" fill="none"/></g>')
        return tile(90, 90, b)
    if kind == "chikankari":  # white tone-on-tone embroidery: thread + its slight shadow
        thread = "#FFFFFF" if lum(base) < 238 else "#FBF8F0"
        shadow = shade(base, 0.8)
        def motif(col: str, dx: float, w: float) -> str:
            return (f'<g transform="translate({dx} {dx})"><g fill="none" stroke="{col}" stroke-width="{w}" stroke-linecap="round">'
                    f'<path d="M8 74 C24 40 46 56 56 24"/><path d="M56 24 c6 -9 15 -7 17 2"/><path d="M30 48 c-8 -2 -12 -10 -10 -16"/></g>'
                    + "".join(f'<ellipse cx="{x}" cy="{y}" rx="3.6" ry="7" fill="{col}" transform="rotate({r} {x} {y})"/>'
                              for x, y, r in [(22, 54, -30), (34, 47, 40), (46, 40, -20), (61, 23, 50), (16, 68, 20)])
                    + petal_flower(72, 76, 9, col, col if col == shadow else shade(base, 0.95), rot=10)
                    + "".join(f'<circle cx="{x}" cy="{y}" r="1.6" fill="{col}"/>' for x, y in [(80, 20), (86, 30), (12, 20), (40, 82)])
                    + "</g>")
        b = motif(shadow, 1.2, 2.6) + motif(thread, 0, 2.2)
        return tile(92, 92, b)
    if kind == "kalamkari":
        b = (petal_flower(40, 40, 24, con, sec, n=8) + leaf(62, 60, 26, lf, 40) + leaf(18, 62, 22, lf, 150)
             + f'<circle cx="40" cy="40" r="28" fill="none" stroke="{con}" stroke-width="1.5" stroke-dasharray="3 4"/>')
        return tile(90, 90, b, 0)
    if kind == "temple":  # Kanjivaram-style checks with small gold dots
        b = (f'<rect width="70" height="3" fill="url(#{gold_id})"/><rect width="3" height="70" fill="url(#{gold_id})"/>'
             f'<circle cx="35" cy="35" r="4" fill="url(#{gold_id})"/>')
        return tile(70, 70, b)
    raise ValueError(kind)


def border_band(bid: str, base: str, accent: str, kind: str, gold_id: str = "gold", height: float = 46) -> str:
    """A horizontal border pattern (saree/lehenga hem, dupatta edge): zari, temple or printed."""
    h = height
    if kind == "temple":
        body = (f'<rect width="60" height="{h}" fill="{accent}"/>'
                f'<rect y="{h * 0.12}" width="60" height="{h * 0.1}" fill="url(#{gold_id})"/>'
                f'<path d="M0 {h * 0.85} L15 {h * 0.35} L30 {h * 0.85} L45 {h * 0.35} L60 {h * 0.85}Z" fill="url(#{gold_id})"/>'
                f'<rect y="{h * 0.88}" width="60" height="{h * 0.08}" fill="url(#{gold_id})"/>')
    elif kind == "zari":
        body = (f'<rect width="60" height="{h}" fill="url(#{gold_id})"/>'
                f'{buta(30, h * 0.52, h * 0.5, accent, shade(accent, 1.5), 90)}'
                f'<rect y="{h * 0.04}" width="60" height="{h * 0.06}" fill="{accent}"/><rect y="{h * 0.9}" width="60" height="{h * 0.06}" fill="{accent}"/>')
    elif kind == "gota":
        body = (f'<rect width="60" height="{h}" fill="{accent}"/>'
                f'<path d="M0 {h / 2} Q15 {h * 0.15} 30 {h / 2} T60 {h / 2}" stroke="url(#{gold_id})" stroke-width="{h * 0.14}" fill="none"/>'
                f'<circle cx="15" cy="{h * 0.78}" r="{h * 0.07}" fill="url(#{gold_id})"/><circle cx="45" cy="{h * 0.22}" r="{h * 0.07}" fill="url(#{gold_id})"/>')
    else:  # printed
        body = (f'<rect width="60" height="{h}" fill="{accent}"/>'
                f'{petal_flower(30, h / 2, h * 0.32, base, shade(accent, 1.6))}'
                f'<rect y="1" width="60" height="2" fill="{base}"/><rect y="{h - 3}" width="60" height="2" fill="{base}"/>')
    return f'<pattern id="{bid}" width="60" height="{h}" patternUnits="userSpaceOnUse">{body}</pattern>'


# ----------------------------------------------------------------------------- filters
def common_defs(seed: int) -> str:
    """Filters shared by every image: weave texture, soft blur, drop shadow, drape folds."""
    s = seed % 997
    return f"""
<filter id="soft2" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.6"/></filter>
<filter id="blur8" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="8"/></filter>
<filter id="blur18" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="18"/></filter>
<filter id="weave" x="0" y="0" width="100%" height="100%">
  <feTurbulence type="fractalNoise" baseFrequency="0.85 0.06" numOctaves="2" seed="{s}" result="h"/>
  <feTurbulence type="fractalNoise" baseFrequency="0.06 0.85" numOctaves="2" seed="{s + 1}" result="v"/>
  <feBlend in="h" in2="v" mode="multiply" result="hv"/>
  <feColorMatrix in="hv" type="matrix" values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  -1.3 0 0 0 1.05" result="t"/>
  <feComposite in="t" in2="SourceGraphic" operator="in"/>
</filter>
<filter id="knit" x="0" y="0" width="100%" height="100%">
  <feTurbulence type="fractalNoise" baseFrequency="0.45 1.1" numOctaves="2" seed="{s + 4}"/>
  <feColorMatrix type="matrix" values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  -1.1 0 0 0 0.95"/>
  <feComposite in2="SourceGraphic" operator="in"/>
</filter>
<filter id="slub" x="0" y="0" width="100%" height="100%">
  <feTurbulence type="fractalNoise" baseFrequency="0.004 0.35" numOctaves="2" seed="{s + 2}"/>
  <feColorMatrix type="matrix" values="0 0 0 0 0.45  0 0 0 0 0.42  0 0 0 0 0.38  0 0 -2.2 0 1.2"/>
  <feComposite in2="SourceGraphic" operator="in"/>
</filter>
<filter id="drape" x="-5%" y="-5%" width="110%" height="110%">
  <feTurbulence type="fractalNoise" baseFrequency="0.011 0.0025" numOctaves="2" seed="{s + 3}" result="n"/>
  <feDisplacementMap in="SourceGraphic" in2="n" scale="38" xChannelSelector="R" yChannelSelector="G"/>
</filter>
<filter id="folds" x="0" y="0" width="100%" height="100%">
  <feTurbulence type="fractalNoise" baseFrequency="0.011 0.0025" numOctaves="2" seed="{s + 3}" result="n"/>
  <feDiffuseLighting in="n" surfaceScale="14" diffuseConstant="1.05" lighting-color="#ffffff" result="l">
    <feDistantLight azimuth="235" elevation="38"/>
  </feDiffuseLighting>
  <feComposite in="l" in2="SourceGraphic" operator="in"/>
</filter>
<filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
  <feGaussianBlur in="SourceAlpha" stdDeviation="9"/><feOffset dx="6" dy="12" result="b"/>
  <feComponentTransfer><feFuncA type="linear" slope="0.32"/></feComponentTransfer>
  <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>
<filter id="shadowsoft" x="-30%" y="-30%" width="160%" height="160%">
  <feGaussianBlur in="SourceAlpha" stdDeviation="5"/><feOffset dx="3" dy="6" result="b"/>
  <feComponentTransfer><feFuncA type="linear" slope="0.25"/></feComponentTransfer>
  <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
</filter>
"""


def studio_background(w: int, h: int, tone: str, floor: bool = True) -> str:
    """Warm photographic backdrop: vignette + a soft floor line."""
    out = [f'<defs><radialGradient id="bgv" cx="50%" cy="42%" r="75%"><stop offset="0" stop-color="{shade(tone, 1.08)}"/>'
           f'<stop offset="0.7" stop-color="{tone}"/><stop offset="1" stop-color="{shade(tone, 0.86)}"/></radialGradient></defs>',
           f'<rect width="{w}" height="{h}" fill="url(#bgv)"/>']
    if floor:
        out.append(f'<rect y="{h * 0.86}" width="{w}" height="{h * 0.14}" fill="{shade(tone, 0.93)}"/>'
                   f'<rect y="{h * 0.855}" width="{w}" height="{h * 0.02}" fill="{shade(tone, 0.9)}" filter="url(#blur8)"/>')
    return "".join(out)
