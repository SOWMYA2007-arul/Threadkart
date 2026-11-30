-- Phase 10: listing performance.
--
-- Popularity used to be counted from product_events on every catalogue request, which grows with
-- traffic and catalogue size (1.2 s per browse page at 20k listings). It is now precomputed here
-- and refreshed by the backend every few minutes (REFRESH ... CONCURRENTLY, so reads never block).
-- Ranking a few minutes stale is fine for "popular" and "trending"; nothing transactional uses it.
CREATE MATERIALIZED VIEW product_popularity AS
WITH e AS (
  SELECT product_id, actor_hash, is_synthetic, created_at > now() - interval '7 days' AS recent,
         CASE event_type WHEN 'VIEW' THEN 1 WHEN 'WISHLIST_ADD' THEN 3 WHEN 'CART_ADD' THEN 5 WHEN 'PURCHASE' THEN 10 ELSE 0 END AS weight
    FROM product_events
   WHERE created_at > now() - interval '30 days'
)
SELECT product_id,
       coalesce(sum(weight), 0)::int                                              AS score30_all,
       coalesce(sum(weight) FILTER (WHERE NOT is_synthetic), 0)::int              AS score30_real,
       coalesce(sum(weight) FILTER (WHERE recent), 0)::int                        AS score7_all,
       coalesce(sum(weight) FILTER (WHERE recent AND NOT is_synthetic), 0)::int   AS score7_real,
       count(DISTINCT actor_hash) FILTER (WHERE recent)::int                      AS actors7_all,
       count(DISTINCT actor_hash) FILTER (WHERE recent AND NOT is_synthetic)::int AS actors7_real,
       now()                                                                      AS refreshed_at
  FROM e
 GROUP BY product_id;

-- Required for REFRESH ... CONCURRENTLY, and the join key for listings.
CREATE UNIQUE INDEX product_popularity_product_idx ON product_popularity (product_id);

