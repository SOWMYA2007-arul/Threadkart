# ThreadKart 🧵
### AI-powered multi-vendor textile marketplace

ThreadKart connects fabric buyers (retail and wholesale) with textile manufacturers and traders. It combines a complete MOQ-aware, metre-based e-commerce platform with five AI modules:

| Module | What it does | Core technique |
|---|---|---|
| Image-based textile search | Upload a photo, find visually similar fabrics in stock | CLIP embeddings + pgvector HNSW |
| AI shopping assistant | "Breathable cotton under ₹300/m for summer kurtis" | Filter extraction + hybrid retrieval + grounded LLM (RAG) |
| Smart product matching | Silk saree → matching blouse, lining, contrast fabrics | Colour harmony + textile compatibility rules + embeddings |
| Price & demand forecasting | Seller-facing demand forecasts with uncertainty and run-out risk | Baselines vs ridge vs XGBoost in a rolling-origin backtest, calibrated ranges from simulated paths, matched-listing price index |
| Demand intelligence | What buyers search for, can't find, and actually buy | Textile lexicon + embeddings to group searches, binomial trend tests, k-anonymous aggregates, scored sourcing suggestions |

> **Status:** all 10 phases complete. The full marketplace (catalogue, MOQ/metre commerce, Razorpay Test Mode, seller and admin dashboards) and five evaluated AI modules, with 345 automated tests (incl. Playwright E2E on desktop and mobile), a security review, performance work at 20k listings, Docker images, HTTPS via Caddy, verified daily backups and CI/CD with automatic rollback.
> **Ready as a public portfolio demo; not yet ready for real customers' money or data.** See [what's left](docs/PRODUCTION_READINESS.md).

## Tech stack
React 19 · TypeScript 6 · Vite · Tailwind CSS 4 · Node.js 24 · Express 5 · PostgreSQL 17 + pgvector · Python 3.12/3.13 · FastAPI · PyTorch · scikit-learn · XGBoost · Docker

## Documentation
- [Architecture & design decisions](docs/ARCHITECTURE.md)
- [ER diagram](docs/ERD.md)
- [Roadmap, versions & progress](docs/ROADMAP.md)
- [Windows setup guide](docs/SETUP_WINDOWS.md)
- [Security: threat model and controls](docs/SECURITY.md)
- [Performance measurements](docs/PERFORMANCE.md)
- [Deployment guide (Docker, HTTPS, backups, CI/CD)](docs/DEPLOYMENT.md)
- [Production readiness](docs/PRODUCTION_READINESS.md)
- [AI evaluation summary](docs/evaluation/README.md)

## Quick start (Windows PowerShell)
```powershell
Copy-Item .env.example .env   # set POSTGRES_PASSWORD, secrets, ADMIN_PASSWORD
docker compose up -d db
npm install
npm run build:shared
npm run db:migrate
npm run create-admin
npm run demo:reset            # 251 products (sarees, lehengas, kurtis, fabrics…), 17 sellers, demo customers & orders
npm run dev:backend           # terminal 1 -> http://localhost:4000/api/docs
npm run dev:frontend          # terminal 2 -> http://localhost:5173
# terminal 3 (photo search): see docs/SETUP_WINDOWS.md §10
cd ai-service; py -3.12 -m venv .venv; .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt; pip install -r requirements-ml.txt --extra-index-url https://download.pytorch.org/whl/cpu
python -m core.serve          # -> http://127.0.0.1:8000 (internal)
```
Full guide: [docs/SETUP_WINDOWS.md](docs/SETUP_WINDOWS.md)

### Demo data
`npm run demo:reset` rebuilds a complete, clearly fictional demo world (about 30 seconds, plus a minute for the forecast if the AI service is running):

| | |
|---|---|
| **Catalogue** | 251 listings: 89 ready-made garments (sarees, lehenga cholis, churidar & salwar suits, Anarkali/Mastani, kurtis, blouses & cholis, dupattas, dresses, crop tops, co-ords, men's kurta sets, T-shirts, nighties, night suits) in sizes, plus 162 fabrics by the metre |
| **Sellers** | 17 established fictional sellers, e.g. `rangoli@sample.threadkart.local`, `vivah@…`, `tant@…`, `knit@…` (password `SampleSeller2026`), plus 8 applicants in every state: pending with documents, pending without, rejected, approved (with new listings), suspended (`kanchi@demo.threadkart.local` etc., password `DemoShopper2026`) |
| **Customers** | 39 demo customers across India, e.g. `asha@demo.threadkart.local` (password `DemoShopper2026`), three wholesale boutiques, two who never verified their email, one suspended |
| **Orders** | 240 orders over six months through the real checkout: new, processing, shipped (carrier, tracking number, delivery estimate), delivered, cancelled, failed payment, coupons, returns requested / approved / rejected / refunded, and 14 disputes (open, in review, resolved, closed) |
| **Admin work** | listings waiting for review (one approved, one rejected), reviews held for moderation, seller decisions, a password-reset link, a suspension: all in the audit log under "Demo Operations (sample admin)", an account with a random password nobody knows |
| **Also** | low and sold-out stock with restock history, ~120 verified-purchase reviews, wishlists, abandoned carts, notifications, 12 weeks of simulated search demand with insights recomputed, and a forecast run on labelled synthetic sales history |

Product images are **original illustrations rendered in code** (`database/seeds/render/`). **Real photos** of every garment and fabric are downloaded by the first `demo:reset` (or `npm run photos:fetch`): free Creative Commons photos from Openverse with no account needed, or Pexels photos if `PEXELS_API_KEY` is set. They're matched by garment type, pattern and colour, credited on the product page, and labelled as a similar style rather than the exact item. Your own JPEGs with the same file names work too. The demo script refuses to run in production.

### What's new for shoppers and sellers
- **Delivery dates everywhere:** "Delivery to Kochi by Tue, 26 Nov" on the product page, per-seller dates at checkout, "Arriving by…" on orders.
- **Ask ThreadKart:** besides finding products, it answers "when will my order arrive?", tracking, cancellations, returns, refunds, coupons, shipping, sizes and selling, from your real orders (sign-in required; never sent to an LLM).
- **Insights** for sellers and admins: what will sell more next month, what's declining, how much of each colour/size to stock, and which categories are becoming popular.

## Security highlights
Argon2id passwords · 15-min access tokens kept in memory · rotating httpOnly refresh tokens with reuse detection · double-submit CSRF · server-side RBAC · rate limiting · append-only audit log · oversell-proof stock reservation · HMAC-verified payments & webhooks · content-sniffed uploads with EXIF/GPS stripping · private seller documents behind audited access · internal-only AI service (never published) with service-token auth and SSRF-safe image fetching · LLM answers grounding-checked against DB facts, personal data redacted before LLM calls · every API route checked for 401/403 by role · strict CSP + HSTS · `npm audit` / `pip-audit` / secret scan in CI · 415 automated tests

## AI evaluation
Every AI module ships with a reproducible evaluation on a held-out split against simpler baselines. Summary: [docs/evaluation/README.md](docs/evaluation/README.md).

| Module | Headline (TEST) | Baseline |
|---|---|---|
| Photo search | R@1 35.0%, R@10 74.4% (fabrics + garments) | colour histogram 22.5% |
| Assistant query understanding | intent 93.8%, filter F1 98.7% | |
| Product matching | 79% / 72% judged good | random eligible 62% / 50% |
| Demand grouping | B-cubed F1 0.952 | exact text 0.644 |
| Forecasting (synthetic data) | WAPE 0.636, 80% ranges cover 77–78% | last week repeated 0.888 |

## Deployment
One VM with Docker Compose: `docker compose --env-file .env.production -f docker-compose.prod.yml up -d`. Caddy gets HTTPS certificates automatically, and GitHub Actions builds images and deploys on every push to `main`. Full guide: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Repository layout
```
shared/        zod schemas + API types shared by frontend and backend
frontend/      React SPA
backend/       Node.js + Express marketplace API (transactions, auth, orders)
ai-service/    FastAPI AI services (5 modules)
e2e/           Playwright end-to-end tests (desktop + mobile)
database/      SQL migrations and seed data
deploy/        Caddyfile, backup and restore scripts
docs/          Architecture, ERD, security, performance, deployment, evaluation reports
```

## Screenshots
| Storefront | Seller onboarding | Seller dashboard |
|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Seller registration](docs/screenshots/seller-register.png) | ![Seller dashboard](docs/screenshots/seller-dashboard.png) |
| Catalogue & filters | Product + Fabric Passport | Compare |
|---|---|---|
| ![Catalogue](docs/screenshots/catalogue.png) | ![Product](docs/screenshots/product.png) | ![Compare](docs/screenshots/compare.png) |
| Cart (per-seller shipping, coupons) | Order tracking | GST invoice |
|---|---|---|
| ![Cart](docs/screenshots/cart.png) | ![Order](docs/screenshots/order.png) | ![Invoice](docs/screenshots/invoice.png) |
| Seller overview | Listing editor | Seller order fulfilment |
|---|---|---|
| ![Seller overview](docs/screenshots/seller-overview.png) | ![Listing editor](docs/screenshots/seller-product-editor.png) | ![Order fulfilment](docs/screenshots/seller-order-detail.png) |
| Admin overview | Listing review | Audit log |
|---|---|---|
| ![Admin overview](docs/screenshots/admin-overview.png) | ![Listing review](docs/screenshots/admin-product-review.png) | ![Audit log](docs/screenshots/admin-audit.png) |
| Photo search | Photo search (mobile) | Graceful fallback |
|---|---|---|
| ![Photo search](docs/screenshots/image-search-results.png) | ![Photo search mobile](docs/screenshots/image-search-mobile.png) | ![AI unavailable](docs/screenshots/image-search-unavailable.png) |
| Assistant panel | Assistant page | Assistant (mobile) |
|---|---|---|
| ![Assistant panel](docs/screenshots/assistant-panel.png) | ![Assistant page](docs/screenshots/assistant-page.png) | ![Assistant mobile](docs/screenshots/assistant-mobile.png) |

| Pairs well with + why | Match quality (admin) |
|---|---|
| ![Product matching](docs/screenshots/matching-product-page.png) | ![Match quality](docs/screenshots/admin-match-quality.png) |

| Demand overview (simulated data) | Sourcing suggestions | Trends |
|---|---|---|
| ![Demand overview](docs/screenshots/demand-overview.png) | ![Sourcing suggestions](docs/screenshots/demand-sourcing.png) | ![Demand trends](docs/screenshots/demand-trends.png) |

| Seller forecasts | Product forecast (demo data) | Model comparison (admin) |
|---|---|---|
| ![Seller forecasts](docs/screenshots/forecast-seller-list.png) | ![Product forecast](docs/screenshots/forecast-seller-detail.png) | ![Admin forecasting](docs/screenshots/forecast-admin.png) |
