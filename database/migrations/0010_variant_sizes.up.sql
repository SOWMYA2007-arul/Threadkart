-- Ready-made garments come in sizes. A variant is now colour (+ optional design) + optional size.
-- NULL for fabrics, sarees, dupattas and other free-size items.
ALTER TABLE product_variants ADD COLUMN size_label VARCHAR(20);
