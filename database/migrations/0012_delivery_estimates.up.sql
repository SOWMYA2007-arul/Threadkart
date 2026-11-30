-- The delivery window promised to the customer at checkout (seller city -> delivery address).
-- Kept on the seller order so the order page, notifications and the assistant all say the same thing.
ALTER TABLE seller_orders
  ADD COLUMN delivery_eta_from DATE,
  ADD COLUMN delivery_eta_to   DATE;
