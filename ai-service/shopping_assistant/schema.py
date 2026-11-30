"""Data contracts for the shopping assistant. The enums come from vocab.json, which is exported from the
TypeScript shared package (`npm run export-vocab`), so the LLM can only produce values the catalogue knows."""

from __future__ import annotations

import json
from enum import StrEnum
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

VOCAB = json.loads((Path(__file__).with_name("vocab.json")).read_text(encoding="utf-8"))
POLICY: dict[str, int] = VOCAB["policy"]

Material = StrEnum("Material", {v: v for v in VOCAB["materials"]})
Pattern = StrEnum("Pattern", {v: v for v in VOCAB["patterns"]})
Colour = StrEnum("Colour", {v: v for v in VOCAB["colourFamilies"]})
Usage = StrEnum("Usage", {v: v for v in VOCAB["usageTags"]})
Occasion = StrEnum("Occasion", {v: v for v in VOCAB["occasionTags"]})

Intent = Literal["search", "knowledge", "greeting", "off_topic"]
Sort = Literal["relevance", "popular", "newest", "price_asc", "price_desc"]


class Filters(BaseModel):
    """What the shopper asked for. Every field maps to a catalogue search parameter."""

    # Enum values are stored as plain strings; assignments are validated (the rule parser fills fields one by one).
    model_config = ConfigDict(use_enum_values=True, validate_assignment=True)

    materials: list[Material] = Field(default_factory=list, description="Main fibre(s) asked for")
    patterns: list[Pattern] = Field(default_factory=list)
    colours: list[Colour] = Field(default_factory=list, description="Colour families; shades map to families (maroon→RED, navy→BLUE, teal→GREEN)")
    usage: list[Usage] = Field(default_factory=list, description="What will be made: garment or home use")
    occasions: list[Occasion] = Field(default_factory=list)
    priceMin: float | None = Field(None, ge=0, description="Rupees per unit (per metre for fabric)")
    priceMax: float | None = Field(None, ge=0, description="Rupees per unit (per metre for fabric)")
    gsmMin: int | None = Field(None, ge=0, le=1500)
    gsmMax: int | None = Field(None, ge=0, le=1500)
    quantity: float | None = Field(None, gt=0, description="Metres/units the shopper needs")
    wholesale: bool = Field(False, description="Bulk / wholesale buying")
    sort: Sort | None = None
    keywords: list[str] = Field(default_factory=list, description="Specific fabric or craft names to text-search (e.g. chanderi, cambric, ikat)")

    @field_validator("keywords")
    @classmethod
    def _clean_keywords(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for k in v:
            k = "".join(ch for ch in k.lower() if ch.isalnum() or ch in " -").strip()[:40]
            if k and k not in out:
                out.append(k)
        return out[:5]

    def is_empty(self) -> bool:
        return self == Filters()


class Understanding(BaseModel):
    intent: Intent
    filters: Filters = Field(default_factory=Filters)


class Turn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


class UnderstandRequest(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    previous: Filters | None = None
    previousPrices: list[float] = Field(default_factory=list, max_length=50)


class ProductFact(BaseModel):
    """Catalogue facts the answer may use. Built by the Node API from the database, never by the model."""

    ref: str = Field(pattern=r"^P\d{1,2}$")
    name: str = Field(max_length=200)
    material: str
    pattern: str
    colours: list[str] = Field(default_factory=list, max_length=20)
    gsm: int | None = None
    widthInches: float | None = None
    priceFrom: float
    priceUnit: str
    inStock: bool
    wholesale: bool = False
    swatch: bool = False
    rating: float | None = None
    bestFor: list[str] = Field(default_factory=list, max_length=12)
    seller: str = Field(max_length=200)
    description: str = Field("", max_length=600)


class AnswerRequest(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    history: list[Turn] = Field(default_factory=list, max_length=12)
    understanding: Understanding
    products: list[ProductFact] = Field(default_factory=list, max_length=12)
    relaxed: list[str] = Field(default_factory=list, description="Filters the API dropped because nothing matched exactly")
    total: int = 0


class Answer(BaseModel):
    text: str
    recommended: list[str] = Field(default_factory=list, description="Product refs (P1…) in recommendation order")
    followUps: list[str] = Field(default_factory=list, max_length=3)


# ---------------------------------------------------------------------------- LLM response schemas
# Gemini's response schema supports types, enums and nullability but not every JSON-Schema keyword
# (e.g. exclusiveMinimum), so the model is asked for these plain shapes; the strict models above then
# validate the values.


class LlmFilters(BaseModel):
    materials: list[Material] = Field(default_factory=list)
    patterns: list[Pattern] = Field(default_factory=list)
    colours: list[Colour] = Field(default_factory=list)
    usage: list[Usage] = Field(default_factory=list)
    occasions: list[Occasion] = Field(default_factory=list)
    priceMin: float | None = None
    priceMax: float | None = None
    gsmMin: int | None = None
    gsmMax: int | None = None
    quantity: float | None = None
    wholesale: bool = False
    sort: Sort | None = None
    keywords: list[str] = Field(default_factory=list)


class LlmUnderstanding(BaseModel):
    intent: Intent
    filters: LlmFilters = Field(default_factory=LlmFilters)


class LlmAnswer(BaseModel):
    text: str
    recommended: list[str] = Field(default_factory=list)
    followUps: list[str] = Field(default_factory=list)
