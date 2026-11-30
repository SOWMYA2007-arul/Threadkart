-- 0003: catalogue filtering and discovery support.

-- Colour family for filtering ("show me blue fabrics") independent of the seller's
-- own colour name ("Peacock", "Ink", "Navy" all map to BLUE).
ALTER TABLE product_variants
  ADD COLUMN colour_family VARCHAR(20),
  ADD CONSTRAINT variants_colour_family_chk CHECK (colour_family IS NULL OR colour_family IN (
    'RED','PINK','ORANGE','YELLOW','GREEN','BLUE','PURPLE','BROWN','BEIGE','WHITE','GREY','BLACK','GOLD','MULTI'));
CREATE INDEX variants_colour_family_idx ON product_variants (colour_family) WHERE is_active;

-- Honest labelling: development seed data may include synthetic browsing events so that
-- "Trending" and later analytics have something to show. They are flagged and can be
-- excluded from any evaluation or reported metric.
ALTER TABLE product_events ADD COLUMN is_synthetic BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE search_events  ADD COLUMN is_synthetic BOOLEAN NOT NULL DEFAULT false;

-- Seed sellers/products are marked so the seed script can be re-run safely.
ALTER TABLE sellers ADD COLUMN is_sample BOOLEAN NOT NULL DEFAULT false;

-- Location shown on seller cards (denormalised display text; full pickup address stays private).
ALTER TABLE sellers ADD COLUMN display_location VARCHAR(80);

-- Trending / popularity aggregation reads recent events per product.
CREATE INDEX product_events_recent_idx ON product_events (created_at, product_id) WHERE NOT is_synthetic;
