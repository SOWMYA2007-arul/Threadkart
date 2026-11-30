-- =====================================================================
-- ThreadKart :: 0001_initial_schema.up.sql
-- PostgreSQL 16+ with pgvector >= 0.7 (HNSW indexes)
--
-- Sections
--   0. Extensions, enums, helpers
--   1. Identity & access       (users, sessions, tokens, profiles, addresses)
--   2. Sellers                 (sellers, seller_verifications)
--   3. Catalogue               (categories, products, fibres, variants, images,
--                               price_tiers, inventory, stock_movements)
--   4. Discovery               (collections, collection_products)
--   5. Shopping                (carts, wishlists, coupons)
--   6. Orders & payments       (orders, seller_orders, order_items, history,
--                               payments, webhooks, refunds, shipments, returns)
--   7. Trust & ops             (reviews, notifications, disputes, settings, audit)
--   8. AI & analytics          (embeddings, search/product events, query
--                               clusters, demand aggregates, sales history,
--                               forecasts, matching labels)
--
-- Conventions
--   * Business entities use UUID keys (safe to expose in URLs).
--   * High-volume append-only logs use BIGINT identity keys.
--   * Money is NUMERIC(12,2) in INR. Quantities are NUMERIC(12,2) because
--     fabric is sold in fractional metres (e.g. 2.5 m).
--   * Every mutable table has created_at / updated_at maintained by trigger.
-- =====================================================================

-- (transaction is managed by the migration runner)

-- ---------------------------------------------------------------------
-- 0. Extensions, enums, helpers
-- ---------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS citext;    -- case-insensitive emails / codes
CREATE EXTENSION IF NOT EXISTS pg_trgm;   -- typo-tolerant keyword search
CREATE EXTENSION IF NOT EXISTS vector;    -- pgvector: embeddings + ANN search

CREATE TYPE user_role        AS ENUM ('CUSTOMER', 'SELLER', 'ADMIN');
CREATE TYPE user_status      AS ENUM ('ACTIVE', 'SUSPENDED', 'DELETED');
CREATE TYPE buyer_type       AS ENUM ('RETAIL', 'WHOLESALE');
CREATE TYPE token_purpose    AS ENUM ('VERIFY_EMAIL', 'RESET_PASSWORD');
CREATE TYPE seller_status    AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED');
CREATE TYPE seller_type      AS ENUM ('MANUFACTURER', 'WHOLESALER', 'RETAILER', 'WEAVER', 'TRADER');
CREATE TYPE review_state     AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE product_status   AS ENUM ('DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED');
CREATE TYPE price_unit       AS ENUM ('METRE', 'PIECE', 'SET', 'KG', 'ROLL');
CREATE TYPE stock_move_type  AS ENUM ('RESTOCK', 'RESERVE', 'RELEASE', 'SALE', 'RETURN', 'ADJUSTMENT');
CREATE TYPE collection_kind  AS ENUM ('NEW_ARRIVALS', 'TRENDING', 'SEASONAL', 'FESTIVAL', 'CURATED', 'CATEGORY_SPOTLIGHT');
CREATE TYPE discount_type    AS ENUM ('PERCENT', 'FLAT');
CREATE TYPE order_status     AS ENUM ('PENDING', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED',
                                      'CANCELLED', 'RETURN_REQUESTED', 'RETURNED', 'REFUNDED');
CREATE TYPE payment_status   AS ENUM ('CREATED', 'AUTHORIZED', 'CAPTURED', 'FAILED',
                                      'REFUNDED', 'PARTIALLY_REFUNDED');
CREATE TYPE refund_status    AS ENUM ('PENDING', 'PROCESSED', 'FAILED');
CREATE TYPE shipment_status  AS ENUM ('PENDING', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'FAILED');
CREATE TYPE return_status    AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED', 'RECEIVED', 'REFUNDED');
CREATE TYPE dispute_status   AS ENUM ('OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED');
CREATE TYPE search_type      AS ENUM ('KEYWORD', 'ASSISTANT', 'IMAGE');
CREATE TYPE product_event_t  AS ENUM ('VIEW', 'WISHLIST_ADD', 'CART_ADD', 'PURCHASE', 'COMPARE_ADD');
CREATE TYPE event_source     AS ENUM ('SEARCH', 'DISCOVER', 'ASSISTANT', 'IMAGE_SEARCH', 'MATCHING', 'CATEGORY', 'DIRECT');
CREATE TYPE time_grain       AS ENUM ('DAY', 'WEEK', 'MONTH');
CREATE TYPE forecast_target  AS ENUM ('DEMAND', 'PRICE');
CREATE TYPE run_status       AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE data_source      AS ENUM ('ORDERS', 'SYNTHETIC');
CREATE TYPE match_label      AS ENUM ('GOOD', 'POOR');

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------
-- 1. Identity & access
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email              CITEXT      NOT NULL UNIQUE,
  password_hash      TEXT        NOT NULL,                 -- argon2id hash, never plaintext
  role               user_role   NOT NULL DEFAULT 'CUSTOMER',
  full_name          VARCHAR(120) NOT NULL,
  phone              VARCHAR(15),
  status             user_status NOT NULL DEFAULT 'ACTIVE',
  email_verified_at  TIMESTAMPTZ,
  last_login_at      TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_phone_chk CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{10,14}$')
);

-- Refresh-token sessions (access token is a short-lived JWT; refresh token
-- lives in an httpOnly cookie and only its SHA-256 hash is stored here).
CREATE TABLE auth_sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   CHAR(64)    NOT NULL UNIQUE,
  user_agent   TEXT,
  ip_address   INET,
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id) WHERE revoked_at IS NULL;

-- One-time tokens for email verification and password reset.
CREATE TABLE email_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose     token_purpose NOT NULL,
  token_hash  CHAR(64)      NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ   NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX email_tokens_user_idx ON email_tokens (user_id, purpose);

CREATE TABLE customer_profiles (
  user_id        UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  buyer_type     buyer_type  NOT NULL DEFAULT 'RETAIL',
  business_name  VARCHAR(160),
  gstin          CHAR(15),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT customer_gstin_chk CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  CONSTRAINT wholesale_needs_business_chk CHECK (buyer_type = 'RETAIL' OR business_name IS NOT NULL)
);

CREATE TABLE addresses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label           VARCHAR(40)  NOT NULL DEFAULT 'Home',
  recipient_name  VARCHAR(120) NOT NULL,
  phone           VARCHAR(15)  NOT NULL,
  line1           VARCHAR(200) NOT NULL,
  line2           VARCHAR(200),
  city            VARCHAR(80)  NOT NULL,
  state           VARCHAR(80)  NOT NULL,
  postal_code     CHAR(6)      NOT NULL,
  country         CHAR(2)      NOT NULL DEFAULT 'IN',
  is_default      BOOLEAN      NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT addresses_pin_chk CHECK (postal_code ~ '^[1-9][0-9]{5}$')
);
CREATE INDEX addresses_user_idx ON addresses (user_id);
CREATE UNIQUE INDEX addresses_one_default_per_user ON addresses (user_id) WHERE is_default;

-- ---------------------------------------------------------------------
-- 2. Sellers
-- ---------------------------------------------------------------------
CREATE TABLE sellers (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID          NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  business_name      VARCHAR(160)  NOT NULL,
  slug               VARCHAR(180)  NOT NULL UNIQUE,
  seller_type        seller_type   NOT NULL,
  gstin              CHAR(15)      UNIQUE,
  description        TEXT,
  logo_url           TEXT,
  pickup_address_id  UUID          REFERENCES addresses(id) ON DELETE SET NULL,
  status             seller_status NOT NULL DEFAULT 'PENDING',
  approved_by        UUID          REFERENCES users(id) ON DELETE SET NULL,
  approved_at        TIMESTAMPTZ,
  rejection_reason   TEXT,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT sellers_gstin_chk CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  CONSTRAINT sellers_approval_chk CHECK (status <> 'APPROVED' OR approved_at IS NOT NULL)
);
CREATE INDEX sellers_status_idx ON sellers (status);

CREATE TABLE seller_verifications (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id      UUID         NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
  document_type  VARCHAR(40)  NOT NULL,          -- e.g. GST_CERTIFICATE, UDYAM, BANK_PROOF
  document_url   TEXT         NOT NULL,          -- private storage URL, never public
  status         review_state NOT NULL DEFAULT 'PENDING',
  reviewed_by    UUID         REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    TIMESTAMPTZ,
  notes          TEXT,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX seller_verifications_seller_idx ON seller_verifications (seller_id);

-- ---------------------------------------------------------------------
-- 3. Catalogue
-- ---------------------------------------------------------------------
CREATE TABLE categories (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parent_id    INTEGER      REFERENCES categories(id) ON DELETE RESTRICT,  -- NULL = top level
  name         VARCHAR(80)  NOT NULL,
  slug         VARCHAR(100) NOT NULL UNIQUE,
  description  TEXT,
  image_url    TEXT,
  tax_rate     NUMERIC(5,2) NOT NULL DEFAULT 5.00,   -- GST %; admin-configurable, verify current rates
  sort_order   INTEGER      NOT NULL DEFAULT 0,
  is_active    BOOLEAN      NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT categories_tax_chk CHECK (tax_rate BETWEEN 0 AND 100),
  CONSTRAINT categories_not_self_parent CHECK (parent_id IS NULL OR parent_id <> id),
  CONSTRAINT categories_name_per_parent UNIQUE (parent_id, name)
);

CREATE TABLE products (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id            UUID           NOT NULL REFERENCES sellers(id) ON DELETE RESTRICT,
  category_id          INTEGER        NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  name                 VARCHAR(200)   NOT NULL,
  slug                 VARCHAR(220)   NOT NULL,
  description          TEXT           NOT NULL,
  material             VARCHAR(40)    NOT NULL,   -- primary fibre for filtering (COTTON, SILK, LINEN ...)
  pattern              VARCHAR(40)    NOT NULL DEFAULT 'SOLID',  -- SOLID, FLORAL, GEOMETRIC, PAISLEY ...
  weave_type           VARCHAR(40),               -- PLAIN, TWILL, SATIN, JACQUARD, DOBBY, KNIT ...
  texture              VARCHAR(60),               -- e.g. soft, crisp, slubbed, sheer
  gsm                  INTEGER,                   -- grams per square metre, where applicable
  usage_tags           TEXT[]         NOT NULL DEFAULT '{}',   -- {'DRESS','SHIRT','CURTAIN','SAREE_BLOUSE'}
  occasion_tags        TEXT[]         NOT NULL DEFAULT '{}',   -- {'FESTIVE','CASUAL','FORMAL','BRIDAL'}
  price_unit           price_unit     NOT NULL DEFAULT 'METRE',
  is_retail_enabled    BOOLEAN        NOT NULL DEFAULT true,
  is_wholesale_enabled BOOLEAN        NOT NULL DEFAULT false,
  care_instructions    TEXT,
  shipping_info        TEXT,
  status               product_status NOT NULL DEFAULT 'DRAFT',
  rejection_reason     TEXT,
  -- Denormalised caches, refreshed by the reviews service (documented trade-off for fast listing pages).
  avg_rating           NUMERIC(3,2)   NOT NULL DEFAULT 0,
  review_count         INTEGER        NOT NULL DEFAULT 0,
  published_at         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  search_tsv           TSVECTOR GENERATED ALWAYS AS (
                         setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
                         setweight(to_tsvector('english', coalesce(material, '') || ' ' || coalesce(pattern, '') || ' ' || coalesce(weave_type, '')), 'B') ||
                         setweight(to_tsvector('english', coalesce(description, '')), 'C')
                       ) STORED,
  CONSTRAINT products_slug_per_seller UNIQUE (seller_id, slug),
  CONSTRAINT products_gsm_chk CHECK (gsm IS NULL OR gsm BETWEEN 10 AND 1500),
  CONSTRAINT products_rating_chk CHECK (avg_rating BETWEEN 0 AND 5 AND review_count >= 0),
  CONSTRAINT products_channel_chk CHECK (is_retail_enabled OR is_wholesale_enabled),
  CONSTRAINT products_published_chk CHECK (status <> 'ACTIVE' OR published_at IS NOT NULL)
);
CREATE INDEX products_seller_idx      ON products (seller_id);
CREATE INDEX products_category_idx    ON products (category_id) WHERE status = 'ACTIVE';
CREATE INDEX products_filter_idx      ON products (material, pattern) WHERE status = 'ACTIVE';
CREATE INDEX products_newest_idx      ON products (published_at DESC) WHERE status = 'ACTIVE';
CREATE INDEX products_tsv_idx         ON products USING GIN (search_tsv);
CREATE INDEX products_name_trgm_idx   ON products USING GIN (name gin_trgm_ops);
CREATE INDEX products_usage_idx       ON products USING GIN (usage_tags);

-- Fabric composition, e.g. 60% cotton + 40% linen (sum = 100 validated in the service layer).
CREATE TABLE product_fibres (
  product_id  UUID         NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  fibre       VARCHAR(40)  NOT NULL,
  percentage  NUMERIC(5,2) NOT NULL,
  PRIMARY KEY (product_id, fibre),
  CONSTRAINT product_fibres_pct_chk CHECK (percentage > 0 AND percentage <= 100)
);

-- Every product has >= 1 variant. A product with no options gets one default variant.
-- Price, MOQ, width, colour and stock live here because they genuinely vary per variant.
CREATE TABLE product_variants (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    UUID          NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku           VARCHAR(60)   NOT NULL UNIQUE,
  colour_name   VARCHAR(60),
  colour_hex    CHAR(7),
  design_name   VARCHAR(100),               -- specific print/design, e.g. "Jaipur Buti"
  width_inches  NUMERIC(5,2),
  pack_label    VARCHAR(60),                -- e.g. "2.5 m unstitched set", "Pack of 2"
  base_price    NUMERIC(12,2) NOT NULL,     -- retail price per price_unit
  mrp           NUMERIC(12,2),
  moq           NUMERIC(12,2) NOT NULL DEFAULT 1,     -- minimum order quantity in price_unit
  qty_step      NUMERIC(12,2) NOT NULL DEFAULT 0.5,   -- allowed increments (0.5 m, 1 piece ...)
  is_default    BOOLEAN       NOT NULL DEFAULT false,
  is_active     BOOLEAN       NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT variants_hex_chk   CHECK (colour_hex IS NULL OR colour_hex ~ '^#[0-9A-Fa-f]{6}$'),
  CONSTRAINT variants_width_chk CHECK (width_inches IS NULL OR width_inches BETWEEN 10 AND 200),
  CONSTRAINT variants_price_chk CHECK (base_price > 0 AND (mrp IS NULL OR mrp >= base_price)),
  CONSTRAINT variants_qty_chk   CHECK (moq > 0 AND qty_step > 0)
);
CREATE INDEX variants_product_idx ON product_variants (product_id);
CREATE INDEX variants_price_idx   ON product_variants (base_price) WHERE is_active;
CREATE UNIQUE INDEX variants_one_default ON product_variants (product_id) WHERE is_default;

-- Wholesale quantity breaks: buy >= min_quantity, pay unit_price.
CREATE TABLE price_tiers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id    UUID          NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  min_quantity  NUMERIC(12,2) NOT NULL,
  unit_price    NUMERIC(12,2) NOT NULL,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT price_tiers_unique UNIQUE (variant_id, min_quantity),
  CONSTRAINT price_tiers_chk CHECK (min_quantity > 0 AND unit_price > 0)
);

CREATE TABLE product_images (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id   UUID        REFERENCES product_variants(id) ON DELETE SET NULL,
  url          TEXT        NOT NULL,
  storage_key  TEXT        NOT NULL,          -- Cloudinary public_id / object key, for deletion
  alt_text     VARCHAR(200),
  width_px     INTEGER,
  height_px    INTEGER,
  sort_order   INTEGER     NOT NULL DEFAULT 0,
  is_primary   BOOLEAN     NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX product_images_product_idx ON product_images (product_id, sort_order);
CREATE UNIQUE INDEX product_images_one_primary ON product_images (product_id) WHERE is_primary;

-- One row per variant. Checkout locks the row (SELECT ... FOR UPDATE) inside a transaction;
-- the CHECK makes overselling impossible even if application code has a bug.
CREATE TABLE inventory (
  variant_id           UUID PRIMARY KEY REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity_on_hand     NUMERIC(12,2) NOT NULL DEFAULT 0,
  quantity_reserved    NUMERIC(12,2) NOT NULL DEFAULT 0,
  low_stock_threshold  NUMERIC(12,2) NOT NULL DEFAULT 10,
  updated_at           TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT inventory_nonneg_chk   CHECK (quantity_on_hand >= 0 AND quantity_reserved >= 0),
  CONSTRAINT inventory_reserved_chk CHECK (quantity_reserved <= quantity_on_hand)
);

-- Append-only stock ledger: every change to inventory writes one row here.
CREATE TABLE stock_movements (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id      UUID            NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  movement_type   stock_move_type NOT NULL,
  quantity        NUMERIC(12,2)   NOT NULL,     -- signed delta to quantity_on_hand or reserved
  reference_type  VARCHAR(30),                  -- 'ORDER', 'RETURN', 'MANUAL'
  reference_id    UUID,
  note            TEXT,
  created_by      UUID            REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ     NOT NULL DEFAULT now(),
  CONSTRAINT stock_movements_nonzero CHECK (quantity <> 0)
);
CREATE INDEX stock_movements_variant_idx ON stock_movements (variant_id, created_at DESC);

-- ---------------------------------------------------------------------
-- 4. Discovery (Discover New Collections - rule-based, NOT personalised)
-- ---------------------------------------------------------------------
CREATE TABLE collections (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name         VARCHAR(120)    NOT NULL,
  slug         VARCHAR(140)    NOT NULL UNIQUE,
  kind         collection_kind NOT NULL,
  description  TEXT,
  banner_url   TEXT,
  starts_at    TIMESTAMPTZ,
  ends_at      TIMESTAMPTZ,
  is_active    BOOLEAN         NOT NULL DEFAULT true,
  sort_order   INTEGER         NOT NULL DEFAULT 0,
  created_by   UUID            REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ     NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ     NOT NULL DEFAULT now(),
  CONSTRAINT collections_window_chk CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);

CREATE TABLE collection_products (
  collection_id  UUID    NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  product_id     UUID    NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (collection_id, product_id)
);

-- ---------------------------------------------------------------------
-- 5. Shopping
-- ---------------------------------------------------------------------
CREATE TABLE carts (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE cart_items (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id     UUID          NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_id  UUID          NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity    NUMERIC(12,2) NOT NULL,
  added_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT cart_items_unique UNIQUE (cart_id, variant_id),
  CONSTRAINT cart_items_qty_chk CHECK (quantity > 0)
);

CREATE TABLE wishlists (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE wishlist_items (
  wishlist_id  UUID        NOT NULL REFERENCES wishlists(id) ON DELETE CASCADE,
  product_id   UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (wishlist_id, product_id)
);

CREATE TABLE coupons (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code              CITEXT        NOT NULL UNIQUE,
  description       TEXT,
  discount_type     discount_type NOT NULL,
  discount_value    NUMERIC(12,2) NOT NULL,
  min_order_amount  NUMERIC(12,2) NOT NULL DEFAULT 0,
  max_discount      NUMERIC(12,2),
  starts_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  ends_at           TIMESTAMPTZ,
  usage_limit       INTEGER,
  used_count        INTEGER       NOT NULL DEFAULT 0,
  is_active         BOOLEAN       NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT coupons_value_chk CHECK (discount_value > 0 AND (discount_type <> 'PERCENT' OR discount_value <= 100)),
  CONSTRAINT coupons_usage_chk CHECK (used_count >= 0 AND (usage_limit IS NULL OR used_count <= usage_limit))
);

-- ---------------------------------------------------------------------
-- 6. Orders & payments
--    One checkout = one `orders` row (what the customer pays for)
--    split into one `seller_orders` row per seller (what each seller fulfils).
--    Order items store SNAPSHOTS of name/price/tax so history never changes
--    when a seller edits or archives a listing later.
-- ---------------------------------------------------------------------
CREATE TABLE orders (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number      VARCHAR(20)   NOT NULL UNIQUE,         -- human-friendly, e.g. TK-2026-000123
  user_id           UUID          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status            order_status  NOT NULL DEFAULT 'PENDING',  -- derived roll-up of seller_orders
  shipping_address  JSONB         NOT NULL,                  -- snapshot of the address at checkout
  coupon_id         UUID          REFERENCES coupons(id) ON DELETE SET NULL,
  subtotal          NUMERIC(12,2) NOT NULL,
  shipping_total    NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_total         NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_total    NUMERIC(12,2) NOT NULL DEFAULT 0,
  grand_total       NUMERIC(12,2) NOT NULL,
  currency          CHAR(3)       NOT NULL DEFAULT 'INR',
  placed_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT orders_amounts_chk CHECK (subtotal >= 0 AND shipping_total >= 0 AND tax_total >= 0
                                       AND discount_total >= 0 AND discount_total <= subtotal),
  CONSTRAINT orders_total_chk CHECK (grand_total = subtotal + shipping_total + tax_total - discount_total)
);
CREATE INDEX orders_user_idx ON orders (user_id, placed_at DESC);
CREATE INDEX orders_status_idx ON orders (status, placed_at DESC);

CREATE TABLE seller_orders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        UUID          NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seller_id       UUID          NOT NULL REFERENCES sellers(id) ON DELETE RESTRICT,
  status          order_status  NOT NULL DEFAULT 'PENDING',
  subtotal        NUMERIC(12,2) NOT NULL,
  shipping_total  NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_total       NUMERIC(12,2) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT seller_orders_unique UNIQUE (order_id, seller_id),
  CONSTRAINT seller_orders_amounts_chk CHECK (subtotal >= 0 AND shipping_total >= 0 AND tax_total >= 0)
);
CREATE INDEX seller_orders_seller_idx ON seller_orders (seller_id, status, created_at DESC);

CREATE TABLE order_items (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_order_id  UUID          NOT NULL REFERENCES seller_orders(id) ON DELETE CASCADE,
  variant_id       UUID          REFERENCES product_variants(id) ON DELETE SET NULL,  -- live link (may vanish)
  product_id       UUID          REFERENCES products(id) ON DELETE SET NULL,
  -- snapshot fields: the source of truth for invoices and history
  product_name     VARCHAR(200)  NOT NULL,
  variant_label    VARCHAR(200),
  sku              VARCHAR(60)   NOT NULL,
  price_unit       price_unit    NOT NULL,
  unit_price       NUMERIC(12,2) NOT NULL,
  quantity         NUMERIC(12,2) NOT NULL,
  tax_rate         NUMERIC(5,2)  NOT NULL,
  line_subtotal    NUMERIC(12,2) NOT NULL,
  line_tax         NUMERIC(12,2) NOT NULL,
  line_total       NUMERIC(12,2) NOT NULL,
  CONSTRAINT order_items_chk CHECK (unit_price > 0 AND quantity > 0 AND line_subtotal >= 0
                                    AND line_tax >= 0 AND line_total = line_subtotal + line_tax)
);
CREATE INDEX order_items_seller_order_idx ON order_items (seller_order_id);
CREATE INDEX order_items_product_idx ON order_items (product_id);

CREATE TABLE order_status_history (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller_order_id  UUID         NOT NULL REFERENCES seller_orders(id) ON DELETE CASCADE,
  from_status      order_status,
  to_status        order_status NOT NULL,
  changed_by       UUID         REFERENCES users(id) ON DELETE SET NULL,
  note             TEXT,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX order_status_history_idx ON order_status_history (seller_order_id, created_at);

-- No card data is ever stored. Only gateway identifiers and verified status.
CREATE TABLE payments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id             UUID           NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  provider             VARCHAR(20)    NOT NULL DEFAULT 'RAZORPAY',
  provider_order_id    VARCHAR(64)    NOT NULL UNIQUE,
  provider_payment_id  VARCHAR(64)    UNIQUE,
  amount               NUMERIC(12,2)  NOT NULL,
  currency             CHAR(3)        NOT NULL DEFAULT 'INR',
  status               payment_status NOT NULL DEFAULT 'CREATED',
  method               VARCHAR(30),                -- upi / card / netbanking (as reported by gateway)
  failure_reason       TEXT,
  verified_at          TIMESTAMPTZ,                -- set only after server-side signature check
  created_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ    NOT NULL DEFAULT now(),
  CONSTRAINT payments_amount_chk CHECK (amount > 0),
  CONSTRAINT payments_captured_verified CHECK (status <> 'CAPTURED' OR verified_at IS NOT NULL)
);
CREATE INDEX payments_order_idx ON payments (order_id);

-- Webhook inbox: UNIQUE(provider, event_id) makes processing idempotent.
CREATE TABLE payment_webhook_events (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider         VARCHAR(20) NOT NULL,
  event_id         VARCHAR(100) NOT NULL,
  event_type       VARCHAR(60) NOT NULL,
  payload          JSONB       NOT NULL,
  signature_valid  BOOLEAN     NOT NULL,
  processed_at     TIMESTAMPTZ,
  error            TEXT,
  received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT webhook_events_unique UNIQUE (provider, event_id)
);

CREATE TABLE shipments (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_order_id     UUID            NOT NULL REFERENCES seller_orders(id) ON DELETE CASCADE,
  carrier             VARCHAR(60),
  tracking_number     VARCHAR(80),
  tracking_url        TEXT,
  status              shipment_status NOT NULL DEFAULT 'PENDING',
  shipped_at          TIMESTAMPTZ,
  estimated_delivery  DATE,
  delivered_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ     NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ     NOT NULL DEFAULT now(),
  CONSTRAINT shipments_dates_chk CHECK (delivered_at IS NULL OR shipped_at IS NULL OR delivered_at >= shipped_at)
);
CREATE INDEX shipments_seller_order_idx ON shipments (seller_order_id);

CREATE TABLE returns (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id  UUID          NOT NULL REFERENCES order_items(id) ON DELETE RESTRICT,
  user_id        UUID          NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  quantity       NUMERIC(12,2) NOT NULL,
  reason         TEXT          NOT NULL,
  status         return_status NOT NULL DEFAULT 'REQUESTED',
  seller_note    TEXT,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT returns_qty_chk CHECK (quantity > 0)
);
CREATE INDEX returns_item_idx ON returns (order_item_id);

CREATE TABLE refunds (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          UUID          NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  return_id           UUID          REFERENCES returns(id) ON DELETE SET NULL,
  seller_order_id     UUID          REFERENCES seller_orders(id) ON DELETE SET NULL,  -- for cancellations
  amount              NUMERIC(12,2) NOT NULL,
  provider_refund_id  VARCHAR(64)   UNIQUE,
  status              refund_status NOT NULL DEFAULT 'PENDING',
  created_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT refunds_amount_chk CHECK (amount > 0)
);

-- ---------------------------------------------------------------------
-- 7. Trust & operations
-- ---------------------------------------------------------------------
CREATE TABLE reviews (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id     UUID         NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id        UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  order_item_id  UUID         NOT NULL UNIQUE REFERENCES order_items(id) ON DELETE RESTRICT, -- verified purchase
  rating         SMALLINT     NOT NULL,
  title          VARCHAR(120),
  body           TEXT,
  status         review_state NOT NULL DEFAULT 'PENDING',
  moderated_by   UUID         REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT reviews_rating_chk CHECK (rating BETWEEN 1 AND 5),
  CONSTRAINT reviews_one_per_product UNIQUE (user_id, product_id)
);
CREATE INDEX reviews_product_idx ON reviews (product_id, created_at DESC) WHERE status = 'APPROVED';

CREATE TABLE notifications (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        VARCHAR(40) NOT NULL,     -- ORDER_CONFIRMED, PAYMENT_CAPTURED, SHIPPED, LOW_STOCK ...
  title       VARCHAR(160) NOT NULL,
  body        TEXT,
  link        TEXT,
  data        JSONB       NOT NULL DEFAULT '{}',
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_unread_idx ON notifications (user_id, created_at DESC) WHERE read_at IS NULL;

CREATE TABLE disputes (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         UUID           NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  seller_order_id  UUID           REFERENCES seller_orders(id) ON DELETE SET NULL,
  raised_by        UUID           NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  assigned_to      UUID           REFERENCES users(id) ON DELETE SET NULL,
  subject          VARCHAR(160)   NOT NULL,
  description      TEXT           NOT NULL,
  status           dispute_status NOT NULL DEFAULT 'OPEN',
  resolution       TEXT,
  created_at       TIMESTAMPTZ    NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ    NOT NULL DEFAULT now()
);
CREATE INDEX disputes_status_idx ON disputes (status, created_at DESC);

CREATE TABLE platform_settings (
  key         VARCHAR(80) PRIMARY KEY,
  value       JSONB       NOT NULL,
  updated_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Append-only: UPDATE and DELETE are blocked by trigger below.
CREATE TABLE audit_logs (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id  UUID        REFERENCES users(id) ON DELETE SET NULL,
  actor_role     user_role,
  action         VARCHAR(60) NOT NULL,   -- SELLER_APPROVED, PRODUCT_REJECTED, USER_SUSPENDED ...
  entity_type    VARCHAR(40) NOT NULL,
  entity_id      TEXT,
  before_data    JSONB,
  after_data     JSONB,
  ip_address     INET,
  user_agent     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_time_idx   ON audit_logs (created_at DESC);

CREATE OR REPLACE FUNCTION audit_logs_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

-- ---------------------------------------------------------------------
-- 8. AI & analytics
--    Embedding dimensions are fixed by the chosen models:
--      image:  CLIP ViT-B/32 (open_clip)                     -> 512
--      text:   paraphrase-multilingual-MiniLM-L12-v2         -> 384
--    Changing a model = new migration + re-embedding job.
-- ---------------------------------------------------------------------
CREATE TABLE image_embeddings (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_image_id  UUID         NOT NULL REFERENCES product_images(id) ON DELETE CASCADE,
  product_id        UUID         NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  model_name        VARCHAR(80)  NOT NULL,
  embedding         VECTOR(512)  NOT NULL,
  dominant_colours  JSONB        NOT NULL DEFAULT '[]',  -- [{"hex":"#C2185B","lab":[..],"share":0.41}, ...]
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT image_embeddings_unique UNIQUE (product_image_id, model_name)
);
CREATE INDEX image_embeddings_product_idx ON image_embeddings (product_id);
CREATE INDEX image_embeddings_hnsw ON image_embeddings USING hnsw (embedding vector_cosine_ops);

CREATE TABLE product_text_embeddings (
  product_id    UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  model_name    VARCHAR(80) NOT NULL,
  embedding     VECTOR(384) NOT NULL,
  content_hash  CHAR(64)    NOT NULL,      -- re-embed only when the product text changes
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, model_name)
);
CREATE INDEX product_text_embeddings_hnsw ON product_text_embeddings USING hnsw (embedding vector_cosine_ops);

-- Semantic demand groups, e.g. "floral cotton" <- {"cotton flower print", "flower printed cotton material"}
CREATE TABLE query_clusters (
  id                    INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label                 VARCHAR(120) NOT NULL,
  representative_query  TEXT         NOT NULL,
  attributes            JSONB        NOT NULL DEFAULT '{}',  -- {"material":"cotton","pattern":"floral"}
  centroid              VECTOR(384),
  is_active             BOOLEAN      NOT NULL DEFAULT true,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Distinct normalised query strings (embedded once, reused across many events).
CREATE TABLE search_queries (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  normalized_query  TEXT        NOT NULL UNIQUE,
  embedding         VECTOR(384),
  cluster_id        INTEGER     REFERENCES query_clusters(id) ON DELETE SET NULL,
  first_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX search_queries_cluster_idx ON search_queries (cluster_id);

-- PRIVACY: no user_id here. actor_hash = HMAC-SHA256(server_secret, user_id or anon session id),
-- which allows counting UNIQUE searchers without letting admins see who searched for what.
CREATE TABLE search_events (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_hash    CHAR(64)    NOT NULL,
  query_id      BIGINT      REFERENCES search_queries(id) ON DELETE SET NULL,  -- NULL for image searches
  raw_query     TEXT,
  search_type   search_type NOT NULL,
  filters       JSONB       NOT NULL DEFAULT '{}',
  result_count  INTEGER     NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT search_events_count_chk CHECK (result_count >= 0)
);
CREATE INDEX search_events_time_idx  ON search_events (created_at);
CREATE INDEX search_events_query_idx ON search_events (query_id, created_at);
CREATE INDEX search_events_zero_idx  ON search_events (created_at) WHERE result_count = 0;

CREATE TABLE product_events (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_hash       CHAR(64)        NOT NULL,
  product_id       UUID            NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id       UUID            REFERENCES product_variants(id) ON DELETE SET NULL,
  event_type       product_event_t NOT NULL,
  source           event_source    NOT NULL DEFAULT 'DIRECT',
  search_event_id  BIGINT          REFERENCES search_events(id) ON DELETE SET NULL,  -- conversion attribution
  created_at       TIMESTAMPTZ     NOT NULL DEFAULT now()
);
CREATE INDEX product_events_product_idx ON product_events (product_id, event_type, created_at);
CREATE INDEX product_events_search_idx  ON product_events (search_event_id) WHERE search_event_id IS NOT NULL;
CREATE INDEX product_events_time_idx    ON product_events (event_type, created_at);

-- Pre-computed by the demand_intelligence job. The API only exposes rows where
-- unique_searchers >= DEMAND_MIN_USERS (k-anonymity threshold, default 5).
CREATE TABLE demand_aggregates (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grain              time_grain    NOT NULL,
  period_start       DATE          NOT NULL,
  cluster_id         INTEGER       NOT NULL REFERENCES query_clusters(id) ON DELETE CASCADE,
  search_count       INTEGER       NOT NULL DEFAULT 0,   -- search demand
  unique_searchers   INTEGER       NOT NULL DEFAULT 0,
  zero_result_count  INTEGER       NOT NULL DEFAULT 0,   -- unmet demand
  click_count        INTEGER       NOT NULL DEFAULT 0,
  cart_count         INTEGER       NOT NULL DEFAULT 0,
  purchase_count     INTEGER       NOT NULL DEFAULT 0,   -- purchase demand
  demand_score       NUMERIC(8,4),
  trend_change_pct   NUMERIC(8,2),                       -- vs previous period
  computed_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT demand_aggregates_unique UNIQUE (grain, period_start, cluster_id),
  CONSTRAINT demand_aggregates_counts_chk CHECK (
    search_count >= 0 AND unique_searchers >= 0 AND unique_searchers <= search_count
    AND zero_result_count BETWEEN 0 AND search_count
    AND click_count >= 0 AND cart_count >= 0 AND purchase_count >= 0)
);
CREATE INDEX demand_aggregates_period_idx ON demand_aggregates (grain, period_start DESC);

-- Daily sales per variant used for forecasting. Rows from real orders and
-- clearly-labelled synthetic rows are kept apart by `source`.
CREATE TABLE sales_daily (
  variant_id     UUID          NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  sale_date      DATE          NOT NULL,
  source         data_source   NOT NULL,
  quantity_sold  NUMERIC(12,2) NOT NULL DEFAULT 0,
  revenue        NUMERIC(14,2) NOT NULL DEFAULT 0,
  avg_unit_price NUMERIC(12,2),
  stock_on_hand  NUMERIC(12,2),
  PRIMARY KEY (variant_id, sale_date, source),
  CONSTRAINT sales_daily_chk CHECK (quantity_sold >= 0 AND revenue >= 0)
);

CREATE TABLE forecast_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target            forecast_target NOT NULL,
  model_name        VARCHAR(60)     NOT NULL,     -- seasonal_naive, xgboost, ets ...
  model_version     VARCHAR(30)     NOT NULL,
  params            JSONB           NOT NULL DEFAULT '{}',
  train_start       DATE            NOT NULL,
  train_end         DATE            NOT NULL,
  test_start        DATE,
  test_end          DATE,
  horizon_days      INTEGER         NOT NULL,
  metrics           JSONB           NOT NULL DEFAULT '{}',  -- {"mae":..,"rmse":..,"mase":..,"baseline_mae":..}
  uses_synthetic    BOOLEAN         NOT NULL,
  status            run_status      NOT NULL DEFAULT 'RUNNING',
  error             TEXT,
  started_at        TIMESTAMPTZ     NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ,
  CONSTRAINT forecast_runs_split_chk CHECK (train_end >= train_start AND (test_start IS NULL OR test_start > train_end)),
  CONSTRAINT forecast_runs_horizon_chk CHECK (horizon_days BETWEEN 1 AND 365)
);

CREATE TABLE forecast_results (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id          UUID          NOT NULL REFERENCES forecast_runs(id) ON DELETE CASCADE,
  variant_id      UUID          NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  forecast_date   DATE          NOT NULL,
  predicted       NUMERIC(14,2) NOT NULL,
  lower_bound     NUMERIC(14,2) NOT NULL,     -- e.g. 10th percentile
  upper_bound     NUMERIC(14,2) NOT NULL,     -- e.g. 90th percentile
  stockout_risk   NUMERIC(5,4),               -- P(demand > available stock) over horizon
  CONSTRAINT forecast_results_unique UNIQUE (run_id, variant_id, forecast_date),
  CONSTRAINT forecast_results_interval_chk CHECK (lower_bound <= predicted AND predicted <= upper_bound),
  CONSTRAINT forecast_results_risk_chk CHECK (stockout_risk IS NULL OR stockout_risk BETWEEN 0 AND 1)
);
CREATE INDEX forecast_results_variant_idx ON forecast_results (variant_id, forecast_date);

-- Labelled pairs for evaluating Smart Product Matching (and tuning its weights).
CREATE TABLE match_labels (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_product_id     UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  candidate_product_id  UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  label                 match_label NOT NULL,
  match_role            VARCHAR(40),           -- BLOUSE, LINING, CONTRAST, COORDINATE
  labelled_by           UUID        REFERENCES users(id) ON DELETE SET NULL,
  notes                 TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT match_labels_unique UNIQUE (source_product_id, candidate_product_id),
  CONSTRAINT match_labels_distinct CHECK (source_product_id <> candidate_product_id)
);

-- Labelled queries for evaluating Image Search (Precision@K).
CREATE TABLE image_search_eval (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  query_image_url     TEXT        NOT NULL,
  relevant_product_id UUID        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  relevance           SMALLINT    NOT NULL,     -- 0 = not relevant, 1 = similar, 2 = near-identical
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT image_search_eval_unique UNIQUE (query_image_url, relevant_product_id),
  CONSTRAINT image_search_eval_rel_chk CHECK (relevance BETWEEN 0 AND 2)
);

-- ---------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users','customer_profiles','addresses','sellers','categories','products','product_variants',
    'collections','carts','cart_items','coupons','orders','seller_orders','payments','shipments',
    'returns','refunds','reviews','disputes','query_clusters'
  ] LOOP
    EXECUTE format('CREATE TRIGGER %I_set_updated_at BEFORE UPDATE ON %I
                    FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t, t);
  END LOOP;
END $$;

-- inventory uses updated_at too
CREATE TRIGGER inventory_set_updated_at BEFORE UPDATE ON inventory
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

