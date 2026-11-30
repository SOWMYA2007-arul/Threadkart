-- Phase 9: price and demand forecasting.
--
-- Forecasts are made per product (all colours together, in the product's own unit: metres or pieces)
-- and per market price series ("price:COTTON"). The original per-variant column stays for later use.
ALTER TABLE forecast_results ALTER COLUMN variant_id DROP NOT NULL;
ALTER TABLE forecast_results
  ADD COLUMN product_id UUID REFERENCES products(id) ON DELETE CASCADE,
  ADD COLUMN series_key VARCHAR(60);
ALTER TABLE forecast_results DROP CONSTRAINT forecast_results_unique;
ALTER TABLE forecast_results ADD CONSTRAINT forecast_results_one_subject_chk CHECK (num_nonnulls(variant_id, product_id, series_key) = 1);
CREATE UNIQUE INDEX forecast_results_variant_uq ON forecast_results (run_id, variant_id, forecast_date) WHERE variant_id IS NOT NULL;
CREATE UNIQUE INDEX forecast_results_product_uq ON forecast_results (run_id, product_id, forecast_date) WHERE product_id IS NOT NULL;
CREATE UNIQUE INDEX forecast_results_series_uq ON forecast_results (run_id, series_key, forecast_date) WHERE series_key IS NOT NULL;
CREATE INDEX forecast_results_product_idx ON forecast_results (product_id, forecast_date) WHERE product_id IS NOT NULL;
COMMENT ON COLUMN forecast_results.forecast_date IS 'Monday of the forecast week (weeks run Monday-Sunday, IST)';
COMMENT ON COLUMN forecast_results.stockout_risk IS 'P(cumulative demand up to and including this week > stock available at forecast time)';

-- One row per product and run: the numbers behind the seller insights.
CREATE TABLE forecast_product_summaries (
  run_id           UUID          NOT NULL REFERENCES forecast_runs(id) ON DELETE CASCADE,
  product_id       UUID          NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  horizon_weeks    INTEGER       NOT NULL,
  history_weeks    INTEGER       NOT NULL,             -- weeks of this product's own history used
  last_period      NUMERIC(14,2) NOT NULL,             -- sold in the last `horizon_weeks` weeks
  expected         NUMERIC(14,2) NOT NULL,             -- median of total demand over the horizon
  lower_bound      NUMERIC(14,2) NOT NULL,             -- 10th percentile of the total
  upper_bound      NUMERIC(14,2) NOT NULL,             -- 90th percentile of the total
  stock_available  NUMERIC(14,2) NOT NULL,
  stockout_prob    NUMERIC(5,4)  NOT NULL,             -- P(total demand over the horizon > stock)
  stockout_week    DATE,                               -- first week where that probability passes 50%
  peak_week        DATE,                               -- week with the highest median forecast
  peak_reason      VARCHAR(40),                        -- festival or season in the peak week, if any
  seasonality      JSONB         NOT NULL DEFAULT '{}', -- average demand by month relative to the yearly mean
  PRIMARY KEY (run_id, product_id),
  CONSTRAINT forecast_product_summaries_chk CHECK (lower_bound <= expected AND expected <= upper_bound AND stockout_prob BETWEEN 0 AND 1)
);
CREATE INDEX forecast_product_summaries_product_idx ON forecast_product_summaries (product_id);
