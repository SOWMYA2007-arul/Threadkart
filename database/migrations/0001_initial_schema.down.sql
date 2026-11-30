-- Reverts 0001_initial_schema. DESTROYS ALL DATA. Development use only.
-- (transaction is managed by the migration runner)

DROP TABLE IF EXISTS
  image_search_eval, match_labels, forecast_results, forecast_runs, sales_daily,
  demand_aggregates, product_events, search_events, search_queries, query_clusters,
  product_text_embeddings, image_embeddings,
  audit_logs, platform_settings, disputes, notifications, reviews,
  refunds, returns, shipments, payment_webhook_events, payments,
  order_status_history, order_items, seller_orders, orders,
  coupons, wishlist_items, wishlists, cart_items, carts,
  collection_products, collections,
  stock_movements, inventory, product_images, price_tiers, product_variants,
  product_fibres, products, categories,
  seller_verifications, sellers,
  addresses, customer_profiles, email_tokens, auth_sessions, users
CASCADE;

DROP FUNCTION IF EXISTS audit_logs_immutable() CASCADE;
DROP FUNCTION IF EXISTS set_updated_at() CASCADE;

DROP TYPE IF EXISTS
  match_label, data_source, run_status, forecast_target, time_grain, event_source,
  product_event_t, search_type, dispute_status, return_status, shipment_status,
  refund_status, payment_status, order_status, discount_type, collection_kind,
  stock_move_type, price_unit, product_status, review_state, seller_type,
  seller_status, token_purpose, buyer_type, user_status, user_role;

