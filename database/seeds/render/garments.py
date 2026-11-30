"""Ready-made garment scenes: each garment is drawn as front-view pieces filled with real prints.

Presentation follows what Indian fashion e-commerce uses when there's no model:
  dress form (mannequin)  saree, lehenga choli, anarkali, gown / western dress
  hanger                  kurti, churidar & salwar suits, men's kurta, nighty
  flat-lay                t-shirt, crop top, blouse/choli, night suit, dupatta
"""
from __future__ import annotations

import random

from .motifs import border_band, lum, mix, palette, pattern_def, shade, studio_background
from .scenes import BG_TONES, W, _fold_light, _hem, _svg, base_defs, cloth

FORM = "#D9C8AE"


# ----------------------------------------------------------------------------- helpers
def _clip(cid: str, d: str) -> str:
    return f'<clipPath id="{cid}"><path d="{d}"/></clipPath>'


def _band_along(cid: str, d_band: str, fill: str, fold: str) -> str:
    """A trim band (border/piping) bent by the same folds as its garment piece."""
    return f'<g clip-path="url(#{cid})"><g filter="url(#{fold}d)"><path d="{d_band}" fill="{fill}"/></g></g>'


def _outline(d: str, colour: str, w: float = 1.4, op: float = 0.35) -> str:
    return f'<path d="{d}" fill="none" stroke="{colour}" stroke-width="{w}" opacity="{op}"/>'


def _seam(d: str, colour: str) -> str:
    return f'<path d="{d}" fill="none" stroke="{colour}" stroke-width="1.3" stroke-dasharray="4 3" opacity="0.55"/>'


def dress_form(neck_only: bool = False, stand_from: float = 560) -> str:
    """Tailor's dress form: neck cap, shoulders (mostly hidden by clothes), stand and tripod base."""
    neck = (f'<path d="M372,96 C372,120 366,140 352,160 L448,160 C434,140 428,120 428,96Z" fill="{FORM}"/>'
            f'<ellipse cx="400" cy="96" rx="30" ry="9" fill="{shade(FORM, 0.82)}"/>'
            '<rect x="394" y="66" width="12" height="30" fill="#6b4a2f"/><circle cx="400" cy="64" r="10" fill="#5a3d26"/>')
    if neck_only:
        return neck
    stand = (f'<rect x="393" y="{stand_from}" width="14" height="{742 - stand_from}" fill="#6b4a2f"/>'
             '<path d="M400,742 L330,778 M400,742 L470,778 M400,742 L400,786" stroke="#5a3d26" stroke-width="9" stroke-linecap="round"/>')
    return neck + stand


def hanger(y: float = 120) -> str:
    return (f'<path d="M400,{y - 70} q0,-26 20,-26 q20,0 18,20 q-2,14 -20,22" fill="none" stroke="#8d8f94" stroke-width="5" stroke-linecap="round"/>'
            f'<path d="M400,{y - 42} L250,{y + 8} Q240,{y + 14} 252,{y + 16} L548,{y + 16} Q560,{y + 14} 550,{y + 8}Z" fill="#a0724a"/>'
            f'<path d="M400,{y - 42} L254,{y + 6}" stroke="#c49468" stroke-width="3" opacity="0.7"/>')


def _scene(tone_seed: int, defs: str, body: str, floor: bool = True) -> str:
    return _svg(studio_background(W, W, BG_TONES[tone_seed % len(BG_TONES)], floor) + body, defs)


def _trim_colour(base: str, pal: dict) -> str:
    return pal["contrast"]


# ============================================================================= dress-form garments
def saree(base: str, kind: str, seed: int, *, border: str = "zari", blouse: str | None = None, sheen: float = 0.25,
          texture: str = "weave", metal: str = "gold") -> str:
    """Nivi-draped saree on a form: front pleats, wide pallu across the blouse and down the back."""
    pal = palette(base, seed)
    blouse = blouse or pal["contrast"]
    edge_col = pal["contrast"] if border != "zari" else shade(base, 0.7)
    defs = base_defs(seed, pal, kind, metal=metal)
    defs += pattern_def("pb", "solid" if kind in ("solid", "chikankari") else "zari_buti", palette(blouse, seed + 1), seed + 1)
    defs += border_band("bd", base, edge_col, border, height=46)
    defs += _fold_light("fk", seed, 0.012, 0.0014, 12, 210, spec=bool(sheen))      # wrapped skirt: soft folds
    defs += _fold_light("fq", seed + 2, 0.05, 0.0012, 11, 200, spec=bool(sheen))   # pleats: tight vertical
    defs += _fold_light("fp", seed + 3, 0.01, 0.02, 14, 250, spec=bool(sheen))     # pallu: diagonal drape
    defs += _fold_light("fb", seed + 5, 0.01, 0.01, 6, 230)
    blouse_d = ("M318,168 L352,160 L448,160 L482,168 L510,196 L500,214 L488,206 C492,250 488,282 474,300 L326,300 "
                "C312,282 308,250 312,206 L300,214 L290,196Z")
    skirt_d = "M318,340 C350,330 450,330 482,340 C496,480 512,640 540,760 " + _hem(262, 540, 770, 7, 7, seed) + "C288,640 304,480 318,340Z"
    pleats_d = "M376,352 L440,348 C452,500 470,640 486,766 L330,770 C344,640 360,500 376,352Z"
    midriff_d = "M326,298 L474,298 C478,320 480,332 482,342 C450,332 350,332 318,342 C320,332 322,320 326,298Z"
    # pallu: from the left of the waist, across the blouse, over the (viewer's) right shoulder
    pallu_d = "M300,352 C340,350 380,330 420,290 C452,256 484,214 506,176 L470,160 C440,200 400,240 360,268 C330,290 306,306 296,318Z"
    hang_d = "M470,160 L512,176 C540,240 560,340 572,460 C580,540 584,600 588,640 L496,650 C494,560 492,470 488,380 C484,300 478,220 470,160Z"
    defs += (_clip("cs", skirt_d) + _clip("cq", pleats_d) + _clip("cp", pallu_d) + _clip("ch", hang_d)
             + _clip("cb", blouse_d) + _clip("cm", midriff_d))
    hem_band = "M240,730 L560,730 L560,800 L240,800Z"
    pallu_edge = "M300,352 C340,350 380,330 420,290 C452,256 484,214 506,176 L516,184 C492,222 462,264 428,298 C388,338 344,362 302,366Z"
    hang_edge = "M588,640 L496,650 L496,604 L586,596Z M496,180 L520,186 L518,650 L496,650Z"
    pleat_lines = "".join(
        f'<path d="M{376 + k * 9:.0f},352 C{372 + k * 11:.0f},500 {352 + k * 16:.0f},640 {332 + k * 19.5:.0f},768" stroke="{shade(base, 0.5)}" '
        f'stroke-width="1.8" opacity="0.5" fill="none"/>' for k in range(1, 8))
    tassels = "".join(f'<path d="M{500 + i * 12},{650 - i * 1.2:.0f} l{1 + i % 2},{18 + i % 3 * 4}" stroke="{shade(edge_col, 1.2)}" stroke-width="2.6"/>'
                      for i in range(8))
    body = (dress_form(stand_from=760)
            + '<g filter="url(#shadow)">'
            + cloth("ch", "url(#p)", "fp", texture=texture, sheen=sheen, bbox=(460, 150, 140, 510))
            + _band_along("ch", hang_edge, "url(#bd)", "fp") + tassels
            + cloth("cs", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(250, 320, 300, 470))
            + cloth("cq", "url(#p)", "fq", texture=texture, sheen=sheen, bbox=(320, 340, 180, 440))
            + _band_along("cs", hem_band, "url(#bd)", "fk") + pleat_lines
            + f'<path d="{midriff_d}" fill="{FORM}"/>' + f'<path d="{midriff_d}" fill="#000" opacity="0.08"/>'
            + cloth("cb", "url(#pb)", "fb", texture=texture, bbox=(280, 150, 240, 160))
            + _outline("M352,160 C370,196 430,196 448,160", shade(blouse, 0.5), 3, 0.6)
            + cloth("cp", "url(#p)", "fp", texture=texture, sheen=sheen, bbox=(290, 150, 230, 230))
            + _band_along("cp", pallu_edge, "url(#bd)", "fp")
            + "</g>")
    return _scene(seed, defs, body)


def lehenga(base: str, kind: str, seed: int, *, border: str = "gota", choli: str | None = None, dupatta: str | None = None,
            sheen: float = 0.2, texture: str = "weave") -> str:
    """Lehenga choli on a form: flared skirt with heavy hem, cropped choli, sheer dupatta."""
    pal = palette(base, seed)
    choli = choli or base
    dup = dupatta or (pal["contrast"] if lum(base) < 140 else shade(base, 1.25))
    defs = base_defs(seed, pal, kind)
    defs += pattern_def("pc", "brocade" if kind not in ("brocade",) else "zari_buti", palette(choli, seed + 2), seed + 2)
    defs += pattern_def("pd", "zari_buti", palette(dup, seed + 4), seed + 4)
    defs += border_band("bd", base, pal["contrast"] if lum(base) > 120 else shade(base, 0.6), border, height=58)
    defs += border_band("bd2", dup, shade(dup, 0.75), "gota", height=24)
    defs += _fold_light("fk", seed, 0.022, 0.0011, 24, 215, spec=bool(sheen))
    defs += _fold_light("fd", seed + 3, 0.01, 0.016, 12, 250)
    defs += _fold_light("fc", seed + 5, 0.012, 0.012, 6, 230)
    choli_d = "M318,168 L352,160 L448,160 L482,168 L512,198 L502,218 L488,210 C492,250 490,280 478,296 L322,296 C310,280 308,250 312,210 L298,218 L288,198Z"
    midriff_d = "M322,294 L478,294 C480,320 480,336 480,350 L320,350 C320,336 320,320 322,294Z"
    skirt_d = "M322,346 C360,338 440,338 478,346 C540,470 610,610 676,750 " + _hem(124, 676, 768, 10, 10, seed) + "C190,610 260,470 322,346Z"
    dup_d = ("M500,176 C470,236 420,300 356,356 C320,388 290,410 268,430 C262,500 262,570 270,650 L178,662 C176,580 180,500 190,420 "
             "C260,380 320,330 380,270 C430,220 466,190 478,166Z")
    defs += _clip("ck", skirt_d) + _clip("cc", choli_d) + _clip("cd", dup_d)
    hem = "M110,700 L690,700 L690,800 L110,800Z"
    dup_edge = "M270,650 L178,662 L180,628 L268,616Z M478,166 L500,176 C470,236 420,300 356,356 C320,388 290,410 268,430 L256,418 C282,398 312,376 346,346 C410,290 458,228 478,166Z"
    waist = f'<path d="M320,346 C360,336 440,336 480,346 L480,358 C440,348 360,348 320,358Z" fill="url(#gold)"/>'
    sleeve_trim = f'<path d="M288,198 L298,218 L304,215 L294,195Z" fill="url(#gold)"/><path d="M512,198 L502,218 L496,215 L506,195Z" fill="url(#gold)"/>'
    body = (dress_form(stand_from=770)
            + '<g filter="url(#shadow)">'
            + cloth("ck", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(110, 330, 580, 460))
            + _band_along("ck", hem, "url(#bd)", "fk") + waist
            + f'<path d="{midriff_d}" fill="{FORM}"/><path d="{midriff_d}" fill="#000" opacity="0.08"/>'
            + cloth("cc", "url(#pc)", "fc", texture=texture, sheen=sheen, bbox=(280, 150, 240, 160))
            + _outline("M352,160 C366,206 434,206 448,160", "#b8913b", 4, 0.9) + sleeve_trim
            + f'<g opacity="0.78">{cloth("cd", "url(#pd)", "fd", texture=texture, bbox=(170, 150, 340, 520))}</g>'
            + _band_along("cd", dup_edge, "url(#bd2)", "fd")
            + "</g>")
    return _scene(seed, defs, body)


def anarkali(base: str, kind: str, seed: int, *, border: str = "zari", sheen: float = 0.18, texture: str = "weave",
             length: str = "floor") -> str:
    """Anarkali / 'Mastani' style: fitted yoke with gold work, many-panelled flare to the floor."""
    pal = palette(base, seed)
    hem_y = 770 if length == "floor" else 640
    defs = base_defs(seed, pal, kind)
    defs += pattern_def("py", "brocade", palette(base, seed + 1), seed + 1, 0.8)
    defs += border_band("bd", base, shade(base, 0.62), border, height=52)
    defs += _fold_light("fk", seed, 0.028, 0.0011, 14, 215, spec=bool(sheen))
    defs += _fold_light("fy", seed + 5, 0.01, 0.01, 6, 230)
    yoke_d = ("M318,168 L352,160 C370,200 430,200 448,160 L482,168 L520,206 L524,300 L500,302 L492,214 C496,250 494,280 486,300 "
              "L314,300 C306,280 304,250 308,214 L300,302 L276,300 L280,206Z")
    flare_d = (f"M314,298 L486,298 C560,450 620,600 {700 if length == 'floor' else 640},{hem_y - 12} "
               + _hem(100 if length == "floor" else 160, 700 if length == "floor" else 640, hem_y, 12, 10, seed)
               + "C180,600 240,450 314,298Z")
    defs += _clip("cf", flare_d) + _clip("cy", yoke_d)
    hem = f"M90,{hem_y - 60} L710,{hem_y - 60} L710,800 L90,800Z"
    panels = "".join(f'<path d="M{400 + dx * 0.12:.0f},304 L{400 + dx:.0f},{hem_y}" stroke="{shade(base, 0.6)}" stroke-width="1.6" opacity="0.35"/>'
                     for dx in range(-280, 300, 40))
    empire = '<path d="M314,296 L486,296 L487,308 L313,308Z" fill="url(#gold)"/>'
    stand = dress_form(stand_from=hem_y - 20)
    body = (stand + '<g filter="url(#shadow)">'
            + cloth("cf", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(90, 290, 620, hem_y - 270))
            + _band_along("cf", hem, "url(#bd)", "fk") + panels
            + cloth("cy", "url(#py)", "fy", texture=texture, sheen=sheen, bbox=(270, 150, 260, 160)) + empire
            + _outline("M352,160 C370,200 430,200 448,160", "#b8913b", 4, 0.9)
            + '<path d="M276,300 L300,302 L301,312 L276,310Z" fill="url(#gold)"/><path d="M524,300 L500,302 L499,312 L524,310Z" fill="url(#gold)"/>'
            + "</g>")
    return _scene(seed, defs, body)


def western_dress(base: str, kind: str, seed: int, *, style: str = "aline", sheen: float = 0.0, texture: str = "weave") -> str:
    """Western dresses on a form: A-line midi, wrap, fit-and-flare, or long maxi."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind)
    defs += _fold_light("fk", seed, 0.016, 0.0016, 18, 215, spec=bool(sheen))
    defs += _fold_light("fb", seed + 5, 0.01, 0.01, 6, 230)
    hem_y = {"aline": 590, "wrap": 560, "flare": 540, "maxi": 762}[style]
    flare = {"aline": 140, "wrap": 120, "flare": 190, "maxi": 170}[style]
    if style == "wrap":
        bodice = "M330,170 L360,162 L400,250 L440,162 L470,170 L500,200 L484,300 L316,300 L300,200Z"
    elif style == "flare":
        bodice = "M326,176 C360,168 440,168 474,176 L478,300 L322,300Z"  # strappy
    else:
        bodice = "M318,168 L352,160 C370,190 430,190 448,160 L482,168 L512,196 L500,216 L488,208 C490,250 488,280 480,300 L320,300 C312,280 310,250 312,208 L300,216 L288,196Z"
    skirt = (f"M320,296 L480,296 C{480 + flare * 0.3:.0f},400 {400 + flare + 40:.0f},{hem_y - 80} {400 + flare + 60},{hem_y - 6} "
             + _hem(400 - flare - 60, 400 + flare + 60, hem_y, 8, 8, seed) + f"C{400 - flare - 40:.0f},{hem_y - 80} {320 - flare * 0.3:.0f},400 320,296Z")
    defs += _clip("ck", skirt) + _clip("cb", bodice)
    extra = ""
    if style == "flare":
        extra = (f'<path d="M336,176 L352,110" stroke="{shade(base, 0.8)}" stroke-width="6"/>'
                 f'<path d="M464,176 L448,110" stroke="{shade(base, 0.8)}" stroke-width="6"/>')
    if style == "wrap":
        extra = f'<path d="M316,300 C380,320 440,300 484,296 L486,312 C440,316 380,334 316,314Z" fill="{shade(base, 0.85)}"/>'
    waist = f'<path d="M320,296 L480,296 L480,306 L320,306Z" fill="{shade(base, 0.75)}" opacity="0.8"/>' if style != "wrap" else ""
    neck_only = style == "flare"
    body = (dress_form(stand_from=hem_y - 10) + ('' if not neck_only else '')
            + '<g filter="url(#shadow)">' + extra
            + cloth("ck", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(400 - flare - 80, 290, 2 * flare + 160, hem_y - 280))
            + cloth("cb", "url(#p)", "fb", texture=texture, sheen=sheen, bbox=(280, 150, 240, 160)) + waist
            + "</g>")
    return _scene(seed, defs, body)


# ============================================================================= hanger garments
def _kurta_paths(length_y: float, flare: float, sleeve: str = "three_quarter") -> tuple[str, str]:
    body = (f"M296,140 L360,128 C376,172 424,172 440,128 L504,140 L516,250 L518,{length_y * 0.6:.0f} "
            f"L{522 + flare},{length_y} L{278 - flare},{length_y} L282,{length_y * 0.6:.0f} L284,250Z")
    if sleeve == "sleeveless":
        return body, ""
    cuff = {"three_quarter": 360, "full": 440, "short": 230}[sleeve]
    # sleeves hang down beside the body, slightly away from it, cuffs a little wider than the elbow
    sleeves = (f"M296,140 L284,250 L268,{cuff} L222,{cuff - 8} C228,{cuff * 0.6:.0f} 238,200 262,152Z "
               f"M504,140 L516,250 L532,{cuff} L578,{cuff - 8} C572,{cuff * 0.6:.0f} 562,200 538,152Z")
    return body, sleeves


def kurta_set(base: str, kind: str, seed: int, *, bottom: str | None = "churidar", dupatta: bool = True, length: float = 560,
              sleeve: str = "three_quarter", yoke: bool = True, texture: str = "weave", flare: float = 10,
              bottom_colour: str | None = None, dupatta_colour: str | None = None, mens: bool = False) -> str:
    """Kurta / kurti on a hanger, with churidar, salwar or palazzo behind, and a dupatta over the shoulder."""
    pal = palette(base, seed)
    bcol = bottom_colour or (pal["contrast"] if not mens else shade(base, 1.35))
    dcol = dupatta_colour or pal["second"]
    defs = base_defs(seed, pal, kind)
    defs += pattern_def("pbt", "solid", palette(bcol, seed + 1), seed + 1)
    defs += pattern_def("pd", "bandhani" if seed % 2 else "leheriya", palette(dcol, seed + 2), seed + 2, 0.8)
    defs += pattern_def("py", "brocade" if not mens else "solid", palette(base, seed + 3), seed + 3, 0.6)
    defs += border_band("bd", base, shade(base, 0.6), "printed" if kind not in ("solid",) else "zari", height=34)
    defs += border_band("bd2", dcol, shade(dcol, 0.7), "gota", height=22)
    defs += _fold_light("fk", seed, 0.012, 0.002, 12, 220)
    defs += _fold_light("fl", seed + 4, 0.03, 0.002, 14, 220)
    defs += _fold_light("fd", seed + 6, 0.006, 0.03, 10, 250)
    body_d, sleeve_d = _kurta_paths(length, flare, sleeve)
    defs += _clip("ck", body_d) + (_clip("cs", sleeve_d) if sleeve_d else "")
    parts = []
    # bottoms hang from the hanger behind the kurta
    if bottom == "churidar":
        b = "M330,150 L470,150 L460,780 L428,780 L410,300 L392,300 L372,780 L340,780Z"
        defs += _clip("cb", b)
        rings = "".join(f'<path d="M{342 + (i % 2) * 2},{690 + i * 12} q16,6 30,0 M{430 - (i % 2) * 2},{690 + i * 12} q16,6 30,0" '
                        f'stroke="{shade(bcol, 0.65)}" stroke-width="2.2" fill="none" opacity="0.7"/>' for i in range(7))
        parts.append(cloth("cb", "url(#pbt)", "fl", texture=texture, bbox=(320, 140, 160, 650)) + rings)
    elif bottom in ("salwar", "palazzo"):
        b = "M310,150 L490,150 L540,778 L420,778 L404,330 L396,330 L380,778 L260,778Z"
        defs += _clip("cb", b)
        cuff = "M250,756 L392,756 L392,780 L250,780Z M408,756 L550,756 L550,780 L408,780Z"
        parts.append(cloth("cb", "url(#pbt)", "fl", texture=texture, bbox=(250, 140, 300, 650))
                     + ("" if mens else _band_along("cb", cuff, "url(#bd)", "fl")))
    parts.append('<g filter="url(#shadowsoft)">' + (cloth("cs", "url(#p)", "fk", texture=texture, bbox=(210, 130, 380, 330)) if sleeve_d else "")
                 + cloth("ck", "url(#p)", "fk", texture=texture, bbox=(260, 120, 280, length - 100))
                 + ("" if mens else _band_along("ck", f"M240,{length - 30} L560,{length - 30} L560,{length + 10} L240,{length + 10}Z", "url(#bd)", "fk"))
                 + "</g>")
    if yoke:
        yk = "M360,128 C376,172 424,172 440,128 L452,132 C446,210 354,210 348,132Z"
        defs += _clip("cy", yk)
        parts.append(f'<g clip-path="url(#cy)"><rect x="340" y="120" width="120" height="100" fill="url(#py)"/></g>')
    placket = f'<path d="M400,160 L400,{'260' if not mens else '300'}" stroke="{shade(base, 0.6)}" stroke-width="3"/>'
    buttons = "".join(f'<circle cx="400" cy="{180 + i * 28}" r="4.2" fill="url(#gold)"/>' for i in range(4 if mens else 3))
    parts.append(placket + buttons)
    if dupatta:
        d = "M436,132 C470,200 520,260 560,330 C590,400 600,520 612,640 L566,652 C556,540 548,430 528,360 C500,280 460,210 436,132Z"
        defs += _clip("cd", d)
        parts.append('<g opacity="0.9">' + cloth("cd", "url(#pd)", "fd", texture=texture, bbox=(430, 120, 190, 540)) + "</g>"
                     + _band_along("cd", "M612,640 L566,652 L562,616 L608,606Z", "url(#bd2)", "fd"))
    return _scene(seed, defs, '<g filter="url(#shadow)">' + "".join(parts) + "</g>" + hanger(130), floor=False)


def nighty(base: str, kind: str, seed: int, *, texture: str = "weave") -> str:
    """Full-length cotton nighty / night gown on a hanger: yoke, puff sleeves, frill hem."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind)
    defs += pattern_def("py", "solid", palette(pal["contrast"], seed + 1), seed + 1)
    defs += _fold_light("fk", seed, 0.014, 0.0018, 14, 220)
    body = ("M300,140 L360,128 C376,172 424,172 440,128 L500,140 L512,236 C560,420 590,600 610,760 "
            + _hem(190, 610, 772, 12, 6, seed) + "C210,600 240,420 288,236Z")
    sleeves = "M300,140 L288,236 L238,250 C226,210 236,170 262,152Z M500,140 L512,236 L562,250 C574,210 564,170 538,152Z"
    yoke = "M300,140 L360,128 C376,172 424,172 440,128 L500,140 L506,206 L294,206Z"
    defs += _clip("ck", body) + _clip("cs", sleeves) + _clip("cy", yoke)
    lace = "".join(f'<circle cx="{304 + i * 12}" cy="208" r="5" fill="#fff" opacity="0.9"/>' for i in range(17))
    frill = "M180,744 L620,744 L620,790 L180,790Z"
    parts = (cloth("cs", "url(#p)", "fk", texture=texture, bbox=(220, 130, 360, 140))
             + cloth("ck", "url(#p)", "fk", texture=texture, bbox=(180, 120, 440, 670))
             + _band_along("ck", frill, pal["contrast"], "fk")
             + cloth("cy", "url(#py)", "fk", texture=texture, bbox=(290, 120, 220, 90), displace=False) + lace
             + "".join(f'<circle cx="400" cy="{150 + i * 18}" r="4" fill="#fff"/>' for i in range(3)))
    return _scene(seed, defs, '<g filter="url(#shadow)">' + parts + "</g>" + hanger(130), floor=False)


# ============================================================================= flat-lays
def _flatlay_bg(seed: int) -> str:
    return BG_TONES[(seed + 2) % len(BG_TONES)]


def tshirt(base: str, kind: str, seed: int, *, graphic: str | None = None, texture: str = "knit", style: str = "crew") -> str:
    """Folded-sleeve flat-lay T-shirt; optional chest graphic (simple original artwork, no logos)."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind)
    defs += _fold_light("fk", seed, 0.008, 0.008, 9, 230)
    body = "M300,170 L360,150 C380,182 420,182 440,150 L500,170 L590,240 L548,320 L506,292 L512,660 L288,660 L294,292 L252,320 L210,240Z"
    defs += _clip("ck", body)
    neck_col = shade(base, 0.78) if lum(base) > 60 else shade(base, 1.6)
    neck = (f'<path d="M360,150 C380,192 420,192 440,150" fill="none" stroke="{neck_col}" stroke-width="10"/>' if style == "crew" else
            f'<path d="M360,150 L400,222 L440,150" fill="none" stroke="{neck_col}" stroke-width="10"/>')
    art = ""
    if graphic:
        ink = "#fff" if lum(base) < 120 else shade(base, 0.35)
        rnd = random.Random(seed)
        if graphic == "mountains":
            art = (f'<g opacity="0.9"><circle cx="430" cy="300" r="22" fill="{pal["second"]}"/>'
                   f'<path d="M340,380 L382,312 L410,350 L440,300 L470,380Z" fill="{ink}"/></g>')
        elif graphic == "stripe":
            art = f'<rect x="294" y="330" width="212" height="26" fill="{pal["contrast"]}"/><rect x="294" y="362" width="212" height="8" fill="{pal["second"]}"/>'
        else:
            art = (f'<g fill="none" stroke="{ink}" stroke-width="5" opacity="0.9"><circle cx="400" cy="330" r="{40 + rnd.randint(0, 10)}"/>'
                   f'<path d="M370,330 h60 M400,300 v60"/></g>')
    hem = '<path d="M288,646 L512,646" stroke="#000" stroke-width="2" opacity="0.15"/>'
    seams = _seam("M218,252 L258,318", "#000") + _seam("M582,252 L542,318", "#000") + _seam("M294,654 L506,654", "#000")
    body_svg = ('<g filter="url(#shadow)">' + cloth("ck", "url(#p)", "fk", texture=texture, bbox=(200, 140, 400, 530), displace=False)
                + "</g>" + neck + art + hem + seams)
    return _svg(f'<rect width="{W}" height="{W}" fill="{_flatlay_bg(seed)}"/>'
                f'<rect width="{W}" height="{W}" fill="#fff" filter="url(#weave)" opacity="0.25" style="mix-blend-mode:multiply"/>' + body_svg, defs)


def crop_top(base: str, kind: str, seed: int, *, skirt: str | None = None, texture: str = "weave", style: str = "puff") -> str:
    """Crop top flat-lay, optionally with a matching skirt below (co-ord set)."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind)
    defs += pattern_def("ps", "solid" if skirt is None else kind, palette(skirt or base, seed + 3), seed + 3)
    defs += _fold_light("fk", seed, 0.01, 0.01, 8, 230)
    if style == "puff":
        top = ("M318,150 L360,140 C378,170 422,170 440,140 L482,150 C520,150 548,180 536,220 L500,214 L498,330 L302,330 L300,214 "
               "L264,220 C252,180 280,150 318,150Z")
    else:  # strappy / halter
        top = "M330,170 C360,160 440,160 470,170 L486,330 L314,330Z"
    y0 = 360
    skirt_d = f"M318,{y0} L482,{y0} L560,{y0 + 380} " + _hem(240, 560, y0 + 392, 8, 7, seed) + f"L318,{y0}Z" if skirt else ""
    defs += _clip("ct", top) + (_clip("csk", skirt_d) if skirt else "")
    straps = ("" if style == "puff" else
              f'<path d="M340,168 L352,116 M460,168 L448,116" stroke="{shade(base, 0.75)}" stroke-width="7" stroke-linecap="round"/>')
    smock = "".join(f'<path d="M304,{300 + i * 8} L496,{300 + i * 8}" stroke="{shade(base, 0.7)}" stroke-width="1.4" opacity="0.6"/>' for i in range(4))
    parts = (straps + '<g filter="url(#shadow)">' + cloth("ct", "url(#p)", "fk", texture=texture, bbox=(250, 130, 300, 210), displace=False)
             + "</g>" + f'<g clip-path="url(#ct)">{smock}</g>')
    if skirt:
        parts += ('<g filter="url(#shadow)">' + cloth("csk", "url(#ps)", "fk", texture=texture, bbox=(230, y0, 340, 400)) + "</g>"
                  f'<rect x="318" y="{y0}" width="164" height="16" fill="{shade(skirt, 0.75)}"/>')
    if not skirt:  # alone, the top would fill a quarter of the frame: scale it up around its centre
        parts = f'<g transform="translate(400 410) scale(1.75) translate(-400 -235)">{parts}</g>'
    return _svg(f'<rect width="{W}" height="{W}" fill="{_flatlay_bg(seed)}"/>' + parts, defs)


def blouse(base: str, kind: str, seed: int, *, texture: str = "weave", sheen: float = 0.2, neck: str = "sweetheart") -> str:
    """Saree blouse / choli flat-lay with piping, sleeve borders and hooks."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind)
    defs += border_band("bd", base, shade(base, 0.6), "zari", height=26)
    defs += _fold_light("fk", seed, 0.012, 0.012, 7, 230, spec=bool(sheen))
    neck_d = {"sweetheart": "C350,190 370,250 400,226 C430,250 450,190 450,170",
              "round": "C360,250 440,250 450,170",
              "boat": "C380,196 420,196 450,170"}[neck]
    d = (f"M300,190 L350,170 {neck_d} L500,190 L590,270 L560,360 L512,330 C516,400 512,450 506,480 L294,480 "
         f"C288,450 284,400 288,330 L240,360 L210,270Z")
    defs += _clip("cb", d)
    sleeve_edges = "M210,270 L240,360 L262,348 L232,258Z M590,270 L560,360 L538,348 L568,258Z"
    piping = f'<path d="M350,170 {neck_d}" fill="none" stroke="url(#gold)" stroke-width="6"/>'
    hem = '<path d="M294,470 L506,470 L506,484 L294,484Z" fill="url(#gold)"/>'
    darts = _seam("M350,330 L360,440", "#000") + _seam("M450,330 L440,440", "#000")
    body = ('<g filter="url(#shadow)">' + cloth("cb", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(200, 160, 400, 330), displace=False)
            + _band_along("cb", sleeve_edges, "url(#bd)", "fk") + "</g>" + piping + hem + darts)
    body = f'<g transform="translate(400 410) scale(1.55) translate(-400 -325)">{body}</g>'
    return _svg(f'<rect width="{W}" height="{W}" fill="{_flatlay_bg(seed)}"/>' + body, defs)


def night_suit(base: str, kind: str, seed: int, *, texture: str = "weave") -> str:
    """Pyjama set flat-lay: button-down shirt with piping above, pyjama trousers below."""
    pal = palette(base, seed)
    pipe = pal["contrast"]
    defs = base_defs(seed, pal, kind, scale=0.8)
    defs += _fold_light("fk", seed, 0.012, 0.01, 8, 230)
    shirt = ("M300,110 L360,96 L400,170 L440,96 L500,110 L586,180 L556,290 L512,268 L512,420 L288,420 L288,268 L244,290 L214,180Z")
    pants = "M300,440 L500,440 L528,770 L418,770 L402,520 L398,520 L382,770 L272,770Z"
    defs += _clip("csh", shirt) + _clip("cpa", pants)
    trims = (f'<path d="M360,96 L400,170 L440,96" fill="none" stroke="{pipe}" stroke-width="6"/>'
             f'<path d="M400,170 L400,420" stroke="{pipe}" stroke-width="4"/>'
             + "".join(f'<circle cx="412" cy="{200 + i * 50}" r="6" fill="{pipe}"/>' for i in range(5))
             + f'<path d="M244,290 L214,180" stroke="{pipe}" stroke-width="6"/><path d="M556,290 L586,180" stroke="{pipe}" stroke-width="6"/>'
             f'<rect x="300" y="440" width="200" height="14" fill="{shade(base, 0.8)}"/>'
             f'<path d="M272,766 L382,766 M418,766 L528,766" stroke="{pipe}" stroke-width="6"/>')
    pocket = f'<path d="M318,190 h50 v54 h-50z" fill="none" stroke="{pipe}" stroke-width="3"/>'
    body = ('<g filter="url(#shadow)">' + cloth("cpa", "url(#p)", "fk", texture=texture, bbox=(260, 430, 280, 350), displace=False)
            + cloth("csh", "url(#p)", "fk", texture=texture, bbox=(200, 90, 400, 340), displace=False) + "</g>" + trims + pocket)
    return _svg(f'<rect width="{W}" height="{W}" fill="{_flatlay_bg(seed)}"/>' + body, defs)


def dupatta(base: str, kind: str, seed: int, *, border: str = "gota", texture: str = "weave", sheen: float = 0.0) -> str:
    """Dupatta / stole draped over a wooden rod with tassels."""
    pal = palette(base, seed)
    defs = base_defs(seed, pal, kind, scale=0.85)
    defs += border_band("bd", base, pal["contrast"], border, height=36)
    defs += _fold_light("fk", seed, 0.02, 0.0012, 20, 215, spec=bool(sheen))
    d = "M250,130 L550,130 C560,320 548,520 566,700 " + _hem(234, 566, 712, 6, 10, seed) + "C252,520 240,320 250,130Z"
    defs += _clip("cd", d)
    tassels = "".join(f'<path d="M{242 + i * 16},{714 + (i % 2) * 4} l{i % 3 - 1},{26}" stroke="{pal["contrast"]}" stroke-width="3"/>'
                      f'<circle cx="{242 + i * 16 + i % 3 - 1}" cy="{742 + (i % 2) * 4}" r="4" fill="url(#gold)"/>' for i in range(21))
    rod = ('<rect x="200" y="116" width="400" height="18" rx="9" fill="#7a5233"/>'
           '<circle cx="200" cy="125" r="12" fill="#5f3e26"/><circle cx="600" cy="125" r="12" fill="#5f3e26"/>')
    body = ('<g filter="url(#shadow)">' + cloth("cd", "url(#p)", "fk", texture=texture, sheen=sheen, bbox=(230, 120, 340, 600))
            + _band_along("cd", "M220,664 L580,664 L580,720 L220,720Z", "url(#bd)", "fk")
            + _band_along("cd", "M248,120 L290,120 L290,720 L248,720Z M512,120 L556,120 L556,720 L512,720Z", "url(#bd)", "fk")
            + "</g>" + tassels + rod)
    return _scene(seed, defs, body, floor=False)
