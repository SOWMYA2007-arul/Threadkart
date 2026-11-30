import httpx
import numpy as np
import pytest

from image_search.fetch import MAX_BYTES, FetchError, ImageFetcher, MediaUnreachable
from image_search.store import Hit, ImageRow, MemoryIndex, group_by_product

from .conftest import FileFetcher


def fetcher(handler) -> ImageFetcher:
    return ImageFetcher("http://api.internal:4000", {"res.cloudinary.com"}, httpx.Client(transport=httpx.MockTransport(handler)))


@pytest.mark.parametrize(
    "url",
    ["http://res.cloudinary.com/x.jpg", "https://evil.example/x.jpg", "https://res.cloudinary.com:8443/x.jpg", "https://user@res.cloudinary.com/x.jpg",
     "/api/v1/admin/users", "//evil.example/x.jpg", "file:///etc/passwd", "https://169.254.169.254/latest/meta-data"],
)
def test_refuses_urls_outside_media_and_the_allow_list(url):
    with pytest.raises(FetchError):
        fetcher(lambda r: httpx.Response(200)).resolve(url)


def test_resolves_relative_media_against_the_api_and_checks_responses():
    seen = []

    def handler(req: httpx.Request):
        seen.append(str(req.url))
        if req.url.path.endswith("big.jpg"):
            return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=b"x" * (MAX_BYTES + 1))
        if req.url.path.endswith("page.jpg"):
            return httpx.Response(200, headers={"content-type": "text/html"}, content=b"<html>")
        if req.url.path.endswith("moved.jpg"):
            return httpx.Response(302, headers={"location": "http://169.254.169.254/"})
        return httpx.Response(200, headers={"content-type": "image/jpeg"}, content=b"jpegbytes")

    f = fetcher(handler)
    assert f.get("/media/seed/a.jpg") == b"jpegbytes"
    assert seen[0] == "http://api.internal:4000/media/seed/a.jpg"
    assert f.get("https://res.cloudinary.com/demo/image/upload/a.jpg") == b"jpegbytes"
    for bad in ("/media/big.jpg", "/media/page.jpg", "/media/moved.jpg"):
        with pytest.raises(FetchError):
            f.get(bad)


def test_memory_index_search_prune_and_backoff():
    rows = [ImageRow("a", "p1", "/media/seed/a"), ImageRow("b", "p1", "/media/seed/b"), ImageRow("c", "p2", "/media/seed/c")]
    current = list(rows)
    idx = MemoryIndex("m", lambda: list(current), dim=3)
    assert [r.image_id for r in idx.pending(10)] == ["a", "b", "c"]
    v = np.eye(3, dtype=np.float32)
    idx.upsert([(rows[0], v[0], []), (rows[1], v[1], [])])
    idx.mark_failed("c", "boom")
    assert idx.pending(10) == []  # c is backing off
    hits = idx.search(np.array([0.9, 0.1, 0], dtype=np.float32), 5)
    assert [h.image_id for h in hits] == ["a", "b"]
    current.remove(rows[0])  # image deleted from the catalogue
    idx.pending(10)
    assert idx.count() == 1 and [h.image_id for h in idx.search(v[0], 5)] == ["b"]


def test_group_by_product_keeps_the_best_photo_per_product():
    hits = [Hit("a", "p1", 0.9), Hit("b", "p2", 0.8), Hit("c", "p1", 0.95), Hit("d", "p3", 0.1)]
    assert [(h.product_id, h.image_id) for h in group_by_product(hits, 2)] == [("p1", "c"), ("p2", "b")]


def test_indexer_records_failures_without_stopping(deps, catalogue):
    broken = ImageRow("img-x", "prod-x", "/media/seed/does-not-exist.jpg")
    catalogue.append(broken)
    assert deps.indexer.run_once() == 0
    assert deps.indexer.stats.failed == 1
    assert deps.index.count() == len(catalogue) - 1
    assert deps.indexer.run_once() == 0  # backing off, not retried immediately
    assert isinstance(deps.indexer.fetcher, FileFetcher)


def test_indexer_waits_for_the_media_server_instead_of_giving_up(deps, catalogue):
    """The AI service often starts before the API: those images must be retried, not marked broken."""
    real = deps.indexer.fetcher
    before = deps.index.count()
    catalogue.extend([ImageRow(f"new-{i}", f"prod-new-{i}", catalogue[i].url) for i in range(3)])  # e.g. after a re-seed

    class Down:
        def get(self, url):
            raise MediaUnreachable(f"ConnectError fetching {url}")

    deps.indexer.fetcher = Down()
    assert deps.indexer.run_once() == 0
    assert deps.indexer.stats.failed == 0
    assert "waiting for the media server" in (deps.indexer.stats.last_error or "")
    deps.indexer.fetcher = real  # the API is up now: everything indexes straight away
    assert deps.indexer.run_once() == 3
    assert deps.index.count() == before + 3


def test_sample_images_are_read_from_disk_without_any_network(tmp_path):
    (tmp_path / "photos").mkdir()
    (tmp_path / "images").mkdir()
    (tmp_path / "images" / "kurti-blue.jpg").write_bytes(b"illustration")
    (tmp_path / "photos" / "saree-red.jpg").write_bytes(b"real photo")
    (tmp_path / "images" / "saree-red.jpg").write_bytes(b"illustration")

    def no_network(request):
        raise AssertionError(f"tried the network for {request.url}")

    f = ImageFetcher("http://127.0.0.1:9", set(), client=httpx.Client(transport=httpx.MockTransport(no_network)), seed_dirs=[tmp_path / "photos", tmp_path / "images"])
    assert f.get("/media/seed/kurti-blue.jpg?v=abc123") == b"illustration"
    assert f.get("/media/seed/saree-red.jpg") == b"real photo"  # a real photo wins over the illustration
    for bad in ["/media/seed/../secrets.jpg", "/media/seed/%2e%2e/x.jpg", "/media/other/kurti-blue.jpg"]:
        assert f.local_seed(bad) is None
