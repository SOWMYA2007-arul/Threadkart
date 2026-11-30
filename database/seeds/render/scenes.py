"""Product scenes: draped fabric lengths and ready-made garments, as complete SVG documents.

Each scene composes: a studio backdrop, the garment/fabric shape filled with a print pattern,
drape displacement (the print bends with the folds), fold lighting, a woven-thread texture,
zari/printed borders and a soft cast shadow.
"""
from __future__ import annotations

from .motifs import (SILVER_STOPS, border_band, common_defs, lum, metal_gradient, mix, palette, pattern_def, shade,
                     studio_background)

W = 800
BG_TONES = ["#EFE8DD", "#ECE6E1", "#E9EDEA", "#F1EBE4", "#E8E4EC"]


def _svg(body: str, defs: str) -> str:
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{W}" viewBox="0 0 {W} {W}">'
            f'<defs>{defs}</defs>{body}</svg>')


def _fold_light(fid: str, seed: int, fx: float, fy: float, depth: float, azimuth: float = 235, spec: bool = False) -> str:
    """Lighting for folds whose direction/frequency suits the piece (vertical pleats, flare, drape).

    {fid}   multiply layer: diffuse light over a noise height-map (flat cloth = 1.0, folds darker)
    {fid}d  displacement: the print bends along the same folds
    {fid}s  screen layer: specular highlights on the fold ridges (silk, satin)
    """
    noise = f'<feTurbulence type="fractalNoise" baseFrequency="{fx} {fy}" numOctaves="2" seed="{seed % 991}" result="n"/>'
    out = f"""<filter id="{fid}" x="0" y="0" width="100%" height="100%">{noise}
  <feDiffuseLighting in="n" surfaceScale="{depth}" diffuseConstant="1" lighting-color="#fff" result="l">
    <feDistantLight azimuth="{azimuth}" elevation="42"/></feDiffuseLighting>
  <feComponentTransfer in="l" result="k"><feFuncR type="gamma" amplitude="1.55" exponent="1.25"/><feFuncG type="gamma" amplitude="1.55" exponent="1.25"/><feFuncB type="gamma" amplitude="1.55" exponent="1.25"/></feComponentTransfer>
  <feComposite in="k" in2="SourceGraphic" operator="in"/></filter>
<filter id="{fid}d" x="-5%" y="-5%" width="110%" height="110%">{noise}
  <feDisplacementMap in="SourceGraphic" in2="n" scale="{depth * 1.6:.0f}" xChannelSelector="R" yChannelSelector="G"/></filter>"""
    if spec:
        out += f"""<filter id="{fid}s" x="0" y="0" width="100%" height="100%">{noise}
  <feSpecularLighting in="n" surfaceScale="{depth}" specularConstant="0.9" specularExponent="22" lighting-color="#fff" result="s">
    <feDistantLight azimuth="{azimuth}" elevation="48"/></feSpecularLighting>
  <feComposite in="s" in2="SourceGraphic" operator="in"/></filter>"""
    return out


def cloth(shape_id: str, fill: str, fold_id: str, *, texture: str = "weave", sheen: float = 0.0, extra: str = "",
          bbox: tuple[float, float, float, float] = (0, 0, W, W), displace: bool = True) -> str:
    """Paints a clip-path shape with a fabric: pattern (bent by the drape), folds, texture, sheen."""
    x, y, w, h = bbox
    disp = f' filter="url(#{fold_id}d)"' if displace else ""
    sheen_layer = ""
    if sheen:
        sheen_layer = (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#fff" filter="url(#{fold_id}s)" '
                       f'opacity="{sheen}" style="mix-blend-mode:screen"/>')
    return (f'<g clip-path="url(#{shape_id})">'
            f'<g{disp}><rect x="{x - 40}" y="{y - 40}" width="{w + 80}" height="{h + 80}" fill="{fill}"/>{extra}</g>'
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#fff" filter="url(#{fold_id})" style="mix-blend-mode:multiply"/>'
            f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="#fff" filter="url(#{texture})" style="mix-blend-mode:multiply" opacity="0.45"/>'
            f'{sheen_layer}</g>')


def base_defs(seed: int, pal: dict, kind: str, *, gold: bool = True, scale: float = 1.0, metal: str = "gold") -> str:
    stops = SILVER_STOPS if metal == "silver" else None
    g = metal_gradient("gold", stops) if stops else metal_gradient("gold")
    sheen = ('<linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#000"/>'
             '<stop offset="0.42" stop-color="#000"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.55"/>'
             '<stop offset="0.58" stop-color="#000"/><stop offset="1" stop-color="#000"/></linearGradient>')
    return common_defs(seed) + g + sheen + pattern_def("p", kind, pal, seed, scale)


# =============================================================================== fabric
def _hem(x0: float, x1: float, y: float, n: int, amp: float, seed: int) -> str:
    """A wavy hem line from right to left (for closing a path), following the fold rhythm."""
    import random
    rnd = random.Random(seed)
    pts = []
    step = (x1 - x0) / n
    for i in range(n, -1, -1):
        pts.append((x0 + i * step, y + (amp if i % 2 else -amp * 0.4) * rnd.uniform(0.6, 1.2)))
    d = f"L{pts[0][0]:.0f},{pts[0][1]:.0f} "
    for (xa, ya), (xb, yb) in zip(pts, pts[1:]):
        d += f"Q{(xa + xb) / 2:.0f},{max(ya, yb) + amp * 0.6:.0f} {xb:.0f},{yb:.0f} "
    return d


def fabric(base: str, kind: str, seed: int, *, border: str | None = None, texture: str = "weave", sheen: float = 0.0,
           scale: float = 1.0) -> str:
    """A fabric length hanging in folds from a wooden rod, with a folded piece in front."""
    pal = palette(base, seed)
    tone = BG_TONES[seed % len(BG_TONES)]
    defs = (base_defs(seed, pal, kind, scale=scale)
            + _fold_light("f1", seed, 0.018, 0.0009, 26, 200, spec=bool(sheen))
            + _fold_light("f2", seed + 7, 0.006, 0.03, 8, 230, spec=bool(sheen)))
    hang = "M150,118 L650,118 C655,300 640,480 668,650 " + _hem(132, 668, 672, 9, 16, seed) + "C150,480 138,300 150,118Z"
    fold = "M40,666 L300,648 L360,716 L96,740Z"
    fold_front = "M96,740 L360,716 L360,752 L96,778Z"
    defs += (f'<clipPath id="ch"><path d="{hang}"/></clipPath><clipPath id="cf"><path d="{fold}"/></clipPath>'
             f'<clipPath id="cff"><path d="{fold_front}"/></clipPath>')
    edge = ""
    if border:
        defs += border_band("bb", base, pal["contrast"], border, height=42)
        edge = ('<g clip-path="url(#ch)" filter="url(#f1d)"><rect x="120" y="612" width="580" height="80" fill="url(#bb)"/></g>'
                '<path d="M92,724 L356,700 L360,716 L96,740Z" fill="url(#bb)"/>')
    layers = "".join(f'<path d="M96,{748 + i * 9} L360,{724 + i * 9}" stroke="{shade(base, 0.7)}" stroke-width="1.3" opacity="0.55"/>'
                     for i in range(3))
    rod = ('<rect x="110" y="104" width="580" height="20" rx="10" fill="#7a5233"/>'
           '<rect x="110" y="106" width="580" height="6" rx="3" fill="#a8774f" opacity="0.8"/>'
           '<circle cx="110" cy="114" r="14" fill="#5f3e26"/><circle cx="690" cy="114" r="14" fill="#5f3e26"/>')
    body = (studio_background(W, W, tone)
            + '<g filter="url(#shadow)">'
            + cloth("ch", "url(#p)", "f1", texture=texture, sheen=sheen, bbox=(110, 110, 580, 600))
            + edge + "</g>" + rod
            + '<g filter="url(#shadowsoft)">'
            + cloth("cf", "url(#p)", "f2", texture=texture, sheen=sheen, bbox=(30, 640, 340, 110), displace=False)
            + cloth("cff", "url(#p)", "f2", texture=texture, bbox=(90, 700, 280, 90), displace=False)
            + f'<path d="{fold_front}" fill="#000" opacity="0.14"/>' + layers + "</g>")
    return _svg(body, defs)


def fabric_closeup(base: str, kind: str, seed: int, *, border: str | None = None, texture: str = "weave", sheen: float = 0.0,
                   scale: float = 1.7) -> str:
    """Close-up of the cloth (second gallery image): the print at a larger scale, soft diagonal folds."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind, scale=scale) + _fold_light("fc", seed, 0.006, 0.0035, 18, 215, spec=bool(sheen))
    full = f"M-20,-20 L{W + 20},-20 L{W + 20},{W + 20} L-20,{W + 20}Z"
    defs += f'<clipPath id="cfull"><path d="{full}"/></clipPath>'
    edge = ""
    if border:
        defs += border_band("bb", base, pal["contrast"], border, height=70)
        edge = '<g clip-path="url(#cfull)" filter="url(#fcd)"><rect x="-40" y="640" width="880" height="140" fill="url(#bb)"/></g>'
    body = cloth("cfull", "url(#p)", "fc", texture=texture, sheen=sheen, bbox=(-20, -20, W + 40, W + 40)) + edge
    return _svg(body, defs)
