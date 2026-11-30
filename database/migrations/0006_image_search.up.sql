-- Phase 5: image search.
-- Two embedders share VECTOR(512): CLIP (primary) and the hand-engineered fabric descriptor (baseline/fallback).
-- Their vectors must never be compared, so each model gets its own partial HNSW index; queries filter on
-- model_name, which lets the planner use the matching index.
DROP INDEX IF EXISTS image_embeddings_hnsw;
CREATE INDEX image_embeddings_clip_hnsw ON image_embeddings USING hnsw (embedding vector_cosine_ops) WHERE model_name = 'clip-vit-b-32-laion2b';
CREATE INDEX image_embeddings_fabric_hnsw ON image_embeddings USING hnsw (embedding vector_cosine_ops) WHERE model_name = 'fabric-descriptor-v1';

-- Images the indexer could not fetch or decode; retried with exponential back-off, then skipped.
CREATE TABLE image_embedding_failures (
  product_image_id  UUID         NOT NULL REFERENCES product_images(id) ON DELETE CASCADE,
  model_name        VARCHAR(80)  NOT NULL,
  attempts          INTEGER      NOT NULL DEFAULT 1,
  last_error        TEXT,
  last_attempt_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (product_image_id, model_name)
);
