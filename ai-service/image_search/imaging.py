"""Safe image decoding shared by indexing and querying."""

import io
import warnings

import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

# Refuse decompression bombs: 40 MP is far above any phone photo we accept (the API caps uploads at 5 MB).
Image.MAX_IMAGE_PIXELS = 40_000_000
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}


class BadImage(ValueError):
    """The bytes are not a supported, decodable image."""


def decode(data: bytes) -> Image.Image:
    """Decode JPEG/PNG/WebP bytes into an upright RGB image. Raises BadImage for anything else."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            img = Image.open(io.BytesIO(data))
            if img.format not in ALLOWED_FORMATS:
                raise BadImage(f"Unsupported image format {img.format}")
            img.load()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError, Image.DecompressionBombWarning) as err:
        raise BadImage("Could not read the image") from err
    img = ImageOps.exif_transpose(img)  # phone photos store rotation in EXIF
    if img.mode in ("RGBA", "LA", "P"):
        # Composite transparency on white so a transparent PNG doesn't turn black.
        rgba = img.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        img = Image.alpha_composite(bg, rgba)
    return img.convert("RGB")


def centre_square(img: Image.Image, keep: float = 0.85) -> Image.Image:
    """Crop the central square covering `keep` of the shorter side. Fabric fills the middle of most
    photos; the edges are where hands, tables and backgrounds appear."""
    w, h = img.size
    side = int(min(w, h) * keep)
    left, top = (w - side) // 2, (h - side) // 2
    return img.crop((left, top, left + side, top + side))


def to_array(img: Image.Image, size: int) -> np.ndarray:
    """RGB float array in [0, 1], shape (size, size, 3)."""
    return np.asarray(img.resize((size, size), Image.Resampling.BICUBIC), dtype=np.float32) / 255.0


# ---------------------------------------------------------------- colour space (sRGB D65 -> CIE Lab)

_M = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]], dtype=np.float32)
_WHITE = np.array([0.95047, 1.0, 1.08883], dtype=np.float32)


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """rgb in [0,1], any leading shape (..., 3) -> Lab with L in [0,100], a/b roughly [-128,127]."""
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    xyz = lin @ _M.T / _WHITE
    eps = 216 / 24389
    f = np.where(xyz > eps, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    lab = np.empty_like(f)
    lab[..., 0] = 116 * f[..., 1] - 16
    lab[..., 1] = 500 * (f[..., 0] - f[..., 1])
    lab[..., 2] = 200 * (f[..., 1] - f[..., 2])
    return lab


def lab_to_hex(lab: np.ndarray) -> str:
    L, a, b = (float(x) for x in lab)
    fy = (L + 16) / 116
    fx, fz = fy + a / 500, fy - b / 200
    def inv(t: float) -> float:
        return t**3 if t**3 > 216 / 24389 else (116 * t - 16) / (24389 / 27)
    xyz = np.array([inv(fx), inv(fy), inv(fz)]) * _WHITE
    lin = np.linalg.solve(_M, xyz)
    srgb = np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.clip(lin, 0, None) ** (1 / 2.4) - 0.055)
    r, g, b2 = (int(round(min(max(c, 0.0), 1.0) * 255)) for c in srgb)
    return f"#{r:02X}{g:02X}{b2:02X}"
