-- Phase 8: Demand intelligence and sourcing suggestions.
--
-- Privacy model (unchanged): events carry only an HMAC actor hash. Everything an admin sees is an
-- aggregate over at least DEMAND_MIN_USERS distinct actors; this is enforced in the API queries.

-- Simulated demo events (`npm run demand:simulate`) use the is_synthetic flags added in 0003, so
-- dashboards can exclude them and say when they are included.

-- Each keyword or assistant search is assigned to a demand group by the clustering job.
ALTER TABLE search_events ADD COLUMN cluster_id INTEGER REFERENCES query_clusters(id) ON DELETE SET NULL;
CREATE INDEX search_events_cluster_idx ON search_events (cluster_id, created_at);
CREATE INDEX search_events_unclustered_idx ON search_events (id) WHERE cluster_id IS NULL AND search_type <> 'IMAGE';

-- One definition of "the shopper didn't find what they wanted", shared by the AI job and the API:
-- no results, results that match only some of the words ("any" mode; typo-corrected "fuzzy" matches
-- count as found), or the assistant had to loosen the request.
CREATE FUNCTION search_is_unmet(t search_type, n integer, f jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT n = 0
      OR (t = 'KEYWORD' AND f->>'matchMode' = 'any')
      OR (t = 'ASSISTANT' AND jsonb_typeof(f->'relaxed') = 'array' AND jsonb_array_length(f->'relaxed') > 0)
$$;

-- Parsed textile attributes of each distinct query (fibres, crafts, patterns, colours, garments), written by
-- the job; used for "most searched materials / designs / colours".
ALTER TABLE search_queries ADD COLUMN attributes JSONB;

-- A cluster's identity is its canonical key ("m:COTTON|p:FLORAL"), so ids stay stable across re-runs
-- and trends can be compared week to week.
ALTER TABLE query_clusters
  ADD COLUMN cluster_key TEXT,
  ADD COLUMN method      VARCHAR(40) NOT NULL DEFAULT 'lexicon';
UPDATE query_clusters SET cluster_key = 'legacy:' || id WHERE cluster_key IS NULL;
ALTER TABLE query_clusters ALTER COLUMN cluster_key SET NOT NULL;
CREATE UNIQUE INDEX query_clusters_key_uq ON query_clusters (cluster_key);

-- Aggregates are computed twice: real events only, and real + simulated.
CREATE TYPE demand_scope AS ENUM ('REAL', 'ALL');
ALTER TABLE demand_aggregates
  ADD COLUMN scope         demand_scope NOT NULL DEFAULT 'REAL',
  ADD COLUMN unmet_count   INTEGER      NOT NULL DEFAULT 0,   -- zero results, approximate matches only, or assistant had to loosen filters
  ADD COLUMN unique_unmet  INTEGER      NOT NULL DEFAULT 0,
  ADD COLUMN trend_p       NUMERIC(8,6);                      -- one-sided p-value of "this period is higher than before"
ALTER TABLE demand_aggregates DROP CONSTRAINT demand_aggregates_unique;
ALTER TABLE demand_aggregates ADD CONSTRAINT demand_aggregates_unique UNIQUE (grain, period_start, cluster_id, scope);
ALTER TABLE demand_aggregates ADD CONSTRAINT demand_aggregates_unmet_chk CHECK (unmet_count BETWEEN 0 AND search_count AND unique_unmet <= unique_searchers);
COMMENT ON COLUMN demand_aggregates.click_count    IS 'searches followed by at least one product view from the results';
COMMENT ON COLUMN demand_aggregates.cart_count     IS 'searches followed by an add-to-cart attributed to them';
COMMENT ON COLUMN demand_aggregates.purchase_count IS 'searches followed by a paid order attributed to them';

CREATE TABLE demand_runs (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  status       VARCHAR(10) NOT NULL DEFAULT 'RUNNING',
  error        TEXT,
  method       JSONB       NOT NULL DEFAULT '{}',   -- grouping method, embedder, thresholds
  stats        JSONB       NOT NULL DEFAULT '{}',   -- queries, clusters, events processed
  CONSTRAINT demand_runs_status_chk CHECK (status IN ('RUNNING', 'OK', 'FAILED'))
);

-- Ranked sourcing suggestions from the latest successful run (older rows are replaced).
CREATE TABLE demand_opportunities (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          BIGINT        NOT NULL REFERENCES demand_runs(id) ON DELETE CASCADE,
  scope           demand_scope  NOT NULL,
  cluster_id      INTEGER       NOT NULL REFERENCES query_clusters(id) ON DELETE CASCADE,
  kind            VARCHAR(20)   NOT NULL,
  score           NUMERIC(6,4)  NOT NULL,
  evidence        JSONB         NOT NULL,           -- the numbers the suggestion is based on
  summary         TEXT          NOT NULL,
  summary_source  VARCHAR(10)   NOT NULL DEFAULT 'TEMPLATE',
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT demand_opportunities_kind_chk CHECK (kind IN ('SOURCE_NEW', 'EXPAND_RANGE', 'RESTOCK', 'IMPROVE_LISTINGS')),
  CONSTRAINT demand_opportunities_source_chk CHECK (summary_source IN ('TEMPLATE', 'LLM')),
  CONSTRAINT demand_opportunities_unique UNIQUE (scope, cluster_id)
);
CREATE INDEX demand_opportunities_rank_idx ON demand_opportunities (scope, score DESC);
