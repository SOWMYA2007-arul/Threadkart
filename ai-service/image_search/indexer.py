"""Keeps image embeddings in sync with product_images.

Pull-based on purpose: every INDEX_INTERVAL_SECONDS the indexer asks "which images have no embedding
for the active model?" and embeds them. No message queue, no lost events: if the service was down
when a seller uploaded a photo, it is picked up on the next pass. Deleted images disappear through
ON DELETE CASCADE (pgvector) or pruning (memory index).
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass

from .colours import dominant_colours
from .embedders import Embedder
from .fetch import FetchError, ImageFetcher, MediaUnreachable
from .imaging import BadImage, decode
from .store import VectorIndex

log = logging.getLogger("ai.image_search.indexer")


@dataclass
class IndexStats:
    indexed: int = 0
    failed: int = 0
    last_run_at: float | None = None
    last_error: str | None = None
    running: bool = False


class Indexer:
    def __init__(self, index: VectorIndex, embedder: Embedder, fetcher: ImageFetcher, batch_size: int = 32):
        self.index = index
        self.embedder = embedder
        self.fetcher = fetcher
        self.batch_size = batch_size
        self.stats = IndexStats()
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def run_once(self, max_batches: int = 1000) -> int:
        """Index everything pending (in batches). Returns the number of images embedded."""
        if not self._lock.acquire(blocking=False):
            return 0  # a pass is already running
        done = 0
        try:
            self.stats.running = True
            for _ in range(max_batches):
                rows = self.index.pending(self.batch_size)
                if not rows:
                    break
                ok, images = [], []
                unreachable = False
                for row in rows:
                    try:
                        images.append(decode(self.fetcher.get(row.url)))
                        ok.append(row)
                    except MediaUnreachable as err:
                        # The API serving the images is down (e.g. started after this service). Don't count
                        # it against the images: stop this pass and try again on the next one.
                        self.stats.last_error = f"waiting for the media server: {err}"
                        log.warning("media server not reachable yet; indexing will retry: %s", err)
                        unreachable = True
                        break
                    except (FetchError, BadImage) as err:
                        self.stats.failed += 1
                        self.stats.last_error = str(err)
                        log.warning("could not index image %s: %s", row.image_id, err)
                        self.index.mark_failed(row.image_id, str(err))
                if ok:
                    vecs = self.embedder.embed(images)
                    self.index.upsert([(r, v, [c.as_dict() for c in dominant_colours(im)]) for r, v, im in zip(ok, vecs, images, strict=True)])
                    done += len(ok)
                    self.stats.indexed += len(ok)
                if unreachable:
                    break
            self.stats.last_run_at = time.time()
            if done:
                log.info("indexed %d image(s) with %s", done, self.embedder.name)
            return done
        finally:
            self.stats.running = False
            self._lock.release()

    def start(self, interval: float) -> None:
        if interval <= 0:
            return

        def loop() -> None:
            while not self._stop.is_set():
                try:
                    self.run_once()
                except Exception as err:  # keep the loop alive (e.g. database briefly unavailable)
                    self.stats.last_error = f"{type(err).__name__}: {err}"
                    log.exception("indexing pass failed")
                self._stop.wait(interval)

        self._thread = threading.Thread(target=loop, name="image-indexer", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
