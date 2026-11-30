DROP INDEX IF EXISTS reviews_product_rating_idx;
ALTER TABLE payments DROP COLUMN IF EXISTS attempts;
ALTER TABLE refunds DROP COLUMN IF EXISTS failure_reason, DROP COLUMN IF EXISTS reason;
DROP TABLE IF EXISTS coupon_redemptions;
ALTER TABLE seller_orders DROP CONSTRAINT IF EXISTS seller_orders_discount_chk,
  DROP COLUMN IF EXISTS invoiced_at, DROP COLUMN IF EXISTS invoice_number, DROP COLUMN IF EXISTS discount_total;
DROP INDEX IF EXISTS orders_pending_expiry_idx;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_idempotency_unique,
  DROP COLUMN IF EXISTS cancel_reason, DROP COLUMN IF EXISTS cancelled_at, DROP COLUMN IF EXISTS confirmed_at,
  DROP COLUMN IF EXISTS idempotency_key, DROP COLUMN IF EXISTS reservation_expires_at;
DROP SEQUENCE IF EXISTS invoice_number_seq;
DROP SEQUENCE IF EXISTS order_number_seq;
ALTER TABLE order_items DROP COLUMN IF EXISTS is_swatch;
ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_swatch_qty_chk, DROP CONSTRAINT IF EXISTS cart_items_unique;
ALTER TABLE cart_items DROP COLUMN IF EXISTS is_swatch;
ALTER TABLE cart_items ADD CONSTRAINT cart_items_unique UNIQUE (cart_id, variant_id);
ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS variants_swatch_price_chk, DROP COLUMN IF EXISTS swatch_price;
