"""Optional Gemini wording for sourcing suggestions, checked against the numbers it was given.

Only aggregate numbers that already passed the k-anonymity threshold are sent (no queries, no ids). The
reply is accepted only if every number in it appears in the evidence (or is a rounded percentage of it);
otherwise the template sentence is kept. Results are cached by evidence so re-runs don't spend quota.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re

from pydantic import BaseModel, Field

from shopping_assistant.llm import LLMUnavailable

from .opportunities import Opportunity

log = logging.getLogger("ai.demand.summary")

SYSTEM = """You write one or two short sentences for a marketplace admin, suggesting a sourcing action.
Use ONLY the numbers in EVIDENCE; do not invent numbers, prices, brands, sellers or dates. Do not mention
individual shoppers. Plain English, no markdown, under 280 characters. KIND explains the action:
SOURCE_NEW = find sellers for it; RESTOCK = ask sellers to restock; EXPAND_RANGE = add more listings;
IMPROVE_LISTINGS = improve existing listings (price, photos, minimum order)."""


class LlmSummary(BaseModel):
    text: str = Field(description="One or two sentences")


def allowed_numbers(e: dict) -> set[str]:
    nums: set[str] = set()

    def add(v):
        if isinstance(v, bool) or v is None:
            return
        if isinstance(v, int | float):
            nums.add(str(int(round(v))))
            nums.add(str(abs(int(round(v)))))
            if isinstance(v, float):
                nums.add(f"{v:.1f}".rstrip("0").rstrip("."))
        elif isinstance(v, list):
            for x in v:
                add(x)

    for v in e.values():
        add(v)
    return nums


def grounded(text: str, e: dict) -> bool:
    if not text or len(text) > 320 or "₹" in text or re.search(r"https?://|www\.", text):
        return False
    allowed = allowed_numbers(e)
    return all(n in allowed for n in re.findall(r"\d+(?:\.\d+)?", text.replace(",", "")))


class Summariser:
    def __init__(self, llm, max_per_run: int = 8):
        self.llm = llm
        self.max_per_run = max_per_run
        self._cache: dict[str, str] = {}
        self.rejected = 0

    @property
    def model(self) -> str | None:
        return getattr(self.llm, "model", None)

    def apply(self, opps: list[Opportunity], labels: dict[int, str]) -> None:
        if self.llm is None:
            return
        for o in opps[: self.max_per_run]:
            payload = {"KIND": o.kind, "DEMAND_GROUP": labels.get(o.cluster_id, ""), "EVIDENCE": o.evidence}
            h = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
            text = self._cache.get(h)
            if text is None:
                try:
                    raw = self.llm.generate_json(SYSTEM, payload, LlmSummary, temperature=0.2, max_tokens=200)
                    text = LlmSummary.model_validate_json(raw).text.strip()
                except (LLMUnavailable, ValueError) as err:
                    log.info("summary not generated: %s", err)
                    return  # quota or outage: keep templates for the rest of this run
                if not grounded(text, o.evidence):
                    self.rejected += 1
                    log.info("summary rejected (numbers not in evidence): %r", text[:120])
                    text = ""
                self._cache[h] = text
            if text:
                o.summary, o.summary_source = text, "LLM"
