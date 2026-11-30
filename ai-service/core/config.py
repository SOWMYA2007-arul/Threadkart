"""Settings for the AI service, read from the repository-root .env (shared with the backend) and the environment."""

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT / ".env", env_file_encoding="utf-8", extra="ignore")

    node_env: Literal["development", "test", "production"] = Field("development", alias="NODE_ENV")
    database_url: str = Field(..., alias="DATABASE_URL")
    ai_service_token: str = Field(..., alias="AI_SERVICE_TOKEN", min_length=32)
    ai_host: str = Field("127.0.0.1", alias="AI_HOST")
    ai_port: int = Field(8000, alias="AI_PORT")
    log_level: str = Field("info", alias="LOG_LEVEL")

    # ---- image search
    # clip = OpenCLIP (production default); fabric = descriptor; fashion-clip = opt-in alternative
    image_embedder: Literal["clip", "fabric", "fashion-clip"] = Field("clip", alias="IMAGE_EMBEDDER")
    image_embedder_fallback: bool = Field(True, alias="IMAGE_EMBEDDER_FALLBACK")
    # "<open_clip architecture>/<pretrained tag>", e.g. ViT-B-32/laion2b_s34b_b79k
    image_embed_model: str = Field("ViT-B-32/laion2b_s34b_b79k", alias="IMAGE_EMBED_MODEL")
    # Option 2B photo + text search: query = normalise(image + w * text). 0 = text never moves the vector.
    image_text_weight: float = Field(1.0, alias="IMAGE_TEXT_WEIGHT", ge=0, le=3)
    vector_store: Literal["pgvector", "memory"] = Field("pgvector", alias="VECTOR_STORE")
    media_base_url: str = Field("http://localhost:4000", alias="MEDIA_BASE_URL")
    # Sample-catalogue images (/media/seed/...) are read straight from these folders when present, so
    # indexing doesn't depend on the API being reachable. Empty = <repo>/database/seeds/{photos,images}.
    seed_media_dirs: str = Field("", alias="SEED_MEDIA_DIRS")
    image_fetch_allowed_hosts: str = Field("res.cloudinary.com", alias="IMAGE_FETCH_ALLOWED_HOSTS")
    index_interval_seconds: float = Field(30.0, alias="INDEX_INTERVAL_SECONDS", ge=0)
    index_batch_size: int = Field(32, alias="INDEX_BATCH_SIZE", ge=1, le=256)
    max_upload_bytes: int = Field(8 * 1024 * 1024, alias="AI_MAX_UPLOAD_BYTES")
    # false = on start, do NOT clear earlier indexing failures and do NOT run the background indexer
    # (nothing is written to image_embeddings until you run `python -m image_search.index_cli run`).
    index_on_start: bool = Field(True, alias="INDEX_ON_START")
    # FashionCLIP (used only when IMAGE_EMBEDDER=fashion-clip or by index_cli --model fashion-clip)
    fashion_clip_model: str = Field("patrickjohncyh/fashion-clip", alias="FASHION_CLIP_MODEL")
    fashion_clip_revision: str = Field("", alias="FASHION_CLIP_REVISION")  # optional pinned commit
    # Stored vectors product matching reads. Empty = same as search, except FashionCLIP -> OpenCLIP baseline.
    matching_image_model: str = Field("", alias="MATCHING_IMAGE_MODEL")

    # ---- shopping assistant
    llm_provider: Literal["gemini", "none"] = Field("gemini", alias="LLM_PROVIDER")
    gemini_api_key: str = Field("", alias="GEMINI_API_KEY")
    gemini_model: str = Field("", alias="GEMINI_MODEL")
    gemini_base_url: str = Field("", alias="GEMINI_BASE_URL")  # tests point the SDK at a local stub
    llm_timeout_seconds: float = Field(12.0, alias="LLM_TIMEOUT_SECONDS", gt=0, le=60)
    # hybrid: rules first, LLM only when the rules don't understand every word; llm: always; rules: never
    assistant_extractor: Literal["hybrid", "llm", "rules"] = Field("hybrid", alias="ASSISTANT_EXTRACTOR")
    text_embedder: Literal["sentence-transformers", "none"] = Field("sentence-transformers", alias="TEXT_EMBEDDER")
    text_embed_model: str = Field("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2", alias="TEXT_EMBED_MODEL")

    # Phase 8: demand intelligence (DEMAND_MIN_USERS must match the API's value; both read the same .env)
    demand_min_users: int = Field(5, alias="DEMAND_MIN_USERS", ge=3, le=100)
    demand_window_weeks: int = Field(4, alias="DEMAND_WINDOW_WEEKS", ge=1, le=26)
    demand_interval_minutes: float = Field(60.0, alias="DEMAND_INTERVAL_MINUTES", ge=0)
    demand_timezone: str = Field("Asia/Kolkata", alias="DEMAND_TIMEZONE")

    # Phase 9: forecasting
    forecast_horizon_weeks: int = Field(8, alias="FORECAST_HORIZON_WEEKS", ge=1, le=26)
    forecast_data: Literal["auto", "orders", "synthetic"] = Field("auto", alias="FORECAST_DATA")
    forecast_min_real_weeks: int = Field(26, alias="FORECAST_MIN_REAL_WEEKS", ge=8)
    forecast_interval_hours: float = Field(24.0, alias="FORECAST_INTERVAL_HOURS", ge=0)
    forecast_model: Literal["auto", "moving_average", "seasonal_naive", "naive", "ridge", "xgboost"] = Field("auto", alias="FORECAST_MODEL")

    @field_validator("ai_service_token")
    @classmethod
    def _no_placeholder(cls, v: str) -> str:
        if v.startswith("replace-with"):
            raise ValueError("AI_SERVICE_TOKEN still has the .env.example placeholder; generate a random value")
        return v

    @property
    def allowed_hosts(self) -> set[str]:
        return {h.strip().lower() for h in self.image_fetch_allowed_hosts.split(",") if h.strip()}

    @property
    def is_prod(self) -> bool:
        return self.node_env == "production"


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
