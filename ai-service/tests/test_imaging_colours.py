import io

import pytest
from PIL import Image

from image_search.colours import _hex_to_lab, colour_family, dominant_colours
from image_search.imaging import BadImage, decode

from .conftest import jpeg, solid


def test_decode_rejects_non_images_and_unsupported_formats():
    with pytest.raises(BadImage):
        decode(b"<html>not an image</html>")
    gif = io.BytesIO()
    solid("#ff0000").save(gif, "GIF")
    with pytest.raises(BadImage):
        decode(gif.getvalue())


def test_decode_refuses_decompression_bombs(monkeypatch):
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 10_000)
    with pytest.raises(BadImage):
        decode(jpeg(solid("#123456", 400)))


def test_decode_applies_exif_rotation_and_flattens_transparency():
    img = Image.new("RGB", (300, 100), "#ff0000")
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90° on display
    buf = io.BytesIO()
    img.save(buf, "JPEG", exif=exif)
    assert decode(buf.getvalue()).size == (100, 300)
    png = io.BytesIO()
    Image.new("RGBA", (50, 50), (0, 0, 0, 0)).save(png, "PNG")
    assert decode(png.getvalue()).getpixel((10, 10)) == (255, 255, 255)


@pytest.mark.parametrize(
    ("hex_", "family"),
    [("#FAFAF7", "WHITE"), ("#151515", "BLACK"), ("#A3A6A8", "GREY"), ("#2E3A87", "BLUE"), ("#B0182B", "RED"), ("#D1246E", "PINK"),
     ("#F08A24", "ORANGE"), ("#E0A526", "YELLOW"), ("#B8913B", "GOLD"), ("#2F7A4B", "GREEN"), ("#5E2E86", "PURPLE"), ("#6F4E37", "BROWN"),
     ("#D8C7A6", "BEIGE"), ("#008080", "GREEN"), ("#11677B", "BLUE"), ("#800000", "RED"), ("#F5F5DC", "BEIGE")],
)
def test_colour_families(hex_, family):
    assert colour_family(_hex_to_lab(hex_)) == family


def test_dominant_colours_shares_for_a_two_colour_stripe():
    img = Image.new("RGB", (300, 300), "#2E3A87")
    for x in range(0, 300, 40):
        img.paste((240, 138, 36), (x, 0, x + 12, 300))  # ~30% orange stripes on navy
    cols = dominant_colours(img)
    assert [c.family for c in cols][:2] == ["BLUE", "ORANGE"]
    assert 0.55 < cols[0].share < 0.8
    assert sum(c.share for c in cols) > 0.85  # the rest is blended stripe edges
