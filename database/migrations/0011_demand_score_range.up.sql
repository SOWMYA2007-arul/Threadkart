-- demand_score was numeric(8,4): at most 9,999.9999. A busy month for a popular search group
-- (thousands of searchers, weighted by clicks, carts and purchases) overflows that, and the whole
-- demand run failed. Widen it; values and meaning are unchanged.
ALTER TABLE demand_aggregates ALTER COLUMN demand_score TYPE NUMERIC(14,4);
