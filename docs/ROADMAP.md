# ThreadKart: Roadmap, Dependencies & Progress

## 1. Phase dependency graph

```mermaid
flowchart TD
  P0[P0 Planning & schema] --> P1[P1 Foundation: auth, RBAC, UI kit]
  P1 --> P2[P2 Catalogue, search, filters]
  P2 --> P3[P3 Cart, checkout, payments, orders]
  P2 --> P4[P4 Seller & admin dashboards]
  P3 --> P4
  P2 --> P5[P5 Image search]
  P2 --> P6[P6 Shopping assistant]
  P5 --> P7[P7 Product matching]
  P2 --> P8[P8 Demand intelligence]
  P6 -. unmet-demand events .-> P8
  P3 --> P9[P9 Forecasting]
  P4 --> P9
  P7 --> P10[P10 Testing & deployment]
  P8 --> P10
  P9 --> P10
```

Why this order:
* **Search event tracking is switched on in P2**, not P8, so that by the time Demand Intelligence is built there are weeks of (dev/seeded) data to analyse.
* **P5 before P7**: matching reuses the image embeddings and colour extraction from image search.
* **P9 last among AI modules**: it needs orders from P3 (plus labelled synthetic history).
* **Seed data (P2) must include ~150–300 products with real fabric photos** (own photos or properly licensed images). The AI modules are only as good as this catalogue.

## 1b. Approved extra features: where each one lands

| Feature | Phase | Why then | What "done" means |
|---|---|---|---|
| Standardised textile specification card ("Fabric Passport") | **P2** | Needs the product catalogue | Same component on product page + compare view: fibre-mix bar from `product_fibres`, GSM scale (sheer → heavy), weave, width, care icons; missing values shown as "Not specified", never guessed |
| Fabric metre requirement calculator | **P2** (tool page + product page), **P3** (add-to-cart) | Pure rules; needs variant width and `qty_step` | Garment presets (kurta, saree blouse, salwar set, shirt, curtains) × fabric width → metres, rounded up to the seller's step; formulas documented and unit-tested; labelled as an estimate |
| Sample swatch ordering | **P3** ✅ | Needs cart, checkout and inventory | Implemented as a per-variant `swatch_price` (simpler for sellers than a separate variant): quantity 1, max 5 per order, no tier pricing, own cheaper shipping |
| "Why this matches" explanations | **P7** | Generated from the matching score itself | Each suggestion lists its top scoring factors (e.g. *complementary hue (ΔE 32) · same fibre family · suits blouse*) taken directly from the score terms, not written by an LLM |
| AI-powered sourcing suggestions (admin) | **P8** | Needs search/zero-result aggregates | Rule-based opportunity score (unique searchers, zero-result share, growth, supply gap) produces the ranked list; Gemini only writes a short summary of the **numbers provided**, with the figures shown beside it and k-anonymity enforced before anything is sent |

## 2. Pinned versions (checked against npm / PyPI on 19 Nov 2026)

### Runtime
| Tool | Version | Note |
|---|---|---|
| Node.js | **24 LTS** (24.22.x) | Maintenance LTS until Apr 2028; the safest for native add-ons like argon2. Node 26 is Active LTS and also fine. |
| Python | **3.12.x** on Windows; **3.13** in Docker and CI | 3.12: best wheel coverage for PyTorch / XGBoost on Windows. 3.13: the version the test suite runs on in CI and the AI image |
| PostgreSQL | **17** via `pgvector/pgvector:pg17` Docker image | |
| Docker Desktop | latest, WSL 2 backend | |

### Frontend (`frontend/package.json`)
| Package | Version |
|---|---|
| react / react-dom | 19.3.1 |
| vite | 8.3.8 |
| typescript | 6.0.3 (typescript-eslint 8.73 supports < 6.1) |
| @hookform/resolvers | 7.0.7 |
| lucide-react | 1.76.0 |
| @fontsource-variable/fraunces, /manrope | 5.3.0 |
| @testing-library/react / jsdom | 16.3.3 / 31.0.1 |
| tailwindcss / @tailwindcss/vite | 4.3.5 |
| react-router | 8.5.2 |
| @tanstack/react-query | 5.108.1 |
| zustand | 5.1.0 |
| react-hook-form | 7.92.0 |
| zod | 4.6.7 |
| recharts | 3.11.0 |
| vitest | 5.1.1 |

### End-to-end (`e2e/package.json`)
| Package | Version | Note |
|---|---|---|
| @playwright/test | 1.63.0 | Tested version (matches the Chromium build available in the build sandbox). Upgrading to 1.65.x is safe: CI installs the matching browser with `playwright install`. |

### Backend (`backend/package.json`)
| Package | Version | Purpose |
|---|---|---|
| express | 5.3.0 | HTTP framework (v5: async errors handled natively) |
| pg | 8.23.1 | PostgreSQL driver |
| autocannon (dev) | 9.0.0 | Load test script `npm run perf:load` (v8 pulled a vulnerable `uuid`) |
| zod | 4.6.7 | env + request validation |
| argon2 | 0.45.2 | password hashing (argon2id) |
| jsonwebtoken | 9.0.3 | access tokens |
| cookie-parser | 1.4.7 | refresh-token cookie |
| helmet | 8.3.0 | security headers |
| cors | 2.8.6 | CORS allow-list |
| express-rate-limit | 8.7.5 | rate limiting |
| pino / pino-http | 10.4.0 / 11.0.0 | structured logging |
| multer | 2.5.0 | image-search upload parsing |
| cloudinary | 2.11.0 | image storage (P2) |
| razorpay | 2.9.8 | payments sandbox (P3) |
| nodemailer | 10.6.0 | email (P1) |
| swagger-ui-express | 5.0.1 | API docs |
| tsx | 4.23.15 | dev runner |
| vitest / supertest | 5.1.1 / 7.3.2 | tests |
| eslint / prettier | 10.15.0 / 3.10.1 | lint / format |

> `dotenv` is not needed: Node 24 supports `node --env-file=.env` natively.

### AI service (`ai-service/requirements.txt`)
| Package | Version | Phase |
|---|---|---|
| fastapi | 0.165.0 | 5 |
| uvicorn | 0.54.0 | 5 |
| pydantic / pydantic-settings | 2.14.4 / 2.16.3 | 5 |
| psycopg[binary,pool] | 3.3.9 | 5 |
| pgvector | 0.5.1 | 5 |
| torch / torchvision | 2.15.0 / 0.29.2 (CPU build is enough) | 5 |
| open_clip_torch | 4.2.2 | 5 |
| pillow | 13.0.0 | 5 |
| python-multipart | 0.0.34 | 5 |
| sentence-transformers | 6.3.0 | 6 |
| google-genai (Gemini SDK) | 3.6.1 | 6 |
| httpx | 0.28.1 | 6 |
| numpy / pandas | 2.5.5 / 3.1.1 | 7–9 |
| scikit-learn | 1.9.1 | 7–9 |
| xgboost | 3.4.1 | 9 |
| statsmodels | 0.15.0 | 9 |
| pytest | 9.2.0 | all |

Only install a package in the phase that needs it. Phase 0 installs nothing beyond Docker.

## 3. Phase 0: closed

All planning items are done. The API contract is the OpenAPI document (`/api/v1/openapi.json`) and grows phase by phase. The visual identity is implemented as Tailwind theme tokens (`frontend/src/styles/index.css`). User workflows and wireframes are written per feature at the start of each phase, so they describe what is actually built.

## 4. Phase 1 checklist: Foundation

| # | Item | Status |
|---|---|---|
| 1.1 | npm-workspaces monorepo (`shared`, `backend`, `frontend`), ESLint, Prettier | ✅ |
| 1.2 | Env validation (zod), structured logging (pino, secrets redacted), request IDs | ✅ |
| 1.3 | Migration runner (transaction per migration, checksums, advisory lock, up/down/status) | ✅ tested |
| 1.4 | Migration 0002: refresh-token families for rotation | ✅ |
| 1.5 | Register customer / seller (seller → PENDING), login, logout | ✅ tested |
| 1.6 | Refresh rotation + reuse detection + audit log entry | ✅ tested |
| 1.7 | CSRF (SameSite=Strict + Origin + double-submit) | ✅ tested |
| 1.8 | Email verification, forgot/reset password (single-use, newest-only, revokes sessions) | ✅ tested |
| 1.9 | Server-side RBAC (`authenticate`, `requireRole`), admin creation script | ✅ tested |
| 1.10 | Profile update, change password (keeps current device, signs out others) | ✅ tested |
| 1.11 | Rate limiting, helmet headers, CORS allow-list, error envelope, 404s | ✅ tested |
| 1.12 | OpenAPI 3.1 + Swagger UI (`/api/docs`) | ✅ |
| 1.13 | Design system: tokens, Button, fields, password strength, alerts, cards, badges, toasts, empty states | ✅ |
| 1.14 | Layouts: storefront header/footer (responsive), auth split-screen, dashboard shell | ✅ visually checked |
| 1.15 | Auth pages: login, register, seller register, forgot/reset, verify email | ✅ browser-tested |
| 1.16 | Protected routes, role dashboards (seller status, admin overview), account page | ✅ browser-tested |
| 1.17 | API client: in-memory token, single-flight + cross-tab-locked refresh | ✅ tested |
| 1.18 | CI workflow (lint, typecheck, tests on real pgvector, build) | ✅ written (runs on first push) |

**Test results (19 Nov 2026):** backend 31/31 integration tests (real PostgreSQL), frontend 12/12, browser end-to-end of all auth flows with no console errors, production builds OK.
**Limitation:** my build environment had no pgvector, so backend tests there replaced vector columns with arrays (test-only hook). CI and your Docker database use real pgvector.
**Known follow-ups:** main JS chunk is 164 kB gzipped (dashboards already code-split); revisit in P10. In-memory rate limits need a shared store when scaling out (P10). *P10: storefront JS measured at ~207 kB gzipped in total with dashboards split out; rate limits documented as single-instance (SECURITY.md).*

## 4b. Phase 2 checklist: Catalogue & discovery

| # | Item | Status |
|---|---|---|
| 2.1 | Migration 0003: colour families, synthetic-event flags, sample-seller flags | ✅ |
| 2.2 | Deterministic sample generator: 9 fictional sellers, 30 categories, 162 products, 382 variants, procedural swatches, 4 collections | ✅ name/fibre/pattern consistency checked |
| 2.3 | `npm run db:seed` (idempotent, refuses production) | ✅ tested |
| 2.4 | Category tree API with product counts | ✅ tested |
| 2.5 | Search: synonyms, exact → fuzzy → any, relevance ranking, SQL-injection safe | ✅ tested |
| 2.6 | Filters: category subtree, material, colour, pattern, seller, price, width, GSM, stock, retail/wholesale, MOQ; 5 sorts; pagination; facets | ✅ tested |
| 2.7 | Product detail (variants, stock, tiers, fibres, images, seller) with public-visibility rule | ✅ tested |
| 2.8 | Compare (≤4) | ✅ tested |
| 2.9 | Discover: new arrivals (diverse), trending (≥3 actors, synthetic flagged), dated collections, daily category spotlight | ✅ tested |
| 2.10 | Privacy-preserving search & product event tracking (HMAC actor, dedupe, same-actor attribution) | ✅ tested |
| 2.11 | **Fabric Passport** (fibre bar, GSM scale, weave, width, usage, care) on product + compare | ✅ |
| 2.12 | **Metre calculator** (9 garments, curtains, cushions; allowances; rounding to seller step) on product page + tool page | ✅ unit-tested |
| 2.13 | Storefront: listing with URL-synced filters + mobile drawer, product page, compare tray/page, Discover, collection pages, live category nav, home rails | ✅ browser-tested |
| 2.14 | OpenAPI updated | ✅ |

**Test results (20 Nov 2026):** backend 51/51 (20 new catalogue tests running against the full seed), frontend 23/23 (11 new), browser walk-through of all catalogue pages on desktop and mobile with no console errors.
**Deferred by plan:** seller "add product" form and real image uploads (Cloudinary) are Phase 4; "Add to cart" and "Order a swatch" are visible but disabled until Phase 3.

## 4c. Phase 3 checklist: Commerce

| # | Item | Status |
|---|---|---|
| 3.1 | Migration 0004: swatches, order/invoice sequences, reservation expiry, idempotency, coupon redemptions, refund reasons | ✅ |
| 3.2 | Addresses (CRUD, single default, max 10, Indian states & PIN validation) | ✅ tested |
| 3.3 | Wishlist | ✅ tested |
| 3.4 | Cart: MOQ/step/stock validation, tier pricing + "add X more" hint, per-seller shipping, coupons | ✅ tested |
| 3.5 | **Swatch ordering** (flat price, qty 1, max 5, only where offered) | ✅ tested |
| 3.6 | Checkout: email-verified, idempotent, atomic reservation with ordered row locks | ✅ tested incl. concurrency race |
| 3.7 | Razorpay provider + mock provider; signature verification; capture check; failed attempts + retry | ✅ tested incl. tampering & replay |
| 3.8 | Webhook: raw-body HMAC, event-id dedupe, amount check | ✅ tested |
| 3.9 | Reservation expiry sweeper + automatic refund of late payments | ✅ tested |
| 3.10 | Orders: list, detail, seller-shipment timelines, cancellation (whole / per seller) with restock & refund | ✅ tested |
| 3.11 | Returns (request within 7 days of delivery; processing in Phase 4 ✅) | ✅ tested |
| 3.12 | GST tax invoice per seller (printable / save as PDF) | ✅ browser-checked |
| 3.13 | Verified-purchase reviews with moderation hold, rating recompute, distribution | ✅ tested |
| 3.14 | Notifications (in-app bell + order confirmation email) | ✅ tested |
| 3.15 | UI: buy box, cart, checkout, test gateway, Razorpay Checkout integration, orders, invoice, wishlist, reviews, header badges | ✅ browser-tested |

**Test results (20 Nov 2026):** backend 78/78 (27 commerce + 5 pricing new), frontend 27/27, full browser purchase run: register → cart + swatch → coupon → address → failed payment → retry → confirmed → invoice → cancel → refunded, no console errors.
**Not verifiable from my environment:** live calls to Razorpay's test API (no network access to it here). The adapter uses the official SDK and the same verification code the tests exercise; follow SETUP_WINDOWS §8 to run it with your test keys.

## 4d. Phase 4 checklist: Seller & admin dashboards

| # | Item | Status |
|---|---|---|
| 4.1 | Migration 0005: listing review fields, return resolution/refund amount, private document storage keys, suspension reason, dashboard indexes | ✅ |
| 4.2 | Upload safety: 5 MB limit, type detected from magic bytes (not name/MIME), minimum image size, JPEG EXIF/GPS and PNG text-chunk stripping | ✅ unit + API tested |
| 4.3 | Storage drivers: local (dev) and Cloudinary (public photos + `authenticated` private documents via 5-minute signed URLs); production refuses local | ✅ local tested; Cloudinary needs your keys |
| 4.4 | Seller profile + private verification documents (admins only; every view audited) | ✅ tested |
| 4.5 | Listing editor: variants, wholesale tiers, fibre composition (=100%), MRP ≥ price, MOQ/step rules, photos with cover + per-colour linking, draft → review → live, archive/restore, deactivate-not-delete | ✅ tested + browser |
| 4.6 | Inventory: ledgered restock/adjustments, never below reserved stock, low-stock alerts, movement history | ✅ tested + browser |
| 4.7 | Fulfilment: prepare → ship (carrier + tracking required) → deliver, with buyer notifications and emails | ✅ tested + browser |
| 4.8 | Returns processing: approve / decline (reason) / receive → restock + proportional refund; shipment RETURNED only when everything came back | ✅ tested + browser |
| 4.9 | Seller analytics: revenue, orders, units, refunds, daily trend, top fabrics, status mix (7/30/90/365 days) | ✅ tested + browser |
| 4.10 | Admin: overview + queues + GMV chart; seller approve/reject/suspend/reinstate; user suspend (revokes sessions) / reactivate; listing approve/request changes/take down; review moderation; categories; read-only orders; disputes; audit log | ✅ tested + browser |
| 4.11 | Customer "Report a problem" (one open dispute per order) | ✅ tested + browser |
| 4.12 | Cross-seller isolation (another seller's product/stock/order → 404) | ✅ tested |
| 4.13 | OpenAPI updated (76 paths; `ProductInput` schema generated from the zod schema) | ✅ |

**Test results (20 Nov 2026):** backend 94/94 (13 dashboard + 3 upload-safety new), frontend 32/32, browser run: seller creates listing (client validation, photo upload with fake image rejected) → submits → admin approves → customer buys 4 m → seller prepares, ships (tracking required), delivers → customer returns 1 m and raises an issue → seller approves and receives the return (refund + restock) → admin resolves the dispute; no console errors.

**Known limitations (Phase 4):**
- Edits to a **live** listing apply immediately without re-review; admins can take a listing down. Re-review of material changes (name, photos, composition) is a candidate for Phase 10.
- GSTINs are format-checked only; the admin is prompted to check them on the GST portal.
- Dispute resolution records the outcome; any extra refund is issued by the seller's return flow or manually in the Razorpay dashboard.
- Images are stored at upload size (no server-side resizing yet); Cloudinary can transform on delivery.

## 4e. Phase 5 checklist: Image search

| # | Item | Status |
|---|---|---|
| 5.1 | FastAPI AI service: settings from root `.env`, service-token auth, localhost bind, app factory, health/status | ✅ tested |
| 5.2 | CLIP ViT-B/32 embedder (open_clip, laion2b) | ⚠️ code complete, **not run here** (Hugging Face blocked in my sandbox); run SETUP §10 + `evaluate --clip` |
| 5.3 | Fabric descriptor v1 (colour histogram/layout, LBP, orientations, spectrum), weights tuned on TUNE split | ✅ tested + evaluated |
| 5.4 | Clearly flagged degraded mode when CLIP can't load | ✅ tested + browser |
| 5.5 | Dominant colours (Lab k-means) + colour-family naming | ✅ tested |
| 5.6 | Migration 0006: per-model partial HNSW indexes, indexing failures table | ✅ |
| 5.7 | pgvector index (HNSW, `ef_search`) | ⚠️ code complete; integration test skipped here (no pgvector); runs with `AI_TEST_DATABASE_URL` |
| 5.8 | In-memory exact index (`VECTOR_STORE=memory`) | ✅ tested; used for the demo here |
| 5.9 | Pull-based indexer with SSRF-safe fetching and exponential back-off | ✅ tested |
| 5.10 | Node endpoint: validation, metadata strip, rate limit, hydration of ACTIVE listings, filters, 503 fallback, privacy-safe analytics event with attribution id | ✅ tested (stub AI service) |
| 5.11 | UI: drop / paste / camera, on-device resize + crop, detected colours → colour filter, filters, match strength, unavailable/degraded/low-confidence states | ✅ browser-tested desktop + mobile |
| 5.12 | Offline evaluation (phone-photo simulator, TUNE/TEST split, Recall@k, MRR, open-set AUC) + report | ✅ descriptor; CLIP row pending your run |

**Test results (20 Nov 2026):** AI service 41 passed + 1 skipped (pgvector), backend 98/98, frontend 34/34, browser run: home → photo search → results → crop and re-search → filters → product view attributed to the image search → mobile → service stopped → friendly fallback; no console errors.

**Evaluation (descriptor, TEST split, simulated phone photos):** Recall@1 46.6%, Recall@10 86.9%, MRR 0.601 (random: 0.6% / 7.1% / 0.040). Hard set (strong colour cast + occlusion) Recall@1 25.0%. Open-set AUC 0.565, so the descriptor can't reliably tell when nothing matches. *(At the time: fabric-only gallery. With garments added, top-1 is 35.0% / top-10 74.4%; see §4k.)* Full report: `docs/evaluation/image-search.md`.

**Known limitations (Phase 5):** CLIP quality is unmeasured until you run the evaluation; the evaluation uses simulated photos of generated swatches, not real shopper photos; a strong warm/cool colour cast misleads the descriptor (crop + daylight tips are shown in the UI); no near-duplicate grouping across sellers yet.

## 4f. Phase 6 checklist: Fabric assistant (Gemini RAG)

| # | Item | Status |
|---|---|---|
| 6.1 | Rule-based understanding (lexicon incl. Hinglish and craft names; price, quantity, GSM patterns; follow-up merging; injection phrasing → off-topic) | ✅ tested + evaluated |
| 6.2 | Gemini provider (google-genai): JSON-schema extraction and grounded answers, 429 circuit breaker, timeout, cache | ✅ tested against a local stand-in of the Gemini REST API with the real SDK; ⚠️ **not yet called against Google** (no key/network here) |
| 6.3 | Hybrid extractor (rules first, Gemini for unknown words) | ✅ tested |
| 6.4 | Knowledge base: 15 original guides, BM25 retrieval, policy numbers from code | ✅ tested |
| 6.5 | Grounding checks (citations, invented prices → fallback, links/contacts stripped) | ✅ tested |
| 6.6 | Rule-based "basic mode" replies, clearly labelled | ✅ tested + browser |
| 6.7 | Personal-data redaction before LLM calls | ✅ tested |
| 6.8 | Semantic product retrieval (multilingual sentence-transformers, pgvector/memory, content-hash sync) | ⚠️ index logic tested with a test embedder; model not run here (download blocked) |
| 6.9 | Node orchestration: filters → `/search` engine, RRF fusion, step-by-step relaxation, DB facts to the LLM, cards from DB, `ASSISTANT` analytics without text | ✅ tested (stub AI service) |
| 6.10 | `usage` / `occasion` filters on `/products` and the search page chips | ✅ |
| 6.11 | Chat UI: floating launcher + full page, product links in text, understood-filter chips, follow-ups, sources, basic-mode and outage states, session-only history | ✅ browser-tested desktop + mobile |
| 6.12 | Evaluation harness (understanding; answer grounding with `--llm --answers`) + report | ✅ rules; Gemini rows pending your run |

**Test results (20 Nov 2026):** AI service 71 passed + 1 skipped, backend 105/105, frontend 36/36. Browser run: launcher → example → follow-up "only in blue" keeps cotton/kurta/budget → full page keeps the conversation → knowledge answer cites a guide → off-topic declined → product link attributed to the assistant → mobile → AI service stopped → friendly error with retry; no console errors.

**Evaluation (rules, TEST split, 32 messages):** intent 93.8%, filter F1 98.7%, exact match 93.8%. These numbers are optimistic (same author for labels and rules); Gemini's numbers come from `--llm`.

**Known limitations (Phase 6):** Gemini and the sentence model have not run in my environment; the Gemini response-schema format was checked by the SDK locally, not by Google's server. Product thumbnails show the primary photo, not the variant in the requested colour. No per-user saved chats (by design for privacy).

## 4g. Phase 7 checklist: Product matching + "why this matches"

| # | Item | Status |
|---|---|---|
| 7.1 | Product profiles from the DB (fibre, pattern, GSM, usage, occasion, variant colours, price) + mean image vector | ✅ tested |
| 7.2 | Colour harmony in CIE Lab (complementary / split / analogous / tonal / neutral) with lining rule | ✅ tested + evaluated |
| 7.3 | "More like this": weighted similarity, max 2 per seller | ✅ tested + evaluated |
| 7.4 | "Pairs well with": usage → role map, harmony, pattern balance, weight-for-role, occasion, fibre, price | ✅ tested + evaluated |
| 7.5 | Reasons generated only from contributing components (top 3 shown) | ✅ tested |
| 7.6 | Node endpoint with DB hydration, in-stock only, graceful `{available:false}`, 60 s cache | ✅ tested (stub AI service) |
| 7.7 | Product page rows, colour-aware refetch, "Why this matches" toggle, `MATCHING` click source | ✅ browser-tested |
| 7.8 | Admin Match quality page (label queue, GOOD/POOR, stats, audited) | ✅ browser-tested |
| 7.9 | Blind evaluation (84 pairs) + report | ✅ (labels by the AI developer: re-label yourself) |

**Test results (20 Nov 2026):** AI service 81 passed + 1 skipped, backend 108/108, frontend 38/38. Browser run: product page shows both rows → switching colour refetches with `?colour=` and suggestions change → reasons expand → click logged with source `MATCHING` → admin labels a pair; no console errors.

**Evaluation (blind, 84 pairs):** "Pairs well with" top 3 judged good 79% vs 62% for random eligible candidates (AUC 0.74); "More like this" 72% vs 50% (AUC 0.87 at the time; 0.91 after the image re-render, see §4k). Small sample, wide intervals; see `docs/evaluation/product-matching.md`.

**Known limitations (Phase 7):** weights are hand-set (not fitted); labels so far come from one labeller who also wrote the rules; visual similarity in the sandbox used the fabric descriptor, not CLIP; suggestions are per product, not for a whole outfit; seed swatches are generated images.

## 4h. Phase 8 checklist: Demand intelligence + AI sourcing suggestions

| # | Item | Status |
|---|---|---|
| 8.1 | Migration 0007: per-event demand group, stable group keys, `search_is_unmet()` shared by job and API, aggregates per scope (real / with simulated), trend p-value, runs and suggestions tables | ✅ up/down tested |
| 8.2 | Search attribution: match mode logged; cart/wishlist adds and purchases linked to the search (same user or same browser only; survives sign-in) | ✅ tested + browser |
| 8.3 | Query parsing: shared textile lexicon, Hinglish, spelling variants, conservative typo correction, facets vs group key | ✅ tested + evaluated |
| 8.4 | Grouping: lexicon + embeddings (char n-grams here, multilingual sentence model when installed), never across fibres/patterns | ✅ tested + evaluated (TEST F1 0.95 vs 0.64 exact, 0.74 embedding-only) |
| 8.5 | Weekly/monthly aggregates with conversion funnel and trend test (binomial, +25%, ≥ k) | ✅ tested; false-rising rate 2–4% in simulation |
| 8.6 | Supply matching and sourcing suggestions (source new / restock / expand range / improve listings) with evidence and score | ✅ tested |
| 8.7 | Optional Gemini wording of suggestions, rejected if it adds any number, price or link | ✅ tested with a fake LLM; ⚠️ not run against Google here |
| 8.8 | Admin API with k-anonymity in SQL (groups, weeks, months, facets, wordings, previous counts, suggestions), complete weeks only | ✅ tested |
| 8.9 | Dashboard: KPIs, three demand types side by side, groups table, trends (small multiples, month on month), materials/designs/colours searched vs bought, suggestions, group detail; simulated-data label | ✅ browser-tested desktop + mobile |
| 8.10 | `npm run demand:simulate`: 12 weeks of flagged demo demand, result counts from the real search engine | ✅ |
| 8.11 | Fix: signing in from "Add to cart" now returns to the product (`?next=` was ignored) | ✅ tested + browser |

**Test results (20 Nov 2026):** AI service 115 passed + 2 skipped (pgvector; demand-job DB test, which passes against the test database), backend 114/114, frontend 43/43. Browser run: anonymous search → product view attributed → sign in returns to the product → add to cart attributed to the pre-sign-in search; admin dashboard all tabs with real-only (empty, explained) and simulated data; recompute; group detail; mobile; no console errors.

**Evaluation:** see `docs/evaluation/demand-intelligence.md`. Grouping TEST B-cubed F1: exact 0.644, embedding-only 0.743, lexicon 0.945, hybrid 0.952 (precision 1.000). Labels and rules by the same developer: optimistic.

**Known limitations (Phase 8):** the sentence model and Gemini wording have not run here; gold queries are developer-written; suggestion weights are hand-set; "unmet" uses search-engine signals (a typo-corrected match counts as found); supply matching is by attributes and text, so oddly described listings can be missed; conversion attribution is last-touch.

## 4i. Phase 9 checklist: Price and demand forecasting

| # | Item | Status |
|---|---|---|
| 9.1 | Migration 0008: product/series-level forecast rows, per-product summaries (up/down tested) | ✅ |
| 9.2 | History from paid orders (`sales_daily` ORDERS), labelled synthetic history generator (refuses in production), never mixed | ✅ tested |
| 9.3 | Indian retail calendar (festival dates 2023–2028 checked against published calendars, seasons) | ✅ tested |
| 9.4 | Features + 5 models (3 baselines, ridge, global XGBoost); rolling-origin backtest without leakage | ✅ tested (leakage test) |
| 9.5 | Model choice: lowest WAPE, learned models need a 2% margin; `FORECAST_MODEL` override | ✅ tested |
| 9.6 | Uncertainty: simulated paths, calibrated on held-out weeks (weekly 77–78%, totals 78–80% vs 80% target) | ✅ evaluated |
| 9.7 | Run-out risk, horizon totals, peak week + reason, monthly seasonality | ✅ tested |
| 9.8 | Market price index per fibre (matched listings, ≥ 3 sellers/week), Theil–Sen trend | ✅ tested; recovers planted inflation |
| 9.9 | Seller pages (list by risk, product detail with chart, run-out by week, seasonality, price trend, insights), admin page (backtest table, error by horizon, interval check, importance, category outlook, price trends, Run now) | ✅ browser-tested desktop + mobile |
| 9.10 | Evaluation report `python -m forecasting.evaluate` (validation, test, ablation, festival weeks, intervals, price) | ✅ |

**Test results (20 Nov 2026):** AI service 128 passed + 2 skipped (database-only tests), backend 120/120, frontend 46/46. Browser: seller list → product detail (chart, insights, run-out by week, seasonality, price trend) → admin page → Run now (42 s, through Node → AI → DB); seller cannot read another seller's forecast (404) or the admin page (403); no console errors.

**Evaluation (synthetic data only):** overall WAPE 8-week average 0.636, ridge 0.630, XGBoost 0.638, same week last year 0.899. Before Diwali the calendar cuts under-forecasting from −16% to −4% (silk −24% → −3%). Ranges: 77% of weeks and 78% of 8-week totals inside the 80% range on held-out weeks.

**Known limitations (Phase 9):** no real sales history yet, so every number describes the simulator; forecasts assume today's price continues; stock-out weeks censor demand; product level only (not per colour); run-out risk assumes no incoming stock; Prophet/ETS not compared.

## 4j. Phase 10 checklist: Testing & deployment

| # | Item | Status |
|---|---|---|
| 10.1 | Playwright E2E workspace: shopper journey to a paid order, failed payment, seller listing → admin approval → search, access control (UI + API), every dashboard, AI features, mobile layout guard; desktop + Pixel 7 | ✅ 17 passing, repeated runs stable |
| 10.2 | Bugs found by E2E fixed: duplicate search-box ids, category slug on admin review, **mobile horizontal overflow** (hidden text escaping the match carousel), product page opening on an out-of-stock colour | ✅ regression-tested |
| 10.3 | Security: authorisation matrix over all 94 routes (401/403 per role, new routes must be classified), injection probes, mass assignment, seller isolation, headers, CORS, origin check, body limits, error leakage, path traversal, append-only audit log, production config guard; AI "every route needs the token" | ✅ 22 + 1 tests |
| 10.4 | Dependency and secret scans (`npm audit`, `pip-audit`, `detect-secrets` baseline) | ✅ clean; run in CI |
| 10.5 | `docs/SECURITY.md`: assets, threat model, §14 requirement → implementation → test, known limits | ✅ |
| 10.6 | Performance at 20k synthetic listings: popularity materialised view, two-phase listing, trigram-indexed fuzzy search, 60 s cache for rankings/counts/facets (cards live), Discover and category fixes; frontend CLS fix, lazy/sized images | ✅ browse 41 → ~730 req/s; CLS 0.24 → 0 |
| 10.7 | Migration 0009 (product_popularity) with up/down | ✅ tested |
| 10.8 | Dockerfiles (backend, web/Caddy, ai with ML build arg), `.dockerignore`, `docker-compose.prod.yml` (db, migrate, backend, ai, web, backup) | ✅ build steps reproduced natively, compose validated (images build in CI) |
| 10.9 | Caddy: automatic HTTPS, HSTS, strict CSP (zod made CSP-safe), immutable asset caching | ✅ no CSP violations on 12 pages |
| 10.10 | Backups: daily verified `pg_dump`, checksum, retention, restore script | ✅ backup → restore → row counts match; tampered dump refused |
| 10.11 | CI: web, ai (incl. pgvector), security, E2E on the production build, image builds → GHCR; Deploy: SSH, pinned host key, health check, automatic rollback | ✅ workflows written and parsed; first run happens on GitHub |
| 10.12 | Docs: PERFORMANCE, DEPLOYMENT, PRODUCTION_READINESS, evaluation summary, architecture §16, Windows setup §10f | ✅ |

**Test results (21 Nov 2026):** backend 147/147, frontend 52/52, AI service 129 passed + 2 skipped (pgvector, run in CI), E2E 17/17 (dev server and production build). Lint, typecheck, build, `npm audit` (0) and `pip-audit` clean.

**Not verified here (sandbox limits):** building the Docker images (Docker Hub blocked), `caddy validate` (runs in the image build), a real certificate, Cloudinary, Razorpay, SMTP, CLIP and Gemini. See the post-deploy smoke test in DEPLOYMENT.md.

## 4k. After Phase 10: a realistic catalogue and demo data

| # | Item | Status |
|---|---|---|
| 11.1 | Image renderer (`database/seeds/render/`): original SVG artwork rasterised by headless Chromium. Draped fabric with real print motifs (floral, paisley, block, bandhani, leheriya, ikat, kalamkari, zari buti, brocade, chikankari, temple, checks, stripes…), woven/slub/knit texture, fold lighting and silk sheen, zari and gota borders. Garments on a dress form (saree, lehenga choli, Anarkali/Mastani, dresses), on a hanger (kurtis, churidar & salwar suits, men's kurta sets, nighties) or as a flat-lay (T-shirts, crop tops, co-ords, blouses, night suits), plus a fabric close-up per garment | ✅ 684 images, ~3 min |
| 11.2 | Ready-made garments: 14 new categories under Women's Ethnic, Women's Western, Men's Wear and Nightwear; 8 more fictional sellers; 89 garments with sizes, MRP discounts, realistic stock (some sizes low or sold out) and bulk tiers for T-shirts | ✅ 251 listings, 1,316 variants |
| 11.3 | The 162 fabric products stay byte-identical (the matching-evaluation labels refer to them) | ✅ verified |
| 11.4 | Sizes: migration `0010` (`size_label`), colour + size picker, shopper must pick a size before *Add to cart*, size in cart/order lines and invoices, seller form and inventory | ✅ unit, API and E2E tests |
| 11.5 | `npm run demo:reset`: 14 demo customers, ~60 orders over 90 days through the real checkout (every state incl. returns, refunds, a dispute, failed payments), reviews (two held), wishlists, abandoned carts, simulated demand, synthetic forecasting history. Refuses production | ✅ |
| 11.6 | Real photos: files in `database/seeds/photos/` take precedence over the illustrations, no re-seed | ✅ |
| 11.7 | Storefront: category bar regrouped (clothing first, *Fabrics by the metre* menu), "Shop by style" tiles, new hero copy, one colour dot per colour on cards, Indian spellings in search (chudithaar, lengha, choly, dupata, nightie, tshirt…) | ✅ |
| 11.8 | Bugs found on the way: re-seeding failed once anyone had ordered from a sample seller (sellers are now updated in place); `demand_score` overflowed above 10,000 (migration `0011`); the photo-search evaluation needed ~8 GB with the bigger gallery (now ~1 GB) | ✅ fixed |

**Evaluation impact:** photo search was re-tuned on TUNE and re-measured on the larger, harder gallery: top-1 46.6% → 35.0%, top-10 86.9% → 74.4% (garment scenes share a dress form, hanger or backdrop that the hand-built descriptor can't ignore; CLIP or cropping is the next step); product matching and the assistant were re-run (matching precision unchanged, "more like this" AUC 0.87 → 0.91; assistant unchanged).

**Test results (21 Nov 2026):** backend 157/157, frontend 55/55, AI service 129 passed + 2 skipped, E2E 18/18 (desktop and mobile). Lint, typecheck, `ruff check`, `npm audit` (0) and the CI secret scan clean.

### 4l. A busier demo world, password access, real photos (21 Nov 2026)

| # | Item | Status |
|---|---|---|
| 12.1 | `demo:reset` scaled up: 39 customers, 240 orders over six months (every order, return and dispute state; coupons; carrier, tracking and delivery estimate), 8 seller applicants in every state with SAMPLE documents, new listings in the review queue, admin decisions in the audit log (made by a sample admin with a random, never-shown password), restocks, notifications; then demand recompute + forecast run when the AI service is up | ✅ |
| 12.2 | **Profile & password** linked from the account menu and both dashboard sidebars (changing a password already existed under */account*) | ✅ |
| 12.3 | Admin → Users → **Reset password**: emails a single-use 24-hour link; admins never see or set passwords; audited; the link is shown in the dialog only outside production (no email in dev) | ✅ tested |
| 12.4 | `npm run photos:fetch`: free-licensed Pexels photos for the garments, matched by type and colour, credited on the product page ("similar style, not the exact item"); runs on the developer's machine (needs a free key) | ✅ tested with a fake Pexels |
| 12.5 | Fixes: `demo:reset` stopped before loading anything when `.env` had Razorpay keys; seed image URLs now carry a content hash so browsers never show a stale picture; search copy says "products", not "fabrics"; more spellings (kurthi, kurtee, nightdress) | ✅ |

**Test results (21 Nov 2026):** backend 164/164, frontend 58/58, AI service 129 passed + 2 skipped, E2E 18/18. Lint, typecheck, `ruff check`, `npm audit` (0) and the CI secret scan clean. `demo:reset` run twice in a row (idempotent), with demand recompute and a successful forecast run.

### 4m. Smarter AI for customers and sellers (22 Nov 2026)

| # | Item | Status |
|---|---|---|
| 13.1 | **Photo search returned nothing** when the AI service started before the API (every image was marked "failed" and retries gave up). Connection errors now mean "retry next pass", old failures of that kind are retried, and an E2E test checks a kurti photo finds kurtis. Page copy covers clothes, not only fabric. | ✅ fixed, tested |
| 13.2 | **Forecasting history filled automatically**: the AI service has a development-only `POST /v1/forecasting/demo-history` (refused in production); `demo:reset` uses it when no local Python virtualenv exists, and the admin Forecasting page has "Create demo sales history & forecast" | ✅ tested |
| 13.3 | **Delivery estimates**: seller's city → delivery address (courier zones, packing days, no Sundays) in `shared/src/delivery.ts`; shown on the product page, at checkout per seller, in the order list and order page, and in the confirmation; the promised window is saved on the seller order (migration `0012`, additive) and replaced by the courier's date once shipped | ✅ tested |
| 13.4 | **Assistant answers order and site questions**: "when will my order arrive?", tracking, cancellations, returns, refunds, failed payments, coupons, shipping, sizes, selling, account, contact. Answered from the database and platform rules (never the LLM; customers' orders never leave the server), only the signed-in customer's own orders, with buttons to the right page. Works even when the AI service is down. | ✅ tested |
| 13.5 | **Insights for next month** (seller *Insights*, admin *Market insights*): products likely to sell more and declining, festival reasons, how much stock to keep per colour/size with reorder quantities and days of cover, and which categories are becoming popular (categories shown to sellers only with 3+ sellers) | ✅ tested |

**Test results (22 Nov 2026):** backend 193/193, frontend 63/63, AI service 133 passed + 2 skipped, E2E 20/20. Lint, typecheck and `ruff check` clean.

### 4n. Reliability pass and real photos (22 Nov 2026)

| # | Item | Status |
|---|---|---|
| 14.1 | **Assistant page crashed** ("Cannot read properties of undefined (reading 'length')") when the browser still held a conversation saved by the previous version. Replies are now normalised on load and on receipt; malformed entries are dropped; every route has a friendly error page instead of the developer screen. | ✅ fixed, tested |
| 14.2 | **Photo search**: sample images are now read from disk by the AI service (no dependency on the API being up), earlier failures are retried on every start, and if matching isn't ready the page shows products in the photo's colours with "N of M photos ready" instead of an empty result. Verified on a fresh **pgvector** database (the setup on Windows), including with the API stopped. | ✅ fixed, tested |
| 14.3 | **Real photos with no account**: `npm run photos:fetch` (and the first `demo:reset`) downloads Creative Commons photos from Openverse for garments *and* fabrics, only licences allowing commercial use and changes, credited with photographer and licence on the product page; Pexels is used instead when `PEXELS_API_KEY` is set. Tested against fake Openverse/Pexels servers (the build sandbox can't reach them). | ✅ |
| 14.4 | **More demo data**: 60 customers (four wholesale boutiques), 400 orders, ~180 reviews, 20 disputes, plus everything from §4l. | ✅ |

**Test results (22 Nov 2026):** backend 195/195, frontend 64/64, AI service 136/136 (pgvector tests included), E2E 20/20 against a fresh pgvector database. Lint, typecheck, `ruff check` clean.

## 5. Overall progress

| Phase | Status | Tested |
|---|---|---|
| P0 Planning & schema | ✅ done | schema ✅ |
| P1 Foundation | ✅ done | ✅ 43 automated + E2E |
| P2 Catalogue, search, Fabric Passport, metre calculator, Discover | ✅ done | ✅ 74 automated + E2E |
| P3 Commerce + swatches + Razorpay test mode | ✅ done | ✅ 105 automated + E2E |
| P4 Seller & admin dashboards | ✅ done | ✅ 126 automated + E2E |
| P5 Image search | ✅ done (CLIP run pending on your machine) | ✅ 173 automated + E2E |
| P6 Shopping assistant (Gemini) | ✅ done (Gemini run pending on your machine) | ✅ 212 automated + E2E |
| P7 Product matching + "why this matches" | ✅ done | ✅ 227 automated + E2E |
| P8 Demand intelligence + sourcing suggestions | ✅ done (sentence-model run pending on your machine) | ✅ 272 automated + E2E |
| P9 Forecasting | ✅ done (synthetic history; re-evaluate on real orders) | ✅ 294 automated + E2E |
| P10 Testing & deployment | ✅ done (first image build + deploy run on your GitHub/server) | ✅ 345 automated incl. 17 E2E |
| Demo catalogue & data (after P10) | ✅ done: garments with sizes, rendered images, demo orders | ✅ see §4k |
| Busier demo world, password access, real photos | ✅ done | ✅ see §4l |
| Smarter AI: photo search fix, delivery dates, support answers, insights | ✅ done | ✅ see §4m |
| Reliability pass, real photos without an account, more data | ✅ done | ✅ see §4n |
