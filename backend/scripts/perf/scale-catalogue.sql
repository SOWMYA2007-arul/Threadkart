-- PERFORMANCE TEST DATA ONLY. Run against a throwaway copy of the database, never production:
--   createdb threadkart_perf && pg_dump -Fc "$DATABASE_URL" | pg_restore -d threadkart_perf --no-owner
--   psql -d threadkart_perf -f backend/scripts/perf/scale-catalogue.sql
-- Copies every live listing 115 times (about 20,000 listings, 45,000 variants, 280,000 events),
-- with fresh ids, prices jittered by +/-15% and publication dates spread out.
\set copies 115
BEGIN;
CREATE TEMP TABLE pmap AS
  SELECT p.id AS old_id, gen_random_uuid() AS new_id, k
    FROM products p CROSS JOIN generate_series(1, :copies) k WHERE p.status = 'ACTIVE';
INSERT INTO products (id, seller_id, category_id, name, slug, description, material, pattern, weave_type, texture, gsm, usage_tags, occasion_tags,
                      price_unit, is_retail_enabled, is_wholesale_enabled, care_instructions, shipping_info, status, avg_rating, review_count,
                      published_at, created_at, updated_at, submitted_at)
SELECT m.new_id, p.seller_id, p.category_id, p.name, p.slug || '-p' || m.k, p.description, p.material, p.pattern, p.weave_type, p.texture, p.gsm,
       p.usage_tags, p.occasion_tags, p.price_unit, p.is_retail_enabled, p.is_wholesale_enabled, p.care_instructions, p.shipping_info, p.status,
       p.avg_rating, p.review_count, p.published_at - (m.k || ' hours')::interval, p.created_at, p.updated_at, p.submitted_at
  FROM pmap m JOIN products p ON p.id = m.old_id;
INSERT INTO product_fibres SELECT m.new_id, f.fibre, f.percentage FROM pmap m JOIN product_fibres f ON f.product_id = m.old_id;
CREATE TEMP TABLE vmap AS
  SELECT v.id AS old_id, gen_random_uuid() AS new_id, m.new_id AS product_id, m.k FROM pmap m JOIN product_variants v ON v.product_id = m.old_id;
INSERT INTO product_variants (id, product_id, sku, colour_name, colour_hex, design_name, width_inches, pack_label, base_price, mrp, moq, qty_step,
                              is_default, is_active, colour_family, swatch_price, created_at, updated_at)
SELECT vm.new_id, vm.product_id, v.sku || '-P' || vm.k, v.colour_name, v.colour_hex, v.design_name, v.width_inches, v.pack_label,
       least(round(v.base_price * (0.85 + random() * 0.3)::numeric, 2), coalesce(v.mrp, 1e9)), v.mrp, v.moq, v.qty_step, v.is_default, v.is_active, v.colour_family, v.swatch_price, v.created_at, v.updated_at
  FROM vmap vm JOIN product_variants v ON v.id = vm.old_id;
INSERT INTO inventory (variant_id, quantity_on_hand, quantity_reserved, low_stock_threshold)
SELECT vm.new_id, i.quantity_on_hand, 0, i.low_stock_threshold FROM vmap vm JOIN inventory i ON i.variant_id = vm.old_id;
INSERT INTO price_tiers (variant_id, min_quantity, unit_price) SELECT vm.new_id, t.min_quantity, t.unit_price FROM vmap vm JOIN price_tiers t ON t.variant_id = vm.old_id;
INSERT INTO product_images (product_id, variant_id, url, storage_key, alt_text, width_px, height_px, sort_order, is_primary)
SELECT m.new_id, NULL, i.url, i.storage_key, i.alt_text, i.width_px, i.height_px, i.sort_order, i.is_primary FROM pmap m JOIN product_images i ON i.product_id = m.old_id;
INSERT INTO product_events (actor_hash, product_id, event_type, source, created_at, is_synthetic)
SELECT e.actor_hash, m.new_id, e.event_type, e.source, e.created_at, e.is_synthetic FROM pmap m JOIN product_events e ON e.product_id = m.old_id;
COMMIT;
ANALYZE;
REFRESH MATERIALIZED VIEW product_popularity;
