"""Fetch catalogue images for indexing, defensively.

Image URLs come from our own database, but a compromised or buggy row must not turn the indexer into
an SSRF tool. Rules:
* Relative URLs (/media/...) are resolved against MEDIA_BASE_URL (the Node API that serves them).
* Absolute URLs must be https and on an allow-listed host (default: res.cloudinary.com).
* No redirects, 10 s timeout, 10 MB cap, image content types only.
"""

from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urljoin, urlsplit

import httpx

MAX_BYTES = 10 * 1024 * 1024


class FetchError(Exception):
    pass


class MediaUnreachable(FetchError):
    """The media server (usually the Node API) isn't answering at all. Not the image's fault: retry later."""


_SEED_NAME = re.compile(r"^/media/seed/([A-Za-z0-9._-]+\.(?:jpe?g|png|webp))(?:\?.*)?$")


class ImageFetcher:
    def __init__(self, media_base_url: str, allowed_hosts: set[str], client: httpx.Client | None = None, seed_dirs: list[Path] | None = None):
        self.base = media_base_url.rstrip("/") + "/"
        self.allowed = allowed_hosts
        self.client = client or httpx.Client(timeout=10.0, follow_redirects=False, headers={"User-Agent": "ThreadKart-Indexer/1"})
        # Sample images live in the repo: read them from disk (no network, works whatever starts first).
        self.seed_dirs = [d for d in (seed_dirs or []) if d.is_dir()]

    def local_seed(self, url: str) -> bytes | None:
        m = _SEED_NAME.match(url)
        if not m:
            return None
        for d in self.seed_dirs:  # photos/ first (real photos override the illustrations), then images/
            p = d / m.group(1)
            if p.is_file() and p.stat().st_size <= MAX_BYTES:
                return p.read_bytes()
        return None

    def resolve(self, url: str) -> str:
        if url.startswith("/") and not url.startswith("//"):
            if not url.startswith("/media/"):
                raise FetchError(f"Refusing non-media path {url!r}")
            return urljoin(self.base, url.lstrip("/"))
        parts = urlsplit(url)
        if parts.scheme != "https" or (parts.hostname or "").lower() not in self.allowed or parts.username or parts.port not in (None, 443):
            raise FetchError(f"Refusing to fetch {parts.scheme}://{parts.hostname}: not an allowed image host")
        return url

    def get(self, url: str) -> bytes:
        local = self.local_seed(url)
        if local is not None:
            return local
        target = self.resolve(url)
        try:
            with self.client.stream("GET", target) as r:
                if r.status_code != 200:
                    raise FetchError(f"HTTP {r.status_code} for {target}")
                ctype = r.headers.get("content-type", "").split(";")[0].strip().lower()
                if not ctype.startswith("image/"):
                    raise FetchError(f"Not an image ({ctype or 'no content-type'})")
                chunks, total = [], 0
                for chunk in r.iter_bytes():
                    total += len(chunk)
                    if total > MAX_BYTES:
                        raise FetchError("Image larger than 10 MB")
                    chunks.append(chunk)
                return b"".join(chunks)
        except (httpx.ConnectError, httpx.ConnectTimeout) as err:
            raise MediaUnreachable(f"{type(err).__name__} fetching {target}") from err
        except httpx.HTTPError as err:
            raise FetchError(f"{type(err).__name__} fetching {target}") from err
