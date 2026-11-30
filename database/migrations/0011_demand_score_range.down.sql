-- Rows that only fit the wider type would fail this cast; delete them first if needed.
ALTER TABLE demand_aggregates ALTER COLUMN demand_score TYPE NUMERIC(8,4);
