# ThreadKart: Entity Relationship Diagram

Source of truth: `database/migrations/0001_initial_schema.up.sql` (48 tables).
GitHub renders the Mermaid diagrams below automatically. The model is split into four views so each stays readable.

## A. Identity, sellers, catalogue

```mermaid
erDiagram
  users ||--o| customer_profiles : has
  users ||--o{ addresses : owns
  users ||--o{ auth_sessions : "logs in via"
  users ||--o{ email_tokens : receives
  users ||--o| sellers : "operates"
  sellers ||--o{ seller_verifications : submits
  sellers ||--o{ products : lists
  categories ||--o{ categories : "parent of"
  categories ||--o{ products : classifies
  products ||--o{ product_fibres : "composed of"
  products ||--|{ product_variants : "has 1..n"
  products ||--o{ product_images : shows
  product_variants ||--o{ product_images : "variant photo"
  product_variants ||--|| inventory : stocks
  product_variants ||--o{ price_tiers : "wholesale breaks"
  product_variants ||--o{ stock_movements : ledger
  collections ||--o{ collection_products : contains
  products ||--o{ collection_products : "featured in"

  users {
    uuid id PK
    citext email UK
    text password_hash
    user_role role
    user_status status
  }
  sellers {
    uuid id PK
    uuid user_id FK
    varchar business_name
    char gstin UK
    seller_status status
  }
  categories {
    int id PK
    int parent_id FK
    varchar slug UK
    numeric tax_rate
  }
  products {
    uuid id PK
    uuid seller_id FK
    int category_id FK
    varchar material
    varchar pattern
    varchar weave_type
    int gsm
    price_unit price_unit
    product_status status
    tsvector search_tsv
  }
  product_variants {
    uuid id PK
    uuid product_id FK
    varchar sku UK
    char colour_hex
    numeric width_inches
    numeric base_price
    numeric moq
    numeric qty_step
  }
  inventory {
    uuid variant_id PK
    numeric quantity_on_hand
    numeric quantity_reserved
  }
  price_tiers {
    uuid id PK
    uuid variant_id FK
    numeric min_quantity
    numeric unit_price
  }
```

## B. Shopping, orders, payments, fulfilment

```mermaid
erDiagram
  users ||--o| carts : has
  carts ||--o{ cart_items : contains
  product_variants ||--o{ cart_items : "added as"
  users ||--o| wishlists : has
  wishlists ||--o{ wishlist_items : contains
  products ||--o{ wishlist_items : saved
  users ||--o{ orders : places
  coupons ||--o{ orders : "applied to"
  orders ||--|{ seller_orders : "split per seller"
  sellers ||--o{ seller_orders : fulfils
  seller_orders ||--|{ order_items : contains
  product_variants |o--o{ order_items : "snapshot of"
  seller_orders ||--o{ order_status_history : tracks
  seller_orders ||--o{ shipments : "shipped via"
  orders ||--o{ payments : "paid by"
  payments ||--o{ refunds : "refunded by"
  order_items ||--o{ returns : "returned via"
  returns |o--o{ refunds : triggers
  order_items ||--o| reviews : "verified review"
  orders ||--o{ disputes : raises

  orders {
    uuid id PK
    varchar order_number UK
    uuid user_id FK
    order_status status
    jsonb shipping_address
    numeric grand_total
  }
  seller_orders {
    uuid id PK
    uuid order_id FK
    uuid seller_id FK
    order_status status
  }
  order_items {
    uuid id PK
    uuid seller_order_id FK
    uuid variant_id FK
    varchar product_name
    numeric unit_price
    numeric quantity
    numeric tax_rate
    numeric line_total
  }
  payments {
    uuid id PK
    uuid order_id FK
    varchar provider_order_id UK
    varchar provider_payment_id UK
    payment_status status
    timestamptz verified_at
  }
```

## C. AI & analytics

```mermaid
erDiagram
  product_images ||--o{ image_embeddings : "embedded as"
  products ||--o{ image_embeddings : "indexed by"
  products ||--o{ product_text_embeddings : "embedded as"
  query_clusters ||--o{ search_queries : groups
  search_queries ||--o{ search_events : "searched as"
  search_events ||--o{ product_events : "attributed to"
  products ||--o{ product_events : receives
  query_clusters ||--o{ demand_aggregates : "aggregated per period"
  query_clusters ||--o{ search_events : "demand group"
  query_clusters ||--o{ demand_opportunities : "suggested for"
  demand_runs ||--o{ demand_opportunities : produces
  product_variants ||--o{ sales_daily : "daily history"
  forecast_runs ||--o{ forecast_results : produces
  product_variants ||--o{ forecast_results : "forecast for"
  products ||--o{ match_labels : "labelled pair"

  image_embeddings {
    uuid id PK
    uuid product_image_id FK
    vector_512 embedding
    jsonb dominant_colours
  }
  search_events {
    bigint id PK
    char actor_hash "HMAC, no user_id"
    bigint query_id FK
    search_type search_type
    int result_count
    int cluster_id FK "Phase 8"
    bool is_synthetic
  }
  query_clusters {
    int id PK
    text cluster_key UK "m:COTTON|p:FLORAL"
    varchar label
    jsonb attributes "incl. supply snapshot"
  }
  demand_opportunities {
    bigint id PK
    bigint run_id FK
    demand_scope scope "REAL or ALL"
    int cluster_id FK
    varchar kind
    numeric score
    jsonb evidence
    text summary
  }
  demand_aggregates {
    bigint id PK
    time_grain grain
    date period_start
    int cluster_id FK
    int search_count
    int unique_searchers
    int zero_result_count
    int unmet_count "Phase 8"
    int purchase_count
    demand_scope scope "Phase 8"
    numeric trend_p "Phase 8"
  }
  forecast_results {
    bigint id PK
    uuid run_id FK
    uuid variant_id FK "nullable since Phase 9"
    uuid product_id FK "Phase 9: one of variant/product/series"
    varchar series_key "price:COTTON"
    date forecast_date "Monday of the week"
    numeric predicted
    numeric lower_bound
    numeric upper_bound
    numeric stockout_risk
  }
  forecast_product_summaries {
    uuid run_id PK
    uuid product_id PK
    numeric expected
    numeric lower_bound
    numeric upper_bound
    numeric stock_available
    numeric stockout_prob
    date stockout_week
    date peak_week
    jsonb seasonality
  }
```

## D. Operations

`notifications` (→ users), `audit_logs` (append-only, → users), `platform_settings` (key/value), `disputes` (→ orders, seller_orders, users).

## Integrity rules enforced by the database (tested)

| Rule | Mechanism |
|---|---|
| Cannot reserve more stock than on hand | `CHECK (quantity_reserved <= quantity_on_hand)` |
| Order totals always add up | `CHECK (grand_total = subtotal + shipping + tax - discount)` |
| One default variant / address / primary image | partial unique indexes |
| Captured payment must be server-verified | `CHECK (status <> 'CAPTURED' OR verified_at IS NOT NULL)` |
| Webhooks processed once | `UNIQUE (provider, event_id)` |
| Review only from a purchase, once | `order_item_id UNIQUE`, `UNIQUE (user_id, product_id)` |
| Audit log can't be edited | `BEFORE UPDATE OR DELETE` trigger raises |
| Valid GSTIN, PIN code, hex colour, rating 1–5 | regex / range CHECKs |
| Forecast interval is ordered | `CHECK (lower_bound <= predicted <= upper_bound)` |
