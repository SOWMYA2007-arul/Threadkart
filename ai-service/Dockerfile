# syntax=docker/dockerfile:1.7
# ThreadKart AI service (FastAPI). Build from ai-service/:
#   docker build -t threadkart-ai ai-service                       # with CLIP + sentence-transformers
#   docker build --build-arg ML=false -t threadkart-ai ai-service  # small image, no neural models
#
# ML=true adds PyTorch (CPU wheels), CLIP and sentence-transformers: ~2 GB image and ~2–3 GB RAM
# at runtime. ML=false still runs everything, with the documented fallbacks: photo search uses the
# hand-engineered fabric descriptor (IMAGE_EMBEDDER=fabric) and the assistant uses keyword retrieval
# (TEXT_EMBEDDER=none). Model weights download on first start into the /models volume.

ARG PYTHON_VERSION=3.13

FROM python:${PYTHON_VERSION}-slim AS build
ARG ML=true
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH
WORKDIR /src
COPY requirements.txt requirements-ml.txt ./
RUN pip install -r requirements.txt \
 && if [ "$ML" = "true" ]; then pip install -r requirements-ml.txt --extra-index-url https://download.pytorch.org/whl/cpu; fi

FROM python:${PYTHON_VERSION}-slim AS runtime
# libgomp: OpenMP runtime used by xgboost / scikit-learn / torch.
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 app && mkdir -p /models && chown app:app /models
COPY --from=build /opt/venv /opt/venv
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    AI_HOST=0.0.0.0 \
    AI_PORT=8000 \
    HF_HOME=/models/huggingface \
    XDG_CACHE_HOME=/models/cache
WORKDIR /app
COPY --chown=app:app core core
COPY --chown=app:app image_search image_search
COPY --chown=app:app shopping_assistant shopping_assistant
COPY --chown=app:app matching matching
COPY --chown=app:app demand_intelligence demand_intelligence
COPY --chown=app:app forecasting forecasting
USER app
EXPOSE 8000
HEALTHCHECK --interval=20s --timeout=5s --start-period=120s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4).status == 200 else 1)"
CMD ["python", "-m", "core.serve"]
