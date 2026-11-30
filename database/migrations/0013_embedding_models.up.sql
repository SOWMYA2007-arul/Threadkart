-- Stage C: record which image-embedding models exist, and index the FashionCLIP alternative.
-- Additive only: no existing table, column, index or row is changed.
--
-- * embedding_models: one row per image model whose vectors may be stored in image_embeddings.
--   model_name is the same string as image_embeddings.model_name. There is deliberately NO foreign key
--   from image_embeddings to this table (adding one would re-check every existing embedding row).
-- * A partial HNSW index for FashionCLIP rows, like the per-model indexes added in 0006. Queries filter
--   on model_name, so FashionCLIP searches use only this index and never touch OpenCLIP rows.
--   There are no 'fashion-clip-v1' rows yet, so the index is created empty.

CREATE TABLE embedding_models (
  model_name  VARCHAR(80)   PRIMARY KEY,                -- = image_embeddings.model_name
  family      VARCHAR(40)   NOT NULL CHECK (family IN ('openclip', 'hf-clip', 'descriptor')),
  source      VARCHAR(200)  NOT NULL,                   -- weights id (open_clip spec or Hugging Face repo)
  revision    VARCHAR(80),                              -- exact weights commit; NULL = not recorded yet
  dims        INTEGER       NOT NULL CHECK (dims > 0),  -- vector length (image_embeddings.embedding is VECTOR(512))
  notes       TEXT,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);

INSERT INTO embedding_models (model_name, family, source, revision, dims, notes) VALUES
  ('clip-vit-b-32-laion2b', 'openclip',   'ViT-B-32/laion2b_s34b_b79k',  NULL,                                       512, 'OpenCLIP: production baseline and default (IMAGE_EMBEDDER=clip)'),
  ('fabric-descriptor-v1',  'descriptor', 'hand-engineered colour/texture descriptor', NULL,                        512, 'fallback for OpenCLIP only; no neural network'),
  ('fashion-clip-v1',       'hf-clip',    'patrickjohncyh/fashion-clip', '7e3ba62ce16b379a1ab479346b66f192e76f51b7', 512, 'FashionCLIP: alternative under evaluation, never the default; no fallback')
ON CONFLICT (model_name) DO NOTHING;

CREATE INDEX image_embeddings_fashionclip_v1_hnsw ON image_embeddings USING hnsw (embedding vector_cosine_ops) WHERE model_name = 'fashion-clip-v1';
