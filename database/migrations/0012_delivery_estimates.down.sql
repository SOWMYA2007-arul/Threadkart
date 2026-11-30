ALTER TABLE seller_orders
  DROP COLUMN IF EXISTS delivery_eta_to,
  DROP COLUMN IF EXISTS delivery_eta_from;
