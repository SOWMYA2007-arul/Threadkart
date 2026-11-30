DROP TABLE IF EXISTS image_embedding_failures;
DROP INDEX IF EXISTS image_embeddings_fabric_hnsw;
DROP INDEX IF EXISTS image_embeddings_clip_hnsw;
CREATE INDEX image_embeddings_hnsw ON image_embeddings USING hnsw (embedding vector_cosine_ops);
