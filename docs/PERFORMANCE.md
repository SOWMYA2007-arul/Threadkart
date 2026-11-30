# ThreadKart performance

> **All numbers are sandbox measurements**, not production benchmarks. They were taken on a
> 2-vCPU / 7 GB Linux VM with PostgreSQL 16, Node 22, the compiled backend (`node dist/src/server.js`)
> and the load generator **all on the same machine**, so absolute throughput is understated and
> comparable only within this document. Use them to compare before/after, not to size servers.

## 1. How it was measured

| What | Tool | Setup |
|---|---|---|
| API load | `npm run perf:load -w @threadkart/backend -- <url>` ([autocannon](https://github.com/mcollina/autocannon)) | 20 concurrent connections, 15 s per scenario, public catalogue endpoints only (credential and event endpoints are rate-limited by design) |
| First-request latency | `curl` timing after restarting the API (empty in-process caches), median of 3 rounds | |
| Query plans | `EXPLAIN (ANALYZE, BUFFERS)`, `log_min_duration_statement = 0` | |
| Web vitals | Playwright + Chromium, Pixel 7 profile, "fast 4G" (9 Mbps, 60 ms RTT) and 4× CPU slowdown, production build (`vite build` + `vite preview`) | |

Two datasets:

- **Dev seed:** 172 live listings, 393 variants, 2,446 interaction events.
- **Scaled copy:** 19,952 live listings, 45,473 variants, 283,736 events, made with
  `backend/scripts/perf/scale-catalogue.sql` (each seed listing copied 115× with new ids, prices
  jittered ±15%). This is **synthetic test data** in a throwaway database, never the dev or production database.

## 2. What was slow, and what changed

At 20,000 listings the original catalogue query took **1.8 s** for the default browse page. Three
things scaled with the whole catalogue on every request:

1. **Popularity was counted live.** The "popular" sort summed each product's last-30-day events per request.
2. **Every match got a full product card.** Prices, stock, colour lists and the main image were aggregated for all ~20,000 matches before `LIMIT 24`.
3. **Facets and totals re-scanned the same set**, again through the full card query.

Changes (all in `backend/src/modules/catalogue/`, migration `0009_listing_performance`):

| Change | Effect |
|---|---|
| **Precomputed popularity**: `product_popularity` materialised view (30-day and 7-day weighted scores), refreshed every 10 min with `REFRESH … CONCURRENTLY` under an advisory lock (`lib/popularity.ts`) | Ranking reads one indexed row per product instead of counting events |
| **Two-phase listing**: rank a page of ids with light joins first, then build the 24 full cards | Card work is now O(page size), not O(matches) |
| **Lightweight facet and count queries** (no card joins; the variants CTE carries only the 4 columns it needs, so it no longer spills to disk) | Facets 374 ms → 107 ms cold at 20k |
| **One query for facets + total** when no refinement filters are applied | Saves a full scan per search |
| **Typo-tolerant search uses the trigram index** (`<%` operator, plus `UNION` of seller and category matches instead of an `OR`) | Fuzzy match 87 ms → 31 ms |
| **60-second cache for rankings, totals, facets, the category tree and Discover's choices** (`lib/ttlCache.ts`; `CATALOGUE_CACHE_SECONDS`) | Repeat requests skip the expensive part; product cards are still built live |
| Discover's spotlight only checks that a category has **at least 4** products, instead of counting them all | 121 ms → 18 ms |

**What the cache does and doesn't do:** only *which* products are on a page (and in what
order), result counts and facet counts can be up to 60 s old. Each product card (price, stock,
whether it's still visible) is queried fresh every time, so a listing that's taken down disappears
at once, and a price change shows at once. A newly approved listing can take up to a minute to
appear in results. Popularity ranking was already approximate (refreshed every 10 min).

## 3. Results

### API under load, 19,952 listings (20 connections)

| Scenario | Before: req/s | Before: p50 | After: req/s | After: p50 | After: p99 |
|---|---:|---:|---:|---:|---:|
| Category tree | 173 | 112 ms | **5,802** | 2 ms | 10 ms |
| Browse, page 1 (popular) | 41 | 475 ms | **730** | 26 ms | 57 ms |
| Browse + filters + price sort | 26 | 734 ms | **692** | 26 ms | 61 ms |
| Text search "cotton" (10,092 matches) | — | — | **309** | 62 ms | 106 ms |
| Text search "banarasi silk saree" (typo-tolerant path) | — | — | **318** | 59 ms | 93 ms |
| Product page | — | — | **680** | 28 ms | 44 ms |
| Discover (home rails) | 59 | 333 ms | **177** | 111 ms | 155 ms |

"Before" text-search rows weren't recorded under load; single requests took 0.65 s ("cotton").
All runs: 0 errors, 0 non-2xx responses.

### First request after a restart (empty caches), 19,952 listings

| Scenario | Before | After |
|---|---:|---:|
| Browse, page 1 | 1,795 ms | **155 ms** |
| Browse + filters + price sort | 646 ms | **145 ms** |
| Search "cotton" (half the catalogue matches) | 648 ms | **172 ms** |
| Search "banarasi silk saree" | — | **112 ms** |
| Search "chikankari kurta georgette" (specific) | — | **16 ms** |
| Product page | — | **15 ms** |
| Discover | 217 ms | **52 ms** |

The remaining cold cost is in **broad** queries, where totals and facets genuinely have to look at
thousands of rows. Specific searches, the common case for shoppers, are fast regardless.

### Dev seed (172 listings), under load

| Scenario | Before: req/s (p50) | After: req/s (p50) |
|---|---:|---:|
| Browse, page 1 | 143 (137 ms) | **597 (32 ms)** |
| Browse + filters | 204 (96 ms) | **610 (31 ms)** |
| Text search "cotton" | 162 (120 ms) | **339 (57 ms)** |
| Discover | 114 (171 ms) | **156 (124 ms)** |
| Product page | 664 (29 ms) | 722 (27 ms) |

### Frontend (production build, throttled mobile)

| Page | FCP | LCP | CLS before → after | JS transferred | Requests |
|---|---:|---:|---:|---:|---:|
| Home | 0.78 s | 0.78 s | 0.163 → **0.009** | 207 KB | 26 |
| Search results | 0.75 s | 1.14 s | 0.02 | 207 KB | 24 |
| Product page | 0.69 s | 1.01 s | 0.237 → **0** | 207 KB | 20 |

Google's "good" thresholds are LCP ≤ 2.5 s and CLS ≤ 0.1; all three pages now meet both.

- **Layout shift fix:** the home rails now show placeholder rails while loading, and the page
  loader reserves the full screen height, so the footer and "Shop by fabric" no longer jump.
- **Bundle:** the dashboards' chart library (`recharts`, 127 KB gzipped) and every
  seller and admin page are separate lazy chunks, so shoppers never download them. The storefront
  loads about 207 KB of gzipped JavaScript.
- **Images:** product images use `loading="lazy"`, and Cloudinary images are requested at the
  size they're displayed (`f_auto,q_auto,c_limit,w_…`, giving WebP/AVIF where supported) through
  `frontend/src/lib/images.ts`. Without that, a product card would download the seller's original
  upload (up to 5 MB). *Not measured here: the sandbox uses local sample images, not Cloudinary.*

## 4. Limits and next steps

- **Single backend instance assumed.** Caches and rate limits are in-process. With several
  replicas, each keeps its own cache (still correct, just less effective) but rate limits must
  move to a shared store.
- **Broad cold queries cost ~150 ms** at 20k listings and grow linearly. Past ~100k listings, the
  next step is a dedicated search index (Meilisearch or OpenSearch) or a denormalised
  `product_search` table maintained by triggers.
- **Not load-tested:** checkout and payment (rate-limited per user by design), seller and admin
  dashboards (low traffic, per-seller data), the AI service (CPU-bound; the backend already
  rate-limits it and degrades to text search when it's slow or down).
- **No CDN.** In production, static assets should sit behind a CDN; Caddy already serves them with
  long-lived cache headers (hashed file names).
