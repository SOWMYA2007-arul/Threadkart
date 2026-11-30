DROP INDEX IF EXISTS reviews_pending_idx;
DROP INDEX IF EXISTS returns_status_idx;
DROP INDEX IF EXISTS seller_orders_seller_created_idx;
ALTER TABLE users DROP COLUMN IF EXISTS suspended_reason;
ALTER TABLE seller_verifications DROP COLUMN IF EXISTS file_name, DROP COLUMN IF EXISTS content_type, DROP COLUMN IF EXISTS storage_key;
ALTER TABLE returns DROP CONSTRAINT IF EXISTS returns_refund_chk, DROP COLUMN IF EXISTS refund_amount, DROP COLUMN IF EXISTS resolved_at;
DROP INDEX IF EXISTS products_moderation_idx;
ALTER TABLE products DROP COLUMN IF EXISTS reviewed_at, DROP COLUMN IF EXISTS reviewed_by, DROP COLUMN IF EXISTS submitted_at;
