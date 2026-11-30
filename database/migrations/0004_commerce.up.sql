-- 0004: commerce (cart, swatches, checkout, payments, invoices, reviews).

-- Swatches: a small cut sample of a variant, sold at a flat price, quantity 1.
-- NULL = this variant does not offer swatches.
ALTER TABLE product_variants
  ADD COLUMN swatch_price NUMERIC(12,2),
  ADD CONSTRAINT variants_swatch_price_chk CHECK (swatch_price IS NULL OR swatch_price > 0);

ALTER TABLE cart_items
  ADD COLUMN is_swatch BOOLEAN NOT NULL DEFAULT false,
  DROP CONSTRAINT cart_items_unique,
  ADD CONSTRAINT cart_items_unique UNIQUE (cart_id, variant_id, is_swatch),
  ADD CONSTRAINT cart_items_swatch_qty_chk CHECK (NOT is_swatch OR quantity = 1);

ALTER TABLE order_items
  ADD COLUMN is_swatch BOOLEAN NOT NULL DEFAULT false;

-- Human-friendly, gap-tolerant numbering.
CREATE SEQUENCE order_number_seq START 1001;
CREATE SEQUENCE invoice_number_seq START 1;

ALTER TABLE orders
  -- Stock is reserved at checkout and released if payment doesn't complete by this time.
  ADD COLUMN reservation_expires_at TIMESTAMPTZ,
  -- Same key from the same user returns the same order (double-click / retry safe).
  ADD COLUMN idempotency_key VARCHAR(64),
  ADD COLUMN confirmed_at TIMESTAMPTZ,
  ADD COLUMN cancelled_at TIMESTAMPTZ,
  ADD COLUMN cancel_reason TEXT,
  ADD CONSTRAINT orders_idempotency_unique UNIQUE (user_id, idempotency_key);
CREATE INDEX orders_pending_expiry_idx ON orders (reservation_expires_at) WHERE status = 'PENDING';

ALTER TABLE seller_orders
  ADD COLUMN discount_total NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN invoice_number VARCHAR(30) UNIQUE,
  ADD COLUMN invoiced_at TIMESTAMPTZ,
  ADD CONSTRAINT seller_orders_discount_chk CHECK (discount_total >= 0);

-- One coupon use per customer.
CREATE TABLE coupon_redemptions (
  coupon_id   UUID        NOT NULL REFERENCES coupons(id) ON DELETE CASCADE,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_id    UUID        NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  redeemed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (coupon_id, user_id)
);

-- Refunds may be triggered by a cancellation or a payment that arrived after expiry.
ALTER TABLE refunds
  ADD COLUMN reason VARCHAR(40) NOT NULL DEFAULT 'CANCELLATION',
  ADD COLUMN failure_reason TEXT;

-- A payment attempt can fail and be retried on the same gateway order.
ALTER TABLE payments ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;

-- Review listing by product with stable sort.
CREATE INDEX reviews_product_rating_idx ON reviews (product_id, rating) WHERE status = 'APPROVED';
