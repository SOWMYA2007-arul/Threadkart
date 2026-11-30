"""Assistant orchestration inside the AI service: understanding, guide retrieval, grounded answers, fallbacks."""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field

from .basic import basic_answer
from .grounding import check, is_safe
from .kb import Guide, KnowledgeBase
from .llm import LLM, LLMUnavailable
from .rules import understand as rules_understand
from .schema import Answer, AnswerRequest, Understanding, UnderstandRequest
from .semantic import ProductTextIndex

log = logging.getLogger("ai.assistant")

_EMAIL = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.]+\b")
_PHONE = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)")
_LONG_DIGITS = re.compile(r"\b\d{6,}\b")  # PIN codes, order/account numbers


def cited(sources: list[dict], text: str) -> list[dict]:
    """Only show guides the reply actually cites."""
    return [s for s in sources if f"[{s['ref']}]" in text]


def excerpt(text: str, limit: int = 320) -> str:
    plain = re.sub(r"\*\*|^- ", "", text, flags=re.M).replace("\n", " ")
    return plain if len(plain) <= limit else plain[: plain.rfind(" ", 0, limit)] + "…"


def redact(text: str) -> str:
    """No personal data goes to the LLM provider (free-tier content may be used to improve Google's products)."""
    return _LONG_DIGITS.sub("[number]", _PHONE.sub("[phone]", _EMAIL.sub("[email]", text)))


class TTLCache:
    def __init__(self, size: int = 256, ttl: float = 600):
        self.size, self.ttl = size, ttl
        self._d: OrderedDict[str, tuple[float, object]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str):
        with self._lock:
            hit = self._d.get(key)
            if not hit or time.monotonic() - hit[0] > self.ttl:
                return None
            self._d.move_to_end(key)
            return hit[1]

    def put(self, key: str, value) -> None:
        with self._lock:
            self._d[key] = (time.monotonic(), value)
            self._d.move_to_end(key)
            while len(self._d) > self.size:
                self._d.popitem(last=False)


@dataclass
class Stats:
    understand: int = 0
    understandLlm: int = 0
    answers: int = 0
    answersLlm: int = 0
    llmFallbacks: int = 0
    groundingRejections: int = 0
    cacheHits: int = 0
    lastFallbackReason: str | None = None
    extra: dict = field(default_factory=dict)


class Assistant:
    def __init__(self, extractor: str, llm: LLM | None, llm_reason: str | None, kb: KnowledgeBase, semantic: ProductTextIndex | None, semantic_reason: str | None):
        self.extractor = extractor
        self.llm = llm
        self.llm_reason = llm_reason
        self.kb = kb
        self.semantic = semantic
        self.semantic_reason = semantic_reason
        self.stats = Stats()
        self._cache = TTLCache()

    # ------------------------------------------------------------------ understanding
    def understand(self, req: UnderstandRequest) -> dict:
        self.stats.understand += 1
        req = req.model_copy(update={"message": redact(req.message)})
        rules, leftovers = rules_understand(req.message, req.previous, req.previousPrices)
        used = "rules"
        u: Understanding = rules
        want_llm = self.llm is not None and (
            self.extractor == "llm" or (self.extractor == "hybrid" and (leftovers or len(req.message.split()) > 14 or rules.intent == "off_topic"))
        )
        if want_llm:
            key = "u:" + json.dumps([req.message.lower(), req.previous.model_dump() if req.previous else None, req.previousPrices[:20]], sort_keys=True)
            cached = self._cache.get(key)
            if cached is not None:
                self.stats.cacheHits += 1
                u, used = cached, "llm"
            else:
                try:
                    u = self.llm.understand(req)  # type: ignore[union-attr]
                    used = "llm"
                    self.stats.understandLlm += 1
                    self._cache.put(key, u)
                except LLMUnavailable as err:
                    self._fallback(str(err))
        semantic: list[dict] = []
        if u.intent == "search" and self.semantic is not None:
            try:
                semantic = [{"productId": pid, "score": round(s, 4)} for pid, s in self.semantic.search(req.message, 30)]
            except Exception as err:  # never let the optional channel break the request
                log.warning("semantic search failed: %s", err)
        return {"understanding": u.model_dump(), "extractor": used, "unrecognised": leftovers, "semantic": semantic}

    # ------------------------------------------------------------------ answer
    def guides_for(self, req: AnswerRequest) -> list[tuple[str, Guide]]:
        intent = req.understanding.intent
        if intent == "knowledge":
            hits = self.kb.search(req.message, k=3)
        elif intent == "search":
            hits = [h for h in self.kb.search(req.message, k=1) if h[1] >= 6.0]  # e.g. "for humid weather" → summer guide
        else:
            hits = []
        return [(f"K{i + 1}", g) for i, (g, _) in enumerate(hits)]

    def answer(self, req: AnswerRequest) -> dict:
        self.stats.answers += 1
        req = req.model_copy(update={"message": redact(req.message), "history": [t.model_copy(update={"content": redact(t.content)}) for t in req.history]})
        guides = self.guides_for(req)
        sources = [{"ref": ref, "title": g.title, "slug": g.slug, "excerpt": excerpt(g.text)} for ref, g in guides]
        intent = req.understanding.intent
        notice = None
        if self.llm is not None and intent in ("search", "knowledge"):
            key = "a:" + json.dumps([req.message.lower(), req.understanding.model_dump(), [p.model_dump() for p in req.products], req.relaxed, [r for r, _ in guides]], sort_keys=True, default=str)
            cached = self._cache.get(key)
            if cached is not None:
                self.stats.cacheHits += 1
                return {**cached, "sources": cited(sources, cached["text"])}
            try:
                raw = self.llm.answer(req, [{"ref": r, "title": g.title, "text": g.text} for r, g in guides])
                ans, violations = check(raw, req, {r for r, _ in guides})
                if violations:
                    log.warning("answer grounding issues: %s", violations)
                if is_safe(violations) and ans.text:
                    self.stats.answersLlm += 1
                    out = {"text": ans.text, "recommended": ans.recommended or [p.ref for p in req.products[:3]], "followUps": ans.followUps, "mode": "ai", "model": self.llm.model}
                    self._cache.put(key, out)
                    return {**out, "sources": cited(sources, ans.text)}
                self.stats.groundingRejections += 1
                notice = "grounding"
            except LLMUnavailable as err:
                self._fallback(str(err))
                notice = "llm_unavailable"
        elif self.llm is None and intent in ("search", "knowledge"):
            notice = "llm_disabled"
        b: Answer = basic_answer(req, guides)
        return {"text": b.text, "recommended": b.recommended, "followUps": b.followUps, "mode": "basic", "notice": notice, "sources": cited(sources, b.text)}

    def _fallback(self, reason: str) -> None:
        self.stats.llmFallbacks += 1
        self.stats.lastFallbackReason = reason
        log.warning("LLM fallback: %s", reason)

    # ------------------------------------------------------------------ background
    def start_semantic_sync(self, interval: float) -> threading.Event:
        stop = threading.Event()
        if self.semantic is None or interval <= 0:
            return stop

        def loop() -> None:
            while not stop.is_set():
                try:
                    self.semantic.sync()  # type: ignore[union-attr]
                except Exception:
                    log.exception("semantic sync failed")
                stop.wait(interval)

        threading.Thread(target=loop, name="text-indexer", daemon=True).start()
        return stop
