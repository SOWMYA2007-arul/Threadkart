from .conftest import TOKEN, jpeg, solid

H = {"X-Service-Token": TOKEN}


def test_requires_the_service_token(client):
    assert client.get("/v1/image-search/status").status_code == 401
    assert client.get("/v1/image-search/status", headers={"X-Service-Token": "x" * 40}).status_code == 401
    assert client.get("/health").json() == {"status": "ok"}


def test_status_reports_model_and_index(client, catalogue):
    s = client.get("/v1/image-search/status", headers=H).json()
    assert s["model"] == "fabric-descriptor-v1" and s["kind"] == "fabric" and s["degraded"] is False
    assert s["indexedImages"] == len(catalogue)


def test_rejects_bad_and_oversized_uploads(client, settings):
    r = client.post("/v1/image-search", headers=H, files={"file": ("x.jpg", b"<html>", "image/jpeg")})
    assert r.status_code == 400
    big = b"\xff\xd8" + b"0" * (settings.max_upload_bytes + 10)
    assert client.post("/v1/image-search", headers=H, files={"file": ("x.jpg", big, "image/jpeg")}).status_code == 413


def test_photo_of_a_catalogue_fabric_finds_its_product_first(client, seed_files):
    from PIL import Image

    src = Image.open(seed_files[10]).convert("RGB")
    w, h = src.size
    photo = src.crop((30, 20, w - 25, h - 40)).resize((640, 600))  # re-framed, upscaled, re-compressed
    r = client.post("/v1/image-search", headers=H, files={"file": ("photo.jpg", jpeg(photo, 70), "image/jpeg")})
    assert r.status_code == 200
    body = r.json()
    assert body["results"][0]["productId"] == "prod-5"
    assert len({x["productId"] for x in body["results"]}) == len(body["results"])  # one row per product
    assert body["queryColours"] and {"hex", "share", "family"} <= set(body["queryColours"][0])
    assert body["model"] == "fabric-descriptor-v1"


def test_unrelated_photo_is_flagged_low_confidence(client):
    body = client.post("/v1/image-search", headers=H, files={"file": ("x.jpg", jpeg(solid("#00ff00")), "image/jpeg")}).json()
    assert body["lowConfidence"] is True


def test_every_route_except_health_requires_the_service_token(client):
    """Guards new routes too: the AI service is internal and must never answer an unauthenticated caller."""
    import re

    paths = client.app.openapi()["paths"]
    routes = [(m.upper(), p) for p, ops in paths.items() if p != "/health" for m in ops]
    assert len(routes) >= 10
    for method, template in routes:
        path = re.sub(r"\{[^}]+\}", "00000000-0000-4000-8000-000000000000", template)
        for headers in ({}, {"X-Service-Token": "wrong" * 8}):
            res = client.request(method, path, headers=headers)
            assert res.status_code == 401, f"{method} {template} {headers or 'no token'} -> {res.status_code}"
