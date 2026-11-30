-- Undo 0013: removes only the two objects 0013 created.
-- Embedding rows in image_embeddings (OpenCLIP, fabric or FashionCLIP) are NOT deleted. Without the index,
-- FashionCLIP searches still work but scan its rows sequentially.
DROP INDEX IF EXISTS image_embeddings_fashionclip_v1_hnsw;
DROP TABLE IF EXISTS embedding_models;
