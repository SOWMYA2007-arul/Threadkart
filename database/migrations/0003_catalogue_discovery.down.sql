DROP INDEX IF EXISTS product_events_recent_idx;
ALTER TABLE sellers DROP COLUMN IF EXISTS display_location;
ALTER TABLE sellers DROP COLUMN IF EXISTS is_sample;
ALTER TABLE search_events DROP COLUMN IF EXISTS is_synthetic;
ALTER TABLE product_events DROP COLUMN IF EXISTS is_synthetic;
DROP INDEX IF EXISTS variants_colour_family_idx;
ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS variants_colour_family_chk;
ALTER TABLE product_variants DROP COLUMN IF EXISTS colour_family;
