-- 0005: seller & admin operations.

-- Moderation bookkeeping on products.
ALTER TABLE products
  ADD COLUMN submitted_at TIMESTAMPTZ,
  ADD COLUMN reviewed_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN reviewed_at  TIMESTAMPTZ;
CREATE INDEX products_moderation_idx ON products (submitted_at) WHERE status = 'PENDING_REVIEW';

-- Seller decisions on return requests.
ALTER TABLE returns
  ADD COLUMN resolved_at   TIMESTAMPTZ,
  ADD COLUMN refund_amount NUMERIC(12,2),
  ADD CONSTRAINT returns_refund_chk CHECK (refund_amount IS NULL OR refund_amount >= 0);

-- Verification documents live in private storage; keep what's needed to serve them.
ALTER TABLE seller_verifications
  ADD COLUMN storage_key  TEXT,
  ADD COLUMN content_type VARCHAR(60),
  ADD COLUMN file_name    VARCHAR(200);

-- Suspensions are recorded with a reason (also written to the audit log).
ALTER TABLE users ADD COLUMN suspended_reason TEXT;

-- Seller dashboards query by seller and status/date.
CREATE INDEX seller_orders_seller_created_idx ON seller_orders (seller_id, created_at DESC);
CREATE INDEX returns_status_idx ON returns (status, created_at DESC);
CREATE INDEX reviews_pending_idx ON reviews (created_at) WHERE status = 'PENDING';
