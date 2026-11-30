# ThreadKart: Architecture & Design Decisions

Status: **Approved 19 Nov 2026.** Phase 1 implemented. Decisions marked ✅ were confirmed by the project owner.

---

## 1. Requirement analysis: gaps and conflicts found

| # | Gap / conflict in the spec | Resolution adopted |
|---|---|---|
| 1 | **Multi-vendor checkout isn't modelled.** One cart can contain fabric from 3 sellers, but the entity list has only `orders`. Each seller must fulfil, ship, cancel and refund *their part* independently. | Added **`seller_orders`**. One checkout creates one `orders` row (what the customer pays for), split into one `seller_orders` row per seller (what each seller fulfils). Statuses, shipments and cancellations live on `seller_orders`; `orders.status` is a roll-up. |
| 2 | Fabric is sold in **fractional metres** (2.5 m), but most e-commerce schemas use integer quantity. | All quantities are `NUMERIC(12,2)`. Variants carry `moq` and `qty_step` (e.g. MOQ 2 m, step 0.5 m). |
| 3 | "Retail and wholesale buyers": the spec doesn't say whether wholesale is a *user type* or a *pricing rule*. | **Pricing rule first**: anyone buying ≥ a tier's `min_quantity` gets the tier price (`price_tiers`). A buyer can optionally register as WHOLESALE with GSTIN (for B2B invoices). Keeps checkout logic single-path. |
| 4 | Where do price, MOQ, width, colour, stock live: product or variant? | On **variant**. Every product has ≥1 variant (a single default variant if no options). Inventory is per variant. |
| 5 | Order history must survive listing edits. | `order_items` stores **snapshots** (name, SKU, unit price, tax rate, line totals). The FK to the variant is kept only as a navigable link and is nullable. |
| 6 | Demand Intelligence vs privacy: "track searches" conflicts with "don't expose individual histories". | Event tables store **no user_id**, only `actor_hash = HMAC(secret, user_id or session_id)`. Unique counts still work; identity can't be recovered from the DB alone. The admin API only returns clusters with `unique_searchers ≥ DEMAND_MIN_USERS` (k = 5). |
| 7 | Required entities missing for listed features | Added: `auth_sessions`, `email_tokens` (auth), `product_fibres` (composition), `stock_movements` (stock history), `collections` (Discover), `coupons` (discounts), `order_status_history`, `payment_webhook_events` (idempotent webhooks), `refunds`, `returns`, `disputes` (complaints), `platform_settings`, `search_queries` + `query_clusters` (semantic grouping), `product_text_embeddings` (RAG), `sales_daily` (forecasting input, real vs synthetic), `forecast_results`, `match_labels` + `image_search_eval` (AI evaluation datasets). |
| 8 | "Forecasting with limited real data." A new marketplace has no history. | `sales_daily.source` = `ORDERS` or `SYNTHETIC`; `forecast_runs.uses_synthetic` is shown on every chart. Every model must beat a **seasonal-naive baseline** to be reported. |
| 9 | Tax rules unspecified. | `categories.tax_rate` (admin-configurable GST %). Computed per line and snapshotted. *Verify current GST rates for textiles before going live; they have changed recently.* |
| 10 | "Discover New Collections" must not become a personalised feed. | Pure rules over **marketplace-wide** data: new arrivals, aggregate trending (views/carts last 7 days), seasonal/festival windows (`collections.starts_at/ends_at`), admin curation, and a "category rotation" rail that always shows categories other than the one being browsed. No per-user model. |
| 11 | Who talks to the AI service? The spec allows ambiguity. | **Only the Node backend** calls FastAPI (internal network + shared service token). The browser never calls Python directly, so auth, rate limits and logging stay in one place. |
| 12 | Assistant could hallucinate prices/stock. | The LLM never writes product facts. Flow: LLM extracts structured filters → backend SQL + vector retrieval → LLM writes prose that references product IDs only → frontend renders product cards from **DB data**. Post-check rejects any ID not in the retrieved set. |

---

## 2. System architecture

```mermaid
flowchart LR
  subgraph Client
    FE[React SPA<br/>Vite + TS + Tailwind]
  end

  subgraph API["Node.js + Express (owns transactions)"]
    AUTH[Auth / RBAC]
    CAT[Catalogue & Search]
    CART[Cart / Checkout]
    ORD[Orders / Payments / Inventory]
    DASH[Seller & Admin APIs]
    EVT[Event tracking]
    AIGW[AI gateway]
  end

  subgraph AI["Python FastAPI (inference & analytics)"]
    IMG[Image search<br/>CLIP embeddings]
    ASSIST[Shopping assistant<br/>RAG + LLM]
    MATCH[Product matching<br/>colour + rules + embeddings]
    FC[Forecasting<br/>baseline / XGBoost]
    DI[Demand intelligence<br/>clustering + trends]
  end

  DB[(PostgreSQL 17<br/>+ pgvector)]
  CDN[(Cloudinary)]
  PAY[Razorpay sandbox]
  LLM[LLM API]

  FE -- HTTPS JSON, httpOnly cookie --> API
  AIGW -- internal HTTP + service token --> AI
  API -- read/write --> DB
  AI -- read catalogue, write AI tables --> DB
  API --> CDN
  FE -- direct signed upload --> CDN
  ORD <-- order create / webhook --> PAY
  ASSIST --> LLM
```

### Responsibilities and data ownership

| Component | Owns (writes) | Reads |
|---|---|---|
| Node backend | users, sellers, catalogue, carts, orders, payments, inventory, reviews, notifications, events, audit logs | everything it serves |
| FastAPI AI service | `image_embeddings`, `product_text_embeddings`, `search_queries.embedding/cluster_id`, `query_clusters`, `demand_aggregates`, `sales_daily(SYNTHETIC)`, `forecast_*` | catalogue + event tables (read-only) |

Enforced with **two Postgres roles** in Phase 1: `tk_app` (backend) and `tk_ai` (SELECT on catalogue/events, write only on AI tables).

### Communication examples

**Image search (implemented in Phase 5, see §11):** browser resizes/crops the photo → `POST /api/v1/ai/image-search` (Node: type/size validation, metadata stripping, rate limit) → `POST {AI}/v1/image-search` with the service token → FastAPI embeds the photo and runs a cosine k-NN over `image_embeddings` for the active model, groups hits by product → Node hydrates product cards from SQL (only ACTIVE listings of APPROVED sellers, live prices) → browser.

**Checkout (single DB transaction in Node):**
`BEGIN` → lock inventory rows `SELECT … FOR UPDATE` (sorted by variant_id to avoid deadlocks) → validate stock, MOQ, step → reserve → create order, seller_orders, items (snapshots) → create Razorpay order → `COMMIT`. Webhook `payment.captured` (signature verified, idempotent via `payment_webhook_events`) → convert reservation to SALE. Unpaid reservations expire after 15 min via a sweeper job.

---

## 3. Key technical decisions (✅ = confirmed by project owner)

| Area | Recommendation | Alternatives considered |
|---|---|---|
| ✅ Language | **TypeScript** for frontend and backend; **Python + FastAPI** for all AI services. TS pinned to **6.0.3** (typescript-eslint supports < 6.1). | Plain JS |
| ✅ Auth | 15-min JWT access token in memory + **rotating** refresh token in an httpOnly, SameSite=Strict cookie, SHA-256 hash stored, reuse detection, double-submit CSRF, server-side RBAC, **argon2id**. See §6. | Server sessions; localStorage tokens (rejected: XSS risk) |
| DB access | `pg` driver + hand-written SQL in a repository layer, plain-SQL migrations. You asked for SQL migrations, check constraints and pgvector, and an ORM would hide all three. | Prisma (weak pgvector/CHECK support), Drizzle/Kysely (good, but extra abstraction to learn) |
| Validation | **zod** schemas shared by FE forms and BE request validation | Joi, express-validator |
| ✅ Payments | **Razorpay Test Mode**: server-side signature verification of checkout callbacks, HMAC-verified idempotent webhooks, explicit CREATED → CAPTURED/FAILED state handling, reservation release on failure (Phase 3). | Stripe test mode |
| Keyword search | Postgres full-text (`tsvector`, weighted) + `pg_trgm` for typos. Later: hybrid with text embeddings. | Elasticsearch/Meilisearch (unnecessary at this scale) |
| Image embeddings | **open_clip ViT-B/32** (512-d). CLIP also embeds *text*, enabling "find fabric like 'pastel floral'" via the same index. | ResNet-50 / EfficientNet features (image-only), DINOv2 (better pure visual similarity; consider in evaluation) |
| Text embeddings | **paraphrase-multilingual-MiniLM-L12-v2** (384-d). Handles Hindi/Hinglish queries like "lal silk saree kapda". | all-MiniLM-L6-v2 (English only) |
| Clustering | ~~scikit-learn HDBSCAN on query embeddings~~ → **changed in Phase 8**: textile lexicon first, embeddings only to merge unknown words (see §14). Measured on the labelled set, embedding-only clustering scored F1 0.74 vs 0.95 for the hybrid, with precision 0.78 (it put different fabrics in one group). | HDBSCAN / agglomerative on embeddings (kept as the evaluated baseline) |
| Forecasting | Baselines (last week, same week last year, 8-week average) vs ridge regression vs a global **XGBoost** with lag/calendar/festival features; rolling-origin backtest (WAPE/MAE/RMSE/MASE/bias); a learned model is used only if it beats the best baseline by 2%. **Changed in Phase 9:** ranges come from simulated demand paths (level factor + negative binomial), calibrated on held-out weeks, instead of separate quantile models, so weekly ranges, 8-week totals and run-out risk are consistent. | Prophet (heavy dependency; optional comparison), quantile models |
| ✅ LLM | **Google Gemini via Google AI Studio**, an eligible free-tier model set by `GEMINI_MODEL`, behind a provider-agnostic `LLMProvider` interface (§7). Open-source models for every other AI module. | OpenAI, Claude, local LLM |
| State (FE) | **TanStack Query** for server state + **Zustand** for small client state (compare tray, UI) | Redux Toolkit |
| Charts | Recharts | Chart.js |
| Storage | Cloudinary (signed direct uploads); local-disk adapter in dev | S3 / R2 |
| Email | Nodemailer + Ethereal/Mailtrap in dev | Resend/SendGrid in prod |

---

## 4. Creative differentiators (✅ all five approved)

Scheduled phase for each is in ROADMAP §1b.

1. **Swatch ordering.** Order a ₹50 fabric sample before a 100 m bulk order. Implemented as a variant with `pack_label = 'Swatch 10×10 cm'` and MOQ 1. Real textile buyers do exactly this.
2. **Fabric requirement calculator.** "How many metres for a kurta / saree blouse / pair of curtains at 44″ width?" Converts to cart quantity respecting `qty_step`. Pure rules, no AI claims.
3. **Fabric Passport.** A consistent spec card (fibre composition bar, GSM scale from sheer → heavy, weave icon, care icons) on every product page and in Compare.
4. **"Why this matches" chips** in Product Matching (e.g. *complementary colour · same fibre family · suits blouse*). The explanation comes directly from the scoring terms.
5. **Sourcing Opportunity cards** for admins: *"412 unique searchers looked for 'organic cotton mulmul' in Oct, +68% vs Sep, 0 active listings."*

---

## 5. Folder structure

```
threadkart/                       npm workspaces monorepo (+ the Python ai-service)
├─ shared/                        @threadkart/shared: zod schemas, API types, pricing/MOQ helpers (FE + BE)
├─ frontend/                      React 19 + Vite + TypeScript
│  ├─ src/app/                    router (lazy seller/admin pages), providers, layouts
│  ├─ src/components/             design-system primitives, site header/footer
│  ├─ src/features/               account, admin, assistant, auth, catalogue, commerce, dashboard,
│  │                              forecasting, home, image-search, seller
│  ├─ src/lib/                    API client, formatters, sizedImage (Cloudinary delivery)
│  ├─ public/zod-jitless.js       keeps zod CSP-safe (no eval), loaded before the app
│  └─ Dockerfile                  build → Caddy image (deploy/Caddyfile)
├─ backend/                       Node 24 + Express 5 API
│  ├─ src/modules/<module>/       admin, ai, auth, catalogue, commerce, forecasting, health,
│  │                              notifications, orders, payments, reviews, seller, users
│  ├─ src/lib/                    tokens, passwords, storage, popularity refresh, TTL cache, …
│  ├─ src/middleware/             auth/RBAC, CSRF, rate limits, validation, uploads, errors
│  ├─ scripts/                    migrate, seed, seed-demo (demo:reset), create-admin, simulate-demand, perf/
│  ├─ tests/                      vitest + supertest against real PostgreSQL (incl. security.test.ts)
│  └─ Dockerfile                  multi-stage, non-root, production deps only
├─ ai-service/                    Python 3 + FastAPI (internal, service-token auth)
│  ├─ core/                       app factory, config, security, scheduler, serve
│  ├─ image_search/ shopping_assistant/ matching/ demand_intelligence/ forecasting/
│  ├─ tests/                      pytest
│  └─ Dockerfile                  ML=true|false build arg, non-root
├─ e2e/                           Playwright (desktop + mobile) against the running stack
├─ database/migrations/           0001–0011 plain-SQL up/down migrations
├─ database/seeds/                fictional sample catalogue: generate_catalogue.py (fabrics) +
│                                 garment_catalogue.py, render/ (SVG → Chromium image renderer),
│                                 images/ (rendered), photos/ (optional real photos, take precedence)
├─ deploy/                        Caddyfile, backup/backup.sh + restore.sh
├─ docs/                          architecture, ERD, roadmap, setup, security, performance,
│                                 deployment, evaluation/
├─ .github/workflows/             ci.yml (lint, tests, audits, E2E, images) · deploy.yml (SSH + rollback)
├─ docker-compose.yml             local development database
├─ docker-compose.prod.yml        production stack: db, migrate, backend, ai, web, backup
├─ .env.example · .env.production.example · .secrets.baseline
└─ README.md
```

## 6. Authentication & session security (implemented in Phase 1)

```mermaid
sequenceDiagram
  participant B as Browser (SPA)
  participant API as Express API
  participant DB as Postgres
  B->>API: POST /auth/login {email, password}
  API->>DB: argon2id verify (dummy hash if email unknown)
  API->>DB: INSERT auth_sessions(token_hash, family_id)
  API-->>B: 200 {accessToken} + Set-Cookie tk_rt (httpOnly, Strict, path=/api/v1/auth) + tk_csrf
  B->>API: GET /users/me  Authorization: Bearer <access>
  Note over B,API: 15 min later the access token expires (401 TOKEN_EXPIRED)
  B->>API: POST /auth/refresh  Cookie tk_rt + X-CSRF-Token
  API->>DB: SELECT ... FOR UPDATE; revoke old (ROTATED), insert new in same family
  API-->>B: new accessToken + new tk_rt
  Note over API,DB: A ROTATED token presented again means theft: revoke whole family, audit log
```

| Threat | Control |
|---|---|
| Password database leak | argon2id (19 MiB, t=2); auto-rehash on login when parameters change |
| Account enumeration | identical error + equal timing for unknown email vs wrong password; forgot-password always 202 |
| XSS stealing tokens | refresh token is httpOnly; access token only in memory (never localStorage) |
| CSRF | refresh cookie SameSite=Strict + path-scoped; Origin allow-list; double-submit `X-CSRF-Token`; all other endpoints use Bearer headers (not CSRF-able) |
| Stolen refresh token | rotation on every use + family revocation on reuse; only SHA-256 hashes stored |
| Concurrent tabs tripping reuse detection | client serialises refreshes with the Web Locks API + in-tab single-flight |
| Brute force | per-IP rate limits on login/register/reset (in-memory; Redis store at scale) |
| JWT forgery | HS256 pinned (`alg: none` rejected), issuer + audience checked |
| Privilege escalation | role only from DB/JWT, never request body; `requireRole` on every protected router; admins created only via CLI script |
| Password reset abuse | 30-min single-use token, newest-only, all sessions revoked after reset, audit logged |
| Open redirect after login | `?next=` accepts same-site relative paths only |

Known trade-off: a revoked session's access token stays valid until it expires (≤ 15 min). Suspension is enforced at the next refresh. Acceptable for this platform; can be tightened with a session check on sensitive admin actions in Phase 4.

## 7. LLM provider design (Gemini first, swappable)

```
ai-service/shopping_assistant/llm/
  base.py        class LLMProvider(Protocol): extract_filters(), generate_grounded_answer()
  gemini.py      GeminiProvider (google-genai SDK; model from GEMINI_MODEL)
  fake.py        deterministic provider for tests/CI (no network, no quota)
  factory.py     get_provider(settings.LLM_PROVIDER)
```

* The LLM is used for **two narrow tasks only**: turning a question into structured filters (JSON schema output) and writing a short answer that cites product IDs from the retrieved set. Prices, stock and names are rendered from the database, never from model text.
* Gemini rate limits are applied per project, not per API key, and the active limits are listed in Google AI Studio. The assistant therefore caches identical queries, degrades to plain filtered search when the quota is exhausted (HTTP 429), and the "Sourcing suggestions" summaries run as a nightly batch, not per page view.
* Privacy: on the free tier, Google states that submitted content is used to improve its products. So **no personal data is sent to the LLM**: only the shopper's query text and anonymised catalogue fields. This is documented in the privacy notice.
* Tests and CI use `FakeProvider`, so no API key is needed to run the suite.

## 8. Catalogue search & discovery (implemented in Phase 2)

**Search pipeline** (`backend/src/modules/catalogue`)
1. Normalise text (lower-case, strip punctuation) and reduce tokens to `[a-z0-9]` so no user input can inject tsquery operators.
2. Expand each token with textile synonyms and Indian spelling variants (`banarsi → banarasi`, `kanjeevaram → kanjivaram`, `chicken/chikan → chikankari`, `flower → floral`, `sari → saree`, …).
3. **Progressive matching**, stopping at the first that finds anything:
   - `exact`: every word (or a synonym) matches the weighted `search_tsv` (name > material/pattern/weave > description)
   - `fuzzy`: `pg_trgm` word similarity to product, seller or category name (typos like "linnen")
   - `any`: at least one word matches
   The response's `matchMode` drives an honest UI notice ("showing similar spelling…").
4. Relevance = `ts_rank_cd + word_similarity`; other sorts: popular (30-day weighted events), newest, price.

**Facets** are computed over the text/category result set before refinements, so the filter panel shows what else is available.

**Scale note:** at ~160 products every query is a few ms. Beyond ~50k products: use the trigram operator `<%` with its GIN index instead of the similarity function, add a materialised per-product price/stock summary, and cache popularity scores.

**Analytics captured from day one** (for Phase 8):
| Table | What | Privacy |
|---|---|---|
| `search_events` | keyword searches incl. zero-result ones, filters, result count | HMAC actor hash; repeat searches by the same actor within 30 min count once; page 2+ not logged |
| `search_queries` | distinct normalised query strings (embedded and clustered in Phase 8) | no personal data |
| `product_events` | VIEW / COMPARE_ADD (+ cart and purchase in Phase 3), source, linked search | attribution to a search only when it belongs to the same actor |

**Discover New Collections**: rules over marketplace-wide data only. See `discover.service.ts` header. The client may send `exclude=<recent top categories>` from `sessionStorage` so the spotlight points elsewhere; the server stores nothing about it.

**Sample data honesty**: fictional sellers (`is_sample`), generated placeholder swatches (alt text says "illustrative swatch"), no reviews or ratings, synthetic browsing events flagged `is_synthetic` and excluded unless `INCLUDE_SYNTHETIC_EVENTS` (off in production); the UI labels Trending as "based on sample activity" when only synthetic data exists.

## 9. Commerce, inventory & payments (implemented in Phase 3)

### Order lifecycle
```mermaid
stateDiagram-v2
  [*] --> PENDING: checkout (stock RESERVED, gateway order created)
  PENDING --> CONFIRMED: payment CAPTURED + verified (reserved -> SOLD)
  PENDING --> CANCELLED: customer cancels / reservation expires (stock RELEASED)
  CONFIRMED --> PROCESSING: seller (Phase 4)
  PROCESSING --> SHIPPED: seller (Phase 4)
  SHIPPED --> DELIVERED: seller / courier (Phase 4)
  CONFIRMED --> CANCELLED: customer, before dispatch (restock + refund)
  PROCESSING --> CANCELLED: customer, before dispatch (restock + refund)
  DELIVERED --> RETURN_REQUESTED: customer, within 7 days
```
Status lives on each **seller order** (every seller ships separately); the order's status is a roll-up.

### Inventory correctness
| Mechanism | Purpose |
|---|---|
| `SELECT … FOR UPDATE` on inventory rows **in variant-id order** | serialises concurrent checkouts on the same stock without deadlocks |
| `CHECK (quantity_reserved <= quantity_on_hand)` | the database itself refuses to oversell, even if application code is wrong |
| Reserve at checkout → convert to SALE on capture → RELEASE on cancel/expiry | stock is never sold twice and never lost to abandoned checkouts |
| `stock_movements` ledger row for every change | audit trail; inventory can be reconstructed |
| Expiry sweeper (`expirePendingOrders`, every 60 s, `SKIP LOCKED`) | releases holds after `RESERVATION_MINUTES` (15); safe with several instances |
| **Tested**: two shoppers racing for the last 10 m with 6 m each | exactly one checkout succeeds; reserved = 6 ≤ 10 |

### Payment security
| Threat | Control |
|---|---|
| Forged "payment success" from the browser | `/payments/verify` recomputes `HMAC_SHA256(order_id + "\|" + payment_id, key_secret)` using the order id **stored on our side**, then fetches the payment from the gateway |
| Re-using a genuine signature from a cheap order on an expensive one | verification is bound to the stored gateway order of *this* order → rejected (tested) |
| Authorized but not captured payment | not treated as paid; order stays PENDING until a `payment.captured` webhook |
| Forged / replayed webhooks | HMAC over the **raw body** (route mounted before the JSON parser); `UNIQUE(provider, event_id)` makes processing idempotent |
| Amount tampering | captured amount must equal the stored order total in paise |
| Double charge / double click | client idempotency key → `UNIQUE(user_id, idempotency_key)` returns the same order |
| Payment completes after the hold expired | order stays CANCELLED and the payment is **refunded automatically** (`LATE_PAYMENT`) |
| Card data | never touches ThreadKart; Razorpay Checkout handles it |

**Providers:** `RazorpayProvider` (real API; test keys in development) and `MockProvider` (offline development/CI). The mock uses the same signature formulas, so tests exercise the production verification code. The mock refuses to start in production.

### Money rules (`backend/src/lib/pricing.ts`)
Prices are GST-inclusive (GST extracted per line at the category rate) · wholesale tier chosen by quantity · shipping per seller: free ≥ ₹999, ₹40 swatch-only, else ₹79 · coupons are platform-funded, applied to goods value and allocated to sellers proportionally (exact to the paisa) so partial cancellations refund the right amount · swatches: seller-set flat price, quantity 1, max 5 per order, not returnable, do not draw down metre stock.

**Simplifications to revisit before real use:** GST on shipping and CGST/SGST vs IGST split are not computed (the invoice says so); refunds for cancelled parts are issued immediately rather than after seller confirmation; in-memory rate limiting.

## 10. Seller & admin dashboards (implemented in Phase 4)

### Roles and isolation
- `/api/v1/seller/*` runs `authenticate → requireRole('SELLER') → loadSeller`; every query is scoped by the seller id taken from the **token**, never from the request. Another seller's product, stock or order returns **404** (not 403), so ids can't be probed.
- `requireActiveSeller` blocks writes for SUSPENDED sellers; reads stay available so they can still see orders and data.
- `/api/v1/admin/*` is ADMIN-only. Every state-changing admin action, and every view of a private seller document, writes an `audit_logs` row with before/after values, actor and IP. Admins can't suspend themselves or other admins.

### Listing lifecycle
`DRAFT → (submit: seller APPROVED + ≥1 photo) → PENDING_REVIEW → APPROVE → ACTIVE` · `REJECT → REJECTED → edit + resubmit` · `TAKEDOWN: ACTIVE → REJECTED` · `archive ↔ restore (as DRAFT)`.
Variants are **deactivated, never deleted**, because order items and stock movements reference them. The slug is regenerated only while DRAFT, so live URLs stay stable. Opening stock is accepted only for new variants; later changes go through the stock ledger.

### Uploads
`multer` (memory, 5 MB) → `detectType` (magic bytes: JPEG/PNG/WebP/PDF; anything else 415) → `imageSize` (≥300 px) → `stripMetadata` (JPEG APP1–APP15 + COM segments; PNG eXIf/tEXt/iTXt/zTXt/tIME chunks) → storage driver. Keys are random UUIDs; the local driver rejects keys that could escape its directory.

### Fulfilment & returns
Seller transitions: `CONFIRMED → PROCESSING | SHIPPED`, `PROCESSING → SHIPPED` (carrier + tracking required, creates a shipment), `SHIPPED → DELIVERED`. The order's overall status is rolled up from its seller orders.
Returns: `REQUESTED → APPROVED → (parcel received) REFUNDED` or `REQUESTED → REJECTED` (reason required). Receiving restocks the variant through the ledger (`RETURN` movement) and refunds `line_total / quantity × returned quantity` via the payment provider. A seller order becomes RETURNED only when every item came back in full; a partial return leaves it DELIVERED, with the refund shown on the order.

### Analytics
Seller analytics count goods value of paid seller orders (not PENDING/CANCELLED) in the chosen window, with refunds shown separately. The admin overview shows platform totals only. Neither shows any individual customer's browsing; sellers see a buyer's first name and city in lists and the full address only on the order they must ship.

### Charts
One series per chart, so no legend is needed; the title names it. The series colour `#4a5bb0` passed the palette validator (lightness band, chroma floor, ≥3:1 contrast on white). Each chart has a "Show as table" view with the exact numbers.

## 11. Photo search (implemented in Phase 5)

```mermaid
flowchart LR
  B[Browser<br/>crop + resize to 1024px<br/>re-encode JPEG] -->|multipart| N[Node API<br/>magic-byte check, EXIF strip<br/>12/min per IP]
  N -->|X-Service-Token| A[FastAPI AI service]
  A --> E[Embedder<br/>CLIP ViT-B/32 or fabric descriptor]
  E --> V[(image_embeddings<br/>pgvector HNSW per model)]
  V -->|top 200 images| A
  A -->|best photo per product, colours| N
  N -->|ACTIVE products, live prices| B
  I[Indexer every 30 s] -->|images without embeddings| V
  I -->|GET /media/... or Cloudinary| N
```

### Two embedders, one column
| | CLIP ViT-B/32 (laion2b) | Fabric descriptor v1 |
|---|---|---|
| Role | Primary | Measured baseline + degraded fallback |
| What it is | Pretrained vision transformer (open_clip), zero-shot | Hand-engineered: Lab colour histogram, 4×4 colour layout, multi-scale LBP texture, gradient orientations, Fourier spectrum; block weights tuned on a validation split |
| Needs | torch + ~600 MB weights | numpy + Pillow only |
| `model_name` | `clip-vit-b-32-laion2b` | `fabric-descriptor-v1` |

Both output L2-normalised 512-d vectors, so they share `VECTOR(512)`. Vectors of different models are never compared: every query filters on `model_name`, and migration 0006 gives each model its own **partial** HNSW index. Switching models only requires the indexer to fill the other model's rows.

If CLIP can't load and `IMAGE_EMBEDDER_FALLBACK=true`, the service starts with the descriptor, `/status` reports `degraded`, and the UI says it is using basic matching. It never pretends to be CLIP.

### Indexing (pull, not push)
The indexer asks the database which `product_images` lack an embedding for the active model, fetches them, embeds and upserts with the dominant colours. There is no queue to lose events: a photo uploaded while the AI service was down is indexed on the next pass. Failures back off exponentially (1, 2, 4, 8 min) and stop after 5 attempts (`image_embedding_failures`). Deleting an image cascades to its embedding. Drafts are indexed too; the API only ever returns ACTIVE listings, so a listing becomes searchable the moment it is approved.

### Safety and privacy
- The AI service binds to 127.0.0.1 and requires the shared token (constant-time comparison). Browsers never call it.
- The indexer fetches only `/media/...` from the API or https URLs on allow-listed hosts, with no redirects, a 10 s timeout and a 10 MB cap (SSRF protection).
- Decoding refuses non-JPEG/PNG/WebP and decompression bombs (40 MP cap).
- The shopper's photo is resized and re-encoded on their device, stripped again by Node, held in memory for one request and never stored or logged. The analytics event stores only the detected colour families and the result count, under the usual HMAC actor hash.

### Ranking and confidence
200 nearest images → best image per product → up to 60 products → hydrated, filtered (category subtree, max price, in stock) → 48. Similarity is shown relative to the best hit, because raw cosine values differ between models. A "no close match" notice appears when the top score is below the model's threshold (calibrated in `docs/evaluation/image-search.md`).

### Evaluation
`python -m image_search.evaluate` simulates phone photos of catalogue fabrics and reports Recall@k, MRR, exact-variant accuracy, attribute precision and open-set separation on a held-out TEST split. See `docs/evaluation/image-search.md` for the numbers and limitations.

## 12. Fabric assistant (implemented in Phase 6)

```mermaid
sequenceDiagram
  participant B as Browser (chat)
  participant N as Node API
  participant A as AI service
  participant G as Gemini
  participant DB as PostgreSQL
  B->>N: message + last turns + previous filters
  N->>A: /v1/assistant/understand
  A->>A: redact personal data, rule parser
  opt words the rules don't know (hybrid mode)
    A->>G: JSON-schema extraction (enums = catalogue vocabulary)
  end
  A-->>N: intent + filters (+ semantic candidates)
  N->>DB: same search engine as /search, filters loosened step by step if empty, RRF fusion
  N->>A: /v1/assistant/answer with DB facts (P1…P8)
  A->>A: BM25 over fabric guides (K1…)
  A->>G: grounded answer (facts as JSON data)
  A->>A: grounding check (citations, prices, links)
  A-->>N: reply (ai or basic)
  N-->>B: reply + product cards from DB + sources + "see all" link
```

### Design choices
- **The LLM never states catalogue facts on its own authority.** Cards (name, price, stock) are rendered from the database. The reply is checked: unknown `[P#]/[K#]` citations are removed, links/phones/e-mails stripped, and **any rupee amount that is not a supplied price, the shopper's own budget or a platform policy amount rejects the whole reply**. The rule-based reply is used instead, and the UI labels it.
- **Hybrid understanding.** A deterministic lexicon (English, Hinglish, Indian fabric and craft names, price/quantity/GSM patterns) handles most messages in ~1 ms. Gemini is called only when the rules leave unknown words, the message is long, or it looks off-topic. This saves the free-tier quota and keeps the assistant useful when Gemini is down. `ASSISTANT_EXTRACTOR=llm|rules` forces either path.
- **Structured output.** Gemini answers in JSON constrained by a schema whose enums are exported from the TypeScript constants (`npm run export-vocab`; a backend test fails if `vocab.json` is stale). Responses are validated again with stricter pydantic models.
- **Retrieval.** Filters map 1:1 to `/search` parameters (new: `usage`, `occasion`), so "See all" opens the same results. With text embeddings enabled, semantic candidates that also pass the filters are fused with keyword ranks (reciprocal rank fusion, k = 60). If nothing matches, filters are loosened in a fixed order (fabric name → occasion → colour → pattern → weight → budget +30% → minimum order → garment) and the reply says what was loosened.
- **Knowledge base.** 15 short original guides (`ai-service/shopping_assistant/knowledge/*.md`): fabric types, GSM, care, quantities, print techniques, shipping/returns. Policy numbers are placeholders filled from the code's constants, so the assistant can't quote a stale fee.
- **Conversation state** lives in the browser tab (sessionStorage). The server is stateless; the client sends the last 8 turns and the previous filters.

### Safety and privacy
- Messages are limited to 500 characters; 20 messages per 10 minutes per user (or IP).
- E-mail addresses, phone numbers and 6+ digit numbers are replaced before any LLM call (Google may use free-tier content to improve its products).
- Seller-written descriptions are passed as JSON data, and the prompt says to ignore instructions inside them; obvious injection phrasing ("ignore your instructions", "system prompt") is classified off-topic by the rules.
- Analytics store the understood filters and result count (search type `ASSISTANT`), never the message text.
- 429/timeouts switch Gemini off for 60 s (circuit breaker); identical requests are cached for 10 minutes.

### Evaluation
`python -m shopping_assistant.evaluate` scores intent and filter extraction on a labelled DEV/TEST set; `--llm --answers` adds Gemini and measures how often its answers pass the grounding checks. See `docs/evaluation/shopping-assistant.md`.

## 13. Product matching (implemented in Phase 7)

Every product page shows two rows under the main details:

- **Pairs well with**: fabrics to make *alongside* this one (a dupatta or palazzo fabric for a kurta, a blouse for a saree, cushion fabric for curtains).
- **More like this**: alternatives with a similar look, fibre, weight and use, preferably from other sellers.

Each card has a **Why this matches** toggle listing up to three reasons.

```
Browser ──GET /api/v1/products/:id/matches?colour=#RRGGBB──► Node
Node ──POST /v1/matching/complements + /similar (X-Service-Token)──► AI service
AI service: ProfileStore (ACTIVE products of APPROVED sellers, 60 s cache)
            + mean image vector per product (pgvector or memory index)
            → interpretable scores + reasons
Node: hydrate IDs from the DB (price, stock, seller), drop out-of-stock items → cards
```

### Scoring (interpretable by construction)
Scores are weighted sums of named components in [0, 1]. **Every reason shown to the shopper is generated from a component that actually contributed to the score**, never written afterwards.

| More like this | Weight | Pairs well with | Weight |
|---|---|---|---|
| visual (image-vector percentile) | .25 | colour harmony | .35 |
| material (fibre overlap) | .15 | pattern balance (plain ↔ print) | .20 |
| pattern | .12 | weight suits role (lining lighter, jacket heavier) | .15 |
| colour (ΔE in CIE Lab) | .12 | shared occasion | .15 |
| GSM closeness | .08 | fibre compatibility | .10 |
| price closeness | .08 | price band | .05 |
| usage overlap | .10 | | |
| same category | .10 | | |

- **Colour harmony** is computed in CIE Lab: hue difference ≥135° → complementary, ≥95° → split-complementary, otherwise tonal / analogous / same; low-chroma colours count as neutral. **Linings prefer same, tonal or neutral colours** (a contrasting lining shows through), a rule added after the first evaluation.
- **Roles.** A usage → complement map (kurta → dupatta, palazzo/trouser; saree → blouse, petticoat lining; lehenga → dupatta, choli, lining; curtains → cushion, upholstery, bedding …) decides which candidates are eligible and the label on the card ("As a dupatta in Peach").
- **Selected colour.** The shopper's chosen variant colour is sent as `?colour=`, so the suggestions change when they switch from Ivory to Maroon.
- **Diversity.** At most two suggestions per seller; for "pairs well with" a small same-seller bonus (+0.04) reflects combined shipping.
- **Visual similarity** uses the Phase 5 image vectors (CLIP on your machine; the fabric descriptor in the sandbox). Similarities are converted to tie-averaged percentiles so the scale doesn't depend on the embedder.

### Reliability
`/products/:id/matches` never fails the product page: if the AI service is unavailable it returns `{ available: false }` and the section is hidden. Responses are `Cache-Control: private, max-age=60`. Clicks are logged as product events with source `MATCHING` (no extra personal data).

### Evaluation and feedback loop
- `python -m matching.label_sheets` draws blind image pairs (matcher picks mixed with eligible random baselines, no scores or source shown); `python -m matching.evaluate` reports precision@3 vs baseline with Wilson intervals, score ROC-AUC and per-component AUC → `docs/evaluation/product-matching.md`.
- **Admin → Catalogue → Match quality** lets staff label live suggestions GOOD/POOR (`match_labels`, audited as `MATCH_LABEL`). With ~100 labels per feature the weights can be re-fitted from data instead of hand-set.

## 14. Demand intelligence and sourcing suggestions (implemented in Phase 8)

Admin → **Demand intelligence** answers three different questions and keeps them apart, because a search is not a purchase intention:

| Kind | Question | Source |
|---|---|---|
| Search demand | What do people look for? | distinct searchers per demand group (keyword, assistant and photo searches) |
| Unmet demand | What can't they find? | searches with no results, results matching only some words, or an assistant request that had to be loosened; plus groups with **no matching listing** |
| Purchase demand | What do they buy? | paid orders (`PURCHASE` events) by category, material, design and colour |

```
search_events ──(hourly job in the AI service)──► demand groups (query_clusters), per-event cluster_id
      │                                             weekly/monthly demand_aggregates (+ trend test)
      │                                             demand_opportunities (sourcing suggestions)
      ▼
Node admin API: aggregates over complete weeks, k-anonymity in SQL ──► React dashboard
```

### Grouping similar searches ("floral cotton fabric" = "cotton flower print" = "phool print suti kapda")
1. **Textile lexicon** (shared with the assistant): fibres, crafts and fabric names, patterns, properties (organic, blackout), garments, colours, English + Hinglish + Indian spelling variants; conservative typo correction (same first letter, 1–2 edits, unique best match).
2. **Group key** = what a sourcing manager would source: craft/fabric name (else fibre or blend) + design + property + *unknown words*. Colour and garment are facets of the group ("most asked-for colours"), not separate groups. A craft absorbs the fibre (Chanderi silk and Chanderi cotton are both Chanderi).
3. **Embeddings** merge groups that differ only in words the lexicon doesn't know: spelling variants with character n-grams ("bambo" → bamboo), synonyms with the multilingual sentence model when installed ("lyocell" ~ tencel). Groups with conflicting fibres or patterns are never merged, and an unknown word never disappears into a group that lacks it ("cotton bamboo" stays separate from "cotton").
4. Group ids are stable (`cluster_key` is unique), so weeks and months can be compared.

Evaluation (`python -m demand_intelligence.evaluate`, 178 labelled queries, thresholds chosen on DEV, reported on TEST): exact text F1 0.64, embedding-only clustering 0.74, lexicon 0.945, **hybrid 0.95 with precision 1.0**. See `docs/evaluation/demand-intelligence.md`.

### Trends
Distinct searchers this period vs the previous period(s): a one-sided conditional binomial test (p < 0.05) **and** at least +25% **and** at least k people → *rising*; no previous searchers → *new*. Simulated steady demand is flagged as rising 2–4% of the time.

### Sourcing suggestions
For each group with ≥ k searchers in the last `DEMAND_WINDOW_WEEKS` complete weeks, the job measures current **supply** (active listings of approved sellers whose fibre, craft, pattern and text match the group; how many are in stock) and classifies:

| Kind | Rule |
|---|---|
| Source new | no matching listing |
| Restock | at most half of the matching listings are in stock |
| Expand range | ≤ 5 listings and (≥ 30% unmet or rising/new) |
| Improve listings | ≥ 3 listings, ≥ 10 clicks, click→cart below half the marketplace rate |

Score = 0.35·demand (log-scaled searchers) + 0.30·unmet share + 0.20·growth + 0.15·supply gap. Each suggestion stores its **evidence** (the numbers). Its sentence comes from a template; if Gemini is configured, Gemini may reword it from the evidence only, and the reply is rejected if it contains any number not in the evidence, a price or a link.

### Privacy (enforced in the API, not the UI)
- No user ids in events (`actor_hash` = HMAC), no endpoint returns an event or a per-person sequence.
- **k-anonymity**: every group, week, month, facet value, wording, previous-period count and suggestion shown is computed over at least `DEMAND_MIN_USERS` (default 5) distinct people; below that it is withheld (`null`) or left out. A change % is not shown when the base is withheld (it would reveal it).
- Exact wordings are shown only when ≥ k different people typed exactly that text; long digit runs are masked anyway.
- Windows are whole Monday–Sunday weeks ending at the last complete week, so numbers change once a week (limits differencing between overlapping windows).
- Simulated demo events (`npm run demand:simulate`) are flagged `is_synthetic`; the dashboard excludes them by default and labels the view when they are included.

### Attribution (search → view → cart → purchase)
Product links carry the search event id. A view, cart add or wishlist add is linked to a search only if that search was made by the same signed-in user **or the same browser** (anonymous cookie), so a search made before signing in still counts and nobody can inflate another search's conversion. The tab remembers the link in sessionStorage so it survives the sign-in redirect. A paid order line inherits the source and search of that shopper's latest add-to-cart of the same variant (last touch, 30 days).

## 15. Price and demand forecasting (implemented in Phase 9)

Sellers: **Demand forecasts** (which products may run out, expected demand with a likely range, why). Admins: **Forecasting** (how the models compare, whether the ranges are honest, marketplace outlook, price trends).

```
orders ──(daily refresh)──► sales_daily (ORDERS)            python -m forecasting.synth ──► sales_daily (SYNTHETIC, labelled)
                              └──────────── one source per run, never mixed ────────────┘
AI service, daily or "Run now": weekly series per product → rolling-origin backtest of 5 models → choose →
  calibrate ranges on held-out weeks → forecast 8 weeks → simulated paths → ranges, totals, run-out risk
  → forecast_runs / forecast_results / forecast_product_summaries; price index per fibre → PRICE run
Node API: seller sees own products only; insights written from the numbers ("may", "likely range", "assuming no new stock")
```

### Data
- **Real history** is rebuilt from paid, non-cancelled order lines on every run (swatches excluded; returns still count as demand).
- **Synthetic history** (`python -m forecasting.synth`, refuses in production) is used only until real orders cover `FORECAST_MIN_REAL_WEEKS` (26) weeks across 10+ products. Every run records `uses_synthetic`; seller and admin pages say "Demo forecast" prominently. The simulator's mechanisms are documented in `forecasting/synth.py`: festivals, wedding/summer/winter seasons, promotions with price elasticity, lumpy and wholesale orders, restocking and censored sales.
- Weeks run Monday–Sunday (IST); forecasts are per product (all colours), in its unit (metres or pieces), for the current week and the 7 after it.

### Models and choice
Five models answer the same question (sales in week t+h, h = 1..8, standing at the end of week t): last week repeated, same week last year, 8-week average, ridge regression, and a global XGBoost model (Tweedie loss) with lags, rolling means, last-year values, price-vs-usual, stock-out days, fibre/category, and calendar features (weeks until Diwali, Navratri, Raksha Bandhan, Holi, Eid; wedding season; summer; winter). Rolling-origin backtest: 6 origins, 4 weeks apart; models only ever train on weeks up to each origin (tested). **A learned model is used only if its WAPE beats the best baseline by at least 2%**, otherwise the simpler model is used; `FORECAST_MODEL` can force one.

On the synthetic data, the learned models are within about 1–2% of the 8-week average on overall WAPE, so the average is used. Lumpy weekly orders dominate the error. But the calendar removes most of the under-forecast before Diwali (bias −16% → −4%; silk −24% → −3%). That is why `FORECAST_MODEL=xgboost` is offered. See `docs/evaluation/forecasting.md`.

### Uncertainty and run-out risk
2,000 simulated demand paths per product: a shared level factor (the forecast may be too high or low overall) × negative-binomial weekly noise. The two parameters are chosen on the earlier half of the backtest so that single weeks *and* 8-week totals land inside the 80% range about 80% of the time, then checked on the later half (77–80%). From the same paths: weekly 10th/50th/90th percentiles, the 8-week total range, and **P(cumulative demand > today's stock)**, assuming no new stock arrives. A product is high risk at ≥ 50%, medium at 20–50%.

### Price trends
Matched-listing index per fibre: each listing's weekly selling price divided by its own usual price, median across listings, shown at today's median listing price. A plain weekly median was tried first and got silk's trend sign wrong (mix effect). Weeks with fewer than 3 sellers are not published. The trend is a Theil–Sen slope over 26 weeks with an 80% range; the projection is labelled "a description of the recent past, not a price prediction". On synthetic data it recovers the planted inflation (cotton +6.0% vs +6%, silk +5.2% vs +5%).

### Seller insights (templated from numbers, `insightsFor`)
Run-out risk with the week it passes 50% and the extra stock that would cover a high-demand (90th percentile) outcome; slow-moving stock (> 26 weeks of cover); demand up/down ≥ 20% vs the last 8 weeks with the likely range; busiest expected week and its reason (festival/season); price vs the median listing of the same fibre (context only); short history warning. No insight promises an outcome.



## 16. Testing, performance and deployment (Phase 10)

### Test layers
| Layer | Tool | Count | What it covers |
|---|---|---|---|
| Backend integration | vitest + supertest, real PostgreSQL | 147 | auth, RBAC, catalogue, cart/MOQ/stock, checkout, payments + webhooks, orders, dashboards, demand, forecasting, **security** (route matrix, injection, headers, CORS, config guard) |
| Frontend unit/component | vitest + Testing Library | 52 | guards, forms, pricing/metre logic, charts, image URLs |
| AI service | pytest | 129 (+2 pgvector tests run in CI) | every module, evaluation helpers, service-token on every route |
| End-to-end | Playwright, desktop + Pixel 7 | 17 | shopper journey to paid order, failed payment, seller listing → admin approval → search, access control, all dashboards, AI features, mobile layout overflow guard |

### Authorisation matrix
`security.test.ts` reads every route from the router source files, classifies it (public, any user, customer, seller, admin) and checks 401/403 for every route × wrong caller. An unclassified new route fails CI. The AI service has the same "every route needs the token" test.

### Performance
Popularity is a materialised view refreshed every 10 minutes; listings rank a page of ids with light joins and build cards only for that page; rankings, totals and facets are cached 60 s (cards always live). At ~20,000 synthetic listings, browse went from 41 to ~730 requests/s in the sandbox. Details: [PERFORMANCE.md](PERFORMANCE.md).

### Deployment
One VM, Docker Compose, Caddy (automatic HTTPS, strict CSP), migrations as a one-off container, daily verified `pg_dump` with retention, GitHub Actions building images to GHCR and deploying over SSH with a health check and automatic rollback. Details: [DEPLOYMENT.md](DEPLOYMENT.md), threat model and controls: [SECURITY.md](SECURITY.md).


## 17. Garments, sizes and the demo world

- **Variants** are colour (+ optional design) + optional **size** (`product_variants.size_label`, migration 0010). Fabric, sarees and dupattas have no size. The product page groups variants into colour swatches and size buttons (`variantChoices` in `shared`). Garments need an explicit size choice before *Add to cart*. Order lines snapshot the label ("Maroon · Size M"), so invoices and history keep it even if the listing changes.
- **Images** of the sample catalogue are original illustrations: SVG scenes built in Python (`database/seeds/render/`), rasterised to 640 px JPEGs by headless Chromium. They're labelled as illustrations in the UI. Real photos placed in `database/seeds/photos/` are served first, with no re-seed.
- **`npm run demo:reset`** (`backend/scripts/seed-demo.ts`) rebuilds the catalogue, then drives the real API in-process (register → cart → checkout → test payment → seller ships → delivered, plus cancellations, failed payments, returns, a dispute and reviews). It then shifts each order's timestamps back by a set number of days, so dashboards show a 90-day history. Everything belongs to `@demo.threadkart.local` customers and is removed on the next run. Production is refused outright.
- **The busier demo** adds seller applicants (with SAMPLE PDFs uploaded through the real document endpoint), listings submitted for review, and admin decisions made through the admin API by a sample admin, so every queue and the audit log have real entries. It finishes by asking the AI service to recompute demand and run a forecast.
- **Real photos** (`backend/scripts/fetch-photos.ts`) are optional: Pexels photos land in `database/seeds/photos/` with `CREDITS.json`; the seed stores the credit in the image's alt text ("photo by … on Pexels"), and the product page turns that into a caption (`frontend/src/features/catalogue/image-note.ts`).
