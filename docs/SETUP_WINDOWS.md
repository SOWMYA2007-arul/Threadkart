# Local Development Setup (Windows, PowerShell)

## 1. Install tools (one time)

Run PowerShell **as Administrator**:

```powershell
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e          # Node 24/26 LTS
winget install --id Python.Python.3.12 -e
winget install --id Docker.DockerDesktop -e        # enable "Use WSL 2 based engine" on first start
winget install --id Microsoft.VisualStudioCode -e
```

Close and reopen PowerShell, then verify:

```powershell
git --version
node --version      # v24.x or v26.x
npm --version
py -3.12 --version  # Python 3.12.x
docker --version
docker compose version
```

Optional GUI for the database: DBeaver Community (`winget install --id dbeaver.dbeaver -e`).

> If `npm` scripts are blocked with "running scripts is disabled", run once:
> `Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned`

## 2. Get the project and configure secrets

```powershell
cd $HOME\Documents
# unzip threadkart.zip here, then:
cd threadkart
Copy-Item .env.example .env
notepad .env        # set POSTGRES_PASSWORD (and keep DATABASE_URL in sync)
```

Generate random secrets for the `*_SECRET` / `*_TOKEN` values:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 3. Start PostgreSQL + pgvector

```powershell
docker compose up -d db
docker compose ps                 # STATUS should become "healthy"
```

## 4. Install dependencies, migrate, create the first admin

```powershell
npm install                       # installs shared, backend and frontend (one node_modules at the root)
npm run build:shared
npm run db:migrate
```
Expected:
```
Applied:
  0001_initial_schema
  0002_auth_session_rotation
```

```powershell
npm run db:status                 # [x] for every migration
docker exec -it threadkart-db psql -U threadkart -d threadkart -c "SELECT '[1,2,3]'::vector <=> '[1,2,4]'::vector AS cosine_distance;"
```
Expect ≈ `0.0085`. That confirms pgvector works.

Set `ADMIN_PASSWORD` in `.env` (at least 10 characters with a letter and a number), then create the admin and load the demo world:

```powershell
npm run create-admin              # -> Created admin admin@threadkart.local (<uuid>)
npm run demo:reset                # -> catalogue: 251 products from 17 sample sellers
                                  #    orders: delivered 132, shipped 16, processing 12, new 14, returned 8, dispute 11, ...
                                  #    admin: 2 reviews left to moderate, 14 disputes, 8 seller applications, ...
```

`demo:reset` rebuilds the sample catalogue (89 ready-made garments in sizes + 162 fabrics, 17 established fictional sellers), then drives the real API to create a busy six months:

- **Customers:** 39, across Indian cities, with addresses; three wholesale boutiques; two who never verified their email.
- **Orders:** 240 through the real checkout (test payments). They cover new, processing, shipped (carrier, tracking number, estimated delivery), delivered, cancelled and failed payments; some use coupons (`WELCOME10`, `BULK500`). Returns are requested, approved, rejected or refunded, and 14 disputes are open, in review, resolved or closed.
- **Seller side:** 8 applicants. Some are pending with sample PDF documents (clearly marked SAMPLE), one is pending without documents, one is rejected, two are approved with new listings, and one is suspended. Sellers have restocked a few sold-out sizes; many sizes are still low or sold out for testing.
- **Admin side:** listings waiting for review (one approved, one rejected), reviews held for moderation (one approved, one rejected as spam), dispute updates, a suspension, a reactivation and a password-reset link. All of it is in the **audit log**, made by *Demo Operations (sample admin)*. That account's password is random on every reset and never shown, so nobody can sign in as it.
- **Also:** about 120 verified-purchase reviews, wishlists, abandoned carts, notifications and 12 weeks of simulated search demand. If `ai-service\.venv` exists it writes labelled synthetic sales history. If the AI service is running (§10), it also recomputes demand insights and runs a forecast; otherwise use *Recompute* / *Run now* later.

Run it again at any time for a fresh, identical demo; real accounts and their orders are never touched. Options: `npm run demo:reset -- --no-demand`; `$env:DEMO_ORDERS=400` for more orders. Just the catalogue: `npm run db:seed`. Demo orders always use the built-in test gateway, even if `.env` has Razorpay keys (§8); your app's payment settings are not changed.

| Role | Sign in | Password |
|---|---|---|
| Admin | `admin@threadkart.local` (or your `ADMIN_EMAIL`) | your `ADMIN_PASSWORD` |
| Sellers | `rangoli`, `vivah`, `tant`, `ikat`, `coastal`, `knit`, `nidra`, `silkhouse`, `ganga`, `kaveri`, `sanganer`, `awadh`, `tapti`, `noyyal`, `bhagalpur`, `panipat`, `malwa` `@sample.threadkart.local` | `SampleSeller2026` |
| Customers | `asha`, `priya`, `meera`, `ananya`, `kavya`, `riya`, `sneha`, `fatima`, `harpreet`, `divya`, `rahul`, `arjun`, `sunita`, `lakshmi`, `pooja`, `deepika`, `shreya`, `aisha`, `neha`, `komal`, `vikram`, `karthik`, `anjali`, … ; wholesale: `nisha`, `mehak`, `revathi`; suspended: `manish` — all `@demo.threadkart.local` | `DemoShopper2026` |
| New seller applicants | `kanchi`, `jaipurprints`, `surat` (pending), `kotastudio` (pending, no documents), `quickfab` (rejected), `maheshwari`, `urbanthreads` (approved), `fastfashion` (suspended) `@demo.threadkart.local` | `DemoShopper2026` |

**Passwords.** Everyone can change their own password under **Profile & password** (in the account menu at the top right, and at the bottom of the seller and admin sidebars). Forgot it? **Sign in → Forgot password** emails a reset link. An admin can also send any customer or seller a reset link from **Admin → Users → Reset password**. Admins never see or set anyone's password, and the action is audited. Without SMTP configured (development), no email is sent: the reset link is printed in the backend terminal, and the admin's dialog shows it so you can open it.

**Real photos.** The first `npm run demo:reset` downloads real photos for every garment and fabric (a few minutes; needs internet). With no setup they come from [Openverse](https://openverse.org), free Creative Commons photos, only licences that allow commercial use and changes, each credited on the product page with photographer and licence. For better fashion photos, get a free Pexels key at <https://www.pexels.com/api/> and put `PEXELS_API_KEY=...` in `.env` first. Later runs reuse the downloaded photos; to fetch again or fill gaps:

```powershell
npm run photos:fetch              # add --force to replace all, --garments-only to skip fabrics
npm run demo:reset -- --no-demand # so the shop uses them
```

Photos land in `database\seeds\photos\` with `CREDITS.json`. They show a similar style, not the exact item, and the product page says so. `npm run demo:reset -- --no-photos` skips the download.

> **Openverse photos are hidden on this installation (30 Nov 2026).** Many Openverse photos did not show the listed product, so they were moved to `database\seeds\openverse-photos-hidden\` and the listings use their own illustrations again (labels and search embeddings were updated to match; rollback files are in `threadkart-audit\hide-review-v2\`). `npm run photos:fetch` and a `demo:reset` without `--no-photos` would download them into `database\seeds\photos\` again and bring them back. `demo:reset` also rebuilds the whole sample catalogue, so plan before running it on this database.

**Product images** are original illustrations drawn in code and rendered by headless Chromium (`database/seeds/render/`): sarees and lehengas on a dress form, kurtis and suits on hangers, tops and T-shirts as flat-lays, fabric hanging from a rod, each with real print motifs, woven texture and zari borders. You can also put your own JPEGs with the same names as in `database\seeds\images\` into `database\seeds\photos\`; the API serves those first (re-seed so the URLs change and browsers fetch them). To regenerate the catalogue and illustrations:

```powershell
py -3.12 -m pip install pillow playwright; py -3.12 -m playwright install chromium
py -3.12 database/seeds/generate_catalogue.py      # about 3 minutes for 684 images
```

`TEST_DATABASE_URL` in `.env` must name a database ending in `_test`; the test runner drops and recreates it on every run.

## 5. Run the app (two terminals)

```powershell
# Terminal 1: API on http://localhost:4000 (Swagger UI at http://localhost:4000/api/docs)
npm run dev:backend

# Terminal 2: website on http://localhost:5173
npm run dev:frontend
```

Open http://localhost:5173. Vite forwards `/api` to the backend, so the browser sees a single origin and cookies work without CORS setup.

**Emails in development:** with `SMTP_HOST` empty, verification and reset emails are printed in Terminal 1. Copy the `http://localhost:5173/verify-email?token=...` link from the log.

### Try every flow (manual test checklist)
1. **Create account** → you land on *My account* with an "Email not verified" badge.
2. Open the verify link from the backend log → *Email verified*.
3. Reload the page → you stay signed in (silent refresh).
4. Open `/admin` as this customer → *You don't have access here*.
5. Sign out → reload → still signed out.
6. `/forgot-password` → open the reset link from the log → set a new password → the old one stops working.
7. `/sell` → register a business → seller dashboard shows **Awaiting approval**.
8. Sign in as the admin → **Platform overview** shows 1 pending approval.
9. Home → **Discover collections** → open a festival edit → open a fabric.
10. Search `banarsi silk`, `chicken kari`, `linnen` → note the "similar spelling" notice on the last one.
11. On a category, pick a colour and "In stock only" → reload: the filters persist (they're in the URL).
12. On a fabric page: change colour, see wholesale tiers update the price as quantity grows, use the metre calculator's **Use … m** button.
13. Tap **Compare** on 2–4 fabrics → **Compare** → differing rows are highlighted.
14. Sign in as a customer → on a fabric page **Add to cart** and **Swatch** → cart shows per-seller shipping and the "add X more for bulk price" hint.
15. Apply `WELCOME10` → checkout → add an address → **Place order** → choose **Simulate a failed payment** → the order page offers **Pay** with a countdown → pay → confirmed.
16. Open **Invoice** → *Print / Save as PDF*. Then **Cancel order** → the refund appears.
17. **Seller flow.** Sign in as a sample seller (`tapti@sample.threadkart.local` / the password printed by `npm run db:seed`) → **Products → New listing**. Press *Save draft* with empty fields to see the validation, fill it in, save, then **Add photos** (try renaming a text file to `.jpg`: it is rejected). **Submit for review**.
18. **Admin review.** Sign in as the admin → **Catalogue** → open the listing → **Approve & publish**. It now appears in search.
19. **Fulfil.** Buy it as a customer. As the seller: **Orders** → open it → *Start preparing* → *Mark shipped* (courier + tracking number required) → *Mark delivered*. The customer gets a notification at each step.
20. **Return + review.** As the customer, open the order → **Return** one metre, write a review, and use **Report a problem**. As the seller, *Approve* then *Parcel received – refund*: stock goes back up and the refund shows on the customer's order.
21. **Admin tools.** **Orders & disputes → Disputes** → *Update* → resolve. **Sellers** → register a new business at `/sell`, upload a document from its dashboard, then open it as admin and approve. **Users** → suspend a customer (they are signed out everywhere). **Audit log** shows each decision.
22. **Photo search** (needs the AI service, §10). Open `/image-search`, drop in a photo of fabric. Drag on the photo to crop to the fabric and press *Search this area*. Click a detected colour to jump to that colour filter. Stop the AI service and reload: the page explains it's unavailable instead of failing.
23. **Fabric assistant.** Click **Ask ThreadKart** (bottom right) and pick an example, then type "only in blue": the chips show the follow-up kept cotton, kurta and the budget. Ask "what is GSM?" (a guide is cited as K1) and something off-topic (politely declined). Without a Gemini key replies are labelled *Basic mode*.
24. **Product matching** (needs the AI service). Open any product: below the details you'll see **Pairs well with** and **More like this**. Click *Why this matches* on a card, then switch the colour at the top: the suggestions change. As admin, open **Catalogue → Match quality** and label a few pairs Good/Poor; the stats update.
25. **Demand intelligence.** Run `npm run demand:simulate` (12 weeks of clearly flagged demo searches), then as admin open **Demand intelligence** and press **Recompute now**. Without the tick, real-only data shows an explanation instead of numbers (fewer than 5 people). Tick **Include simulated demo data**: see rising velvet/wool/bamboo, unmet ajrakh/kalamkari/tencel and the **Sourcing suggestions** tab. Open a group to see wordings used by 5+ people. `npm run demand:simulate -- --reset` removes the demo data.
26. **Forecasting.** In `ai-service` (venv active): `python -m forecasting.synth` (2 years of labelled simulated sales; real orders untouched). As admin open **Forecasting** → **Run now** (about a minute): you'll see the backtest table and which model is in use and why. Sign in as a sample seller (e.g. `ganga@sample.threadkart.local`) → **Demand forecasts**: products sorted by run-out risk, a "Demo forecast" banner, and per-product charts with likely ranges. `python -m forecasting.synth --reset` removes the simulated history.

## 6. Automated checks

```powershell
npm run lint
npm run typecheck
npm test          # backend: 120 integration tests on threadkart_test; frontend: 46 tests
# AI service tests: see §10
npm run build
```

### Reset the database (destroys data)

```powershell
docker compose down -v
docker compose up -d db
npm run db:migrate
npm run db:seed
npm run create-admin
```

## 7. Payments in development

By default (`PAYMENT_PROVIDER` unset and no Razorpay keys) ThreadKart uses a **built-in test gateway**: at checkout a dialog labelled "Test payment" lets you pay or simulate a failure. No account or network is needed.

Test cards/UPI are not involved; the server still verifies HMAC signatures exactly as it would with Razorpay.

## 8. Using Razorpay Test Mode

1. Create a free account at razorpay.com → switch the dashboard to **Test Mode** → *Account & Settings → API Keys* → generate a **test** key pair.
2. In `.env`:
   ```
   PAYMENT_PROVIDER=razorpay
   RAZORPAY_KEY_ID=rzp_test_...
   RAZORPAY_KEY_SECRET=...
   RAZORPAY_WEBHOOK_SECRET=<any long random string>
   ```
3. Restart `npm run dev:backend`. Checkout now opens the real Razorpay window. Use the test card/UPI details listed in Razorpay's test-mode documentation.
4. **Webhooks (recommended):** Razorpay must reach your machine. Run a tunnel, e.g. `winget install --id Cloudflare.cloudflared -e` then `cloudflared tunnel --url http://localhost:4000`, and add a webhook in the Razorpay dashboard (Test Mode) pointing to `https://<tunnel-host>/api/v1/payments/webhook` with the same secret, events `payment.captured`, `payment.failed`, `order.paid`.
   Without a webhook, successful card/UPI payments in test mode are still confirmed by the browser callback when the payment is auto-captured; the webhook additionally covers closed tabs and delayed captures.

Never put live keys in `.env` for development, and never commit `.env`.

## 9. Image and document storage

| `STORAGE_DRIVER` | Product photos | Seller verification documents |
|---|---|---|
| `local` (development default) | `backend/uploads/public`, served at `/media/uploads/…` | `backend/uploads/private`, never served statically; admins stream them through the API |
| `cloudinary` | Cloudinary `upload` delivery | Cloudinary `authenticated` delivery; admins get a 5-minute signed URL |

`backend/uploads/` is git-ignored. Production refuses `local`.

To use Cloudinary: create a free account → **Settings → API Keys** → put `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET` in `.env` and set `STORAGE_DRIVER=cloudinary`. Restart the backend and upload a photo; it should appear under `threadkart/products` in your Media Library. Never commit these keys.

Every upload is limited to 5 MB. Its type is detected from the file's first bytes, not its name. Photos must be at least 300 px on each side. Camera and location metadata (EXIF/GPS, PNG text chunks) are removed before storage.

## 10. AI service: photo search (Phase 5)

The AI service is a separate Python app. It reads the same root `.env` as the API.

1. In `.env`, set `AI_SERVICE_TOKEN` to a random value (use the `node -e ...` command from §2) and keep `VECTOR_STORE=pgvector`.
2. Apply the new migration: `npm run db:migrate` (adds per-model vector indexes).
3. Create the Python environment and install (terminal 3):

```powershell
cd ai-service
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
pip install -r requirements-ml.txt --extra-index-url https://download.pytorch.org/whl/cpu
python -m core.serve
```

On the first start, open_clip downloads the CLIP ViT-B/32 weights (about 600 MB) from Hugging Face into `%USERPROFILE%\.cache\huggingface`. The log should say `image search ready: model=clip-vit-b-32-laion2b store=pgvector`. If it says **DEGRADED**, CLIP could not load (no torch, or no internet for the download). Search still works with the basic colour-and-texture matcher, and the website shows a notice.

4. The indexer embeds every catalogue photo in the background (≈1–3 minutes for the sample catalogue on a laptop CPU). New seller photos are picked up within 30 s. Check progress:

```powershell
$h = @{ "X-Service-Token" = (Select-String -Path ..\.env -Pattern '^AI_SERVICE_TOKEN=(.*)').Matches.Groups[1].Value }
Invoke-RestMethod http://127.0.0.1:8000/v1/image-search/status -Headers $h
```

5. Open http://localhost:5173/image-search, or tap the camera icon in the search bar.

**Tests and evaluation** (inside `ai-service`, venv active):

```powershell
ruff check .                                      # lint
python -m pytest                                  # 71 tests; the pgvector test is skipped unless you set the next line
$env:AI_TEST_DATABASE_URL = "postgresql://threadkart:<password>@localhost:5432/threadkart_test"; python -m pytest
python -m image_search.evaluate --clip            # rewrites docs/evaluation/image-search.md with a CLIP row (~5–10 min)
```

**Without Docker/pgvector** (e.g. a bare local Postgres) set `VECTOR_STORE=memory`: vectors are kept in RAM and rebuilt on start.

### 10.1 If Windows blocks PyTorch (Smart App Control): run the AI service in Docker

On Windows 11 with **Smart App Control** on, `import torch` can fail with `WinError 4551: An Application Control policy has blocked this file ... torch\lib\shm.dll`. Keep Smart App Control on and run the AI service in a Linux container instead (Docker Desktop is already running the database). The image is built from the unchanged `ai-service/Dockerfile`.

A Python environment **outside OneDrive** is still useful for tools that don't need torch (lint, most tests):

```powershell
py -3.12 -m venv "$env:USERPROFILE\venvs\threadkart-ai"
& "$env:USERPROFILE\venvs\threadkart-ai\Scripts\python.exe" -m pip install -r ai-service\requirements.txt -r ai-service\requirements-ml.txt -r ai-service\requirements-dev.txt
cd ai-service; & "$env:USERPROFILE\venvs\threadkart-ai\Scripts\python.exe" -m ruff check .; cd ..
```

Build the image once (10–20 min, ~2 GB; from the project root):

```powershell
docker build --build-arg PYTHON_VERSION=3.12 --build-arg ML=true -t threadkart-ai:local ai-service
```

Start the service (from the project root). The container reaches the database and the API through `host.docker.internal`, reads the sample images from `database\seeds` (read-only), and keeps model weights in the `threadkart-models` volume so they download once:

```powershell
$db = (Select-String -Path .env -Pattern '^DATABASE_URL=(.*)').Matches.Groups[1].Value -replace '@(localhost|127\.0\.0\.1):', '@host.docker.internal:'
docker run --rm --name threadkart-ai -p 127.0.0.1:8000:8000 --env-file .env `
  -e AI_HOST=0.0.0.0 -e "DATABASE_URL=$db" -e MEDIA_BASE_URL=http://host.docker.internal:4000 `
  -e SEED_MEDIA_DIRS=/seeds/photos:/seeds/images -e INDEX_ON_START=false `
  --mount "type=bind,source=$PWD\database\seeds,target=/seeds,readonly" -v threadkart-models:/models `
  threadkart-ai:local
```

`INDEX_ON_START=false` starts the service **without** indexing or clearing earlier failure records; index explicitly (next section). Remove that line to get the normal automatic indexing. The API's `AI_SERVICE_URL=http://localhost:8000` works unchanged. Note: `--env-file` reads `.env` literally, so values there must not be wrapped in quotes.

Run the AI tests in a throwaway container (no database, no Gemini, no model download; `.env` is not mounted):

```powershell
docker run --rm --mount "type=bind,source=$PWD\ai-service,target=/src/ai-service,readonly" --mount "type=bind,source=$PWD\database\seeds,target=/src/database/seeds,readonly" -e LLM_PROVIDER=none -e TEXT_EMBEDDER=none -e IMAGE_EMBEDDER=fabric -e AI_TEST_DATABASE_URL= -w /src/ai-service threadkart-ai:local sh -c "pip install --quiet --target /tmp/pt pytest==9.2.0 && PYTHONPATH=/tmp/pt python -m pytest -p no:cacheprovider -q"
```

### 10.2 Controlled indexing and FashionCLIP (alternative model, off by default)

OpenCLIP (`IMAGE_EMBEDDER=clip`) is the production default. **FashionCLIP** (`patrickjohncyh/fashion-clip`, CLIP ViT-B/32 fine-tuned on fashion products) is available only for comparison and is never used unless you select it. Its vectors are stored as `fashion-clip-v1`, next to (never mixed with) the OpenCLIP rows. Product matching stays on OpenCLIP unless `MATCHING_IMAGE_MODEL` says otherwise.

`index_cli` indexes one model at a time and only when you run it (with the service started as in §10.1, prefix each command with `docker exec -it threadkart-ai`):

```powershell
python -m image_search.index_cli status                              # read-only: images and embeddings per model
python -m image_search.index_cli estimate --model fashion-clip       # read-only: pending count + timing on 5 images (nothing saved)
python -m image_search.index_cli run --model clip --limit 20         # asks for confirmation, then adds up to 20 rows
python -m image_search.index_cli run --model clip --all              # every pending image
```

To try FashionCLIP as the search model, set `IMAGE_EMBEDDER=fashion-clip` (e.g. `-e IMAGE_EMBEDDER=fashion-clip` on `docker run`) after indexing it. Its first load downloads ~600 MB of weights. FashionCLIP has **no fallback**: if it can't load, the AI service stops with an error naming the cause (set `IMAGE_EMBEDDER=clip` to go back to OpenCLIP); it never quietly switches to the colour-and-texture matcher. Offline comparison on the evaluation protocol: `python -m image_search.evaluate --clip --fashion-clip`.

### 10.3 Real-photo evaluation (OpenCLIP vs FashionCLIP vs text search)

Collect and label the photos as described in `docs/evaluation/real-queries/README.md` (photos stay outside the project, e.g. `C:\Users\<you>\threadkart-audit\real-queries\`, with `queries.csv` next to the `photos` folder). Both steps only read the database.

1. Text search (optional; from the project root, the database container running). Runs the website's own catalogue search with each `text_description` inside a read-only transaction that is rolled back:

```powershell
npx tsx backend/scripts/eval-text-search.ts "C:\Users\<you>\threadkart-audit\real-queries\queries.csv" "C:\Users\<you>\threadkart-audit\real-queries\text-results.json"
```

2. Photo search for both models, in the AI-service image (§10.1), with the folder mounted read-only and a read-only database session:

```powershell
docker run --rm --network container:threadkart-db -v threadkart-models:/models -v "C:\Users\<you>\threadkart-audit\real-queries:/rq:ro" -v "C:\Users\<you>\threadkart-audit:/out" -e HF_HOME=/models/huggingface -e HF_HUB_OFFLINE=1 -e DATABASE_URL=postgresql://threadkart:<password>@localhost:5432/threadkart threadkart-ai:<tag> python -m image_search.evaluate_real --queries /rq/queries.csv --photos /rq/photos --text-results /rq/text-results.json --report /out/real-photo-eval.md
```

Leave out `--text-results` if you skipped step 1. The report (`.md` plus `.json`) gives R@1, R@5, R@10, mAP and exact-item R@1 per system, for the `tune` and `test` splits separately; judge on `test`.

### 10.4 StyleFind sample dresses (optional, for the photo-search demo)

`npm run samples:stylefind -- <generated-dresses folder>` adds StyleFindAI's 215 AI-generated dress images as clearly labelled sample listings (seller "StyleFind Sample Collection", stock 0, not for sale), one product per image, written from that image's own details. Nothing existing is changed.

```powershell
npm run samples:stylefind -- "C:\Users\<you>\...\StyleFindAI\dataset\raw\generated-dresses"                      # dry run: writes nothing
npm run samples:stylefind -- "C:\Users\<you>\...\StyleFindAI\dataset\raw\generated-dresses" --apply --receipt "C:\Users\<you>\threadkart-audit\stylefind-import-receipt.json"
npm run samples:stylefind -- --remove                                                                                    # rollback: removes only the sample seller, its listings and files
```

The images are copied to `backend\uploads\public\stylefind-sample\`. Their search embeddings are a separate indexing step (`python -m image_search.index_cli`, §10.2); the images are served by the backend at `/media/uploads/...`, so it must be running (or the folder served) while indexing. Image licence: Stability AI Community License (registration with Stability AI; free commercial use under US$1M annual revenue).

### 10.5 Text search that also looks at the pictures (Option 2A)

A typed search now runs two searches and merges them:

* **Keyword search** (unchanged): words, Indian spelling variants, typo tolerance.
* **Visual text search**: the AI service turns the text into a vector with the image model's *text* side (OpenCLIP by default) and compares it with the product **image** embeddings that are already stored. So "pink dress with small flowers" finds dresses that look like that even when the listing doesn't use those words. No new table and no new indexing; it only reads.

The two rankings are merged with Reciprocal Rank Fusion. When the keyword search found exact matches, those stay first (the visual side only re-orders them and adds look-alikes after them), because CLIP's text side is weak on names like "kanjivaram". Category and every filter apply to visual matches too. If the AI service is down, slow or has no CLIP text side, search quietly uses keywords only (and retries after 30 s).

Settings (`.env`, optional): `TEXT_VISUAL_SEARCH=false` turns it off; `TEXT_VISUAL_LIMIT` (default 24) visual matches are merged; `TEXT_VISUAL_TIMEOUT_MS` (default 2500) is the most a search waits for the AI service. It is used only for the default *Relevance* sort.

The AI service needs the 2A code, so rebuild its image once after applying the patch (only the code layer changes):

```powershell
docker build --build-arg PYTHON_VERSION=3.12 --build-arg ML=true -t threadkart-ai:stage-f2a ai-service
```

Evaluation (read-only; needs that AI image running, e.g. as in §10.1 with `INDEX_ON_START=false`):

```powershell
npx tsx backend/scripts/eval-hybrid-search.ts docs/evaluation/hybrid-text/queries.json "C:\Users\<you>\threadkart-audit\eval-2a"
```

It scores keyword-only vs merged search on 18 fixed queries (descriptive ones like "checked wrap dress", and named textiles like "banarasi silk") and writes `hybrid-eval.md`.

### 10.6 Photo + words (Option 2B)

On **Search with a photo**, the box *Change something* takes a few words: "in blue", "with stripes", "not black". Two things happen:

* The words move the photo's search toward what they describe: query = normalise(photo + w × words), using the image model's text side. `IMAGE_TEXT_WEIGHT` (default 1.0, 0–3) sets w; 0 means the words never change the photo's search.
* A **colour** in the words is a requirement: only products with a variant in that colour family are shown ("maroon" counts as red, "navy" as blue: the shopping assistant's vocabulary). If nothing similar comes in that colour, the closest looks are shown with a note saying so. "not black" drops products that only come in black, and "without checks" drops products labelled with checks (CLIP itself can't follow "not"/"without"). Pattern words like "with stripes" help the search but are not enforced (catalogue pattern labels aren't always right).

Only how the words were understood (colours, patterns) is recorded in search analytics, never the words themselves; the photo is still never stored. Needs the 2B AI image (rebuild as in §10.5, tag `threadkart-ai:stage-f2b`).

Evaluation (read-only; uses StyleFind sample dresses as query photos and compares weights 0, 0.5, 1, 1.5, 2):

```powershell
npx tsx backend/scripts/eval-photo-text.ts "C:\Users\<you>\threadkart-audit\eval-2b"
```

### 10.7 Re-ranking (Option 2C)

After the first search (keyword + picture matching for text, picture similarity for photos), the top 60 results are re-ordered with catalogue facts, using the same rule for both:

* **Kind of garment** named in the words ("kurti", "dress", "saree", "nighty"...) matched by **category** (kurtis and men's kurtas for "kurti"). Words asking for cloth ("fabric", "material", "for kurti") prefer fabrics over ready-made garments. Product usage tags are not used for this: they say what a fabric is *good for*.
* **Colour**: a colour in the words; for a photo without colour words, how much of the photo's colour palette the product's colours cover.
* **Pattern** named in the words (another print counts half).

**Colour words in a text search (Option 2D)** are a requirement, like in photo search: "lehenga in red" shows only lehengas that come in red, each card showing its red photo when the catalogue has one. The page says so, with a **Show all colours** link; if nothing comes in that colour, all colours are shown with a note. Choosing colours yourself in the **Colour** filter takes over. `TEXT_COLOUR_FILTER=false` in `.env` turns it off. It needs the AI service (which understands the colour words); without it, search falls back to keywords as before.

Weights (in `backend/src/modules/catalogue/rerank.ts`, adapted from StyleFindAI): text search keeps 60% on the first-stage order (garment 20%, colour 12%, pattern 8%); photo search keeps 65% on picture similarity (colour 15%, pattern 10%, garment 10%). Parts that don't apply are left out, so a search with no such words keeps its order exactly (e.g. "banarasi silk"). Photo results show up to two short reasons ("Stripes", "Similar colours"). `SEARCH_RERANK=false` in `.env` turns it off. Read-only, like the rest of search.

The AI service needs the 2C code (tag `threadkart-ai:stage-f2c`). Both evaluations (§10.5 and §10.6) report the effect of re-ranking.

## 10b. Fabric assistant: Gemini (Phase 6)

The assistant works without any key in **basic mode** (rule-based understanding, direct catalogue matches, guide excerpts). To get AI-written replies:

1. Open https://aistudio.google.com, sign in, and create an API key (**Get API key**). Keep it secret: it goes only in `.env`, never in code or Git.
2. In AI Studio's rate-limit page, pick a model that shows free-tier limits for your project (a stable *Flash-Lite* or *Flash* model). Put its exact model id in `GEMINI_MODEL`.
3. In `.env`:
   ```
   LLM_PROVIDER=gemini
   GEMINI_API_KEY=<your key>
   GEMINI_MODEL=<model id from AI Studio>
   ```
4. For semantic retrieval install the ML extras (same file as CLIP): `pip install -r requirements-ml.txt --extra-index-url https://download.pytorch.org/whl/cpu`. The multilingual sentence model (~470 MB) downloads on first start.
5. Restart the AI service. The log should say `assistant ready: llm=<your model> semantic=on`. Then open http://localhost:5173/assistant or use the **Ask ThreadKart** button.

**Measure it:** `python -m shopping_assistant.evaluate --llm --answers` (≈5 minutes; it pauses between calls to stay inside free-tier limits). It rewrites `docs/evaluation/shopping-assistant.md` with Gemini's understanding accuracy and answer-grounding pass rate.

**Privacy:** on the free tier, Google states that submitted content is used to improve its products. The assistant therefore never sends account details; e-mail addresses, phone numbers and long numbers in messages are replaced with placeholders before the call, and only catalogue facts are added.

**Quota:** if Gemini answers 429 (quota) the assistant switches to basic mode for 60 s and says so in the reply. Identical questions are cached for 10 minutes.

## 10c. Product matching evaluation (Phase 7)

Matching works as soon as the AI service runs (no extra keys). To check its quality with **your own** judgement:

```powershell
cd ai-service
.\.venv\Scripts\Activate.ps1
python -m matching.label_sheets   # writes matching/eval/sheets/sheet-1..7.jpg + pairs.json
# open each sheet, and in matching/eval/labels.json set every pair to "GOOD" or "POOR"
python -m matching.evaluate       # rewrites docs/evaluation/product-matching.md
```

The sheets show pairs without scores or which list they came from, so you can't be biased by the matcher. With CLIP installed (§10) "More like this" uses CLIP vectors for the visual part; re-run the evaluation after switching.

## 10d. Demand intelligence (Phase 8)

Runs inside the AI service every `DEMAND_INTERVAL_MINUTES` (default 60) and on **Recompute now**. Settings in `.env`: `DEMAND_MIN_USERS` (k-anonymity threshold, default 5, read by both the API and the AI service), `DEMAND_WINDOW_WEEKS`, `DEMAND_TIMEZONE`.

* With the ML extras installed (§10b step 4) grouping also uses the multilingual sentence model, so synonyms such as "lyocell"/"tencel" merge; the dashboard says which method ran.
* Measure grouping and trend detection:
  ```powershell
  cd ai-service
  python -m demand_intelligence.evaluate              # lexicon + character n-grams
  python -m demand_intelligence.evaluate --sentence   # also the sentence model
  ```
* The demand-job database test runs when `AI_TEST_DATABASE_URL` points at `threadkart_test` (after `npm test`): `$env:AI_TEST_DATABASE_URL = "postgresql://threadkart:<password>@localhost:5432/threadkart_test"; pytest tests/test_demand_job.py`.

## 10e. Forecasting (Phase 9)

Needs `xgboost`, `scikit-learn` and `scipy` (in `requirements.txt`). Settings in `.env`: `FORECAST_HORIZON_WEEKS` (8), `FORECAST_DATA` (`auto` uses real orders once they cover `FORECAST_MIN_REAL_WEEKS` = 26 weeks across 10+ products, else the synthetic history), `FORECAST_MODEL` (`auto` or a model name), `FORECAST_INTERVAL_HOURS` (24).

```powershell
cd ai-service
python -m forecasting.synth          # labelled synthetic history for the current catalogue
python -m forecasting.evaluate       # rewrites docs/evaluation/forecasting.md (about a minute, no database needed)
```

## 10f. All tests, end-to-end tests and the production stack (Phase 10)

**Every automated check** (the same ones CI runs):

```powershell
npm run lint; npm run typecheck
npm test                                   # backend (needs the db container) + frontend
cd ai-service; ruff check .; pytest; cd ..
npm audit
```

**End-to-end tests** (Playwright drives a real browser through the running app). Start the
backend, frontend and AI service as in §8–§10 first, with `AUTH_CREDENTIAL_LIMIT=500` in `.env`
(the tests sign in many times; production refuses values above 50). Then:

```powershell
npx -w @threadkart/e2e playwright install chromium     # once
$env:ADMIN_PASSWORD = "<the admin password from .env>"
$env:DATABASE_URL = "postgresql://threadkart:<password>@localhost:5432/threadkart"   # the tests mark their shopper verified
npm run e2e                                            # desktop + mobile, about 1–2 minutes
npm run e2e:report -w @threadkart/e2e                  # HTML report of the last run
```

The AI tests (`@ai`) run only when the AI service answers on `http://127.0.0.1:8000/health`, and are skipped otherwise.

**Production stack on your machine** (Docker Desktop):

```powershell
Copy-Item .env.production.example .env.production
# For a local try-out: SITE_ADDRESS=localhost and FRONTEND_ORIGIN=https://localhost (Caddy uses its
# own local certificate, so the browser shows a warning once). Production still requires real
# Cloudinary, Razorpay test and SMTP settings: the API refuses to start without them.
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
docker compose --env-file .env.production -f docker-compose.prod.yml ps
```

A real server deployment (domain, HTTPS, CI/CD, backups) is covered in [DEPLOYMENT.md](DEPLOYMENT.md).

## 11. Create the GitHub repository

```powershell
git init
git add .
git status            # confirm .env is NOT listed
git commit -m "Phase 0-1: architecture, schema, auth foundation"
git branch -M main
# create an empty repo named threadkart on github.com first, then:
git remote add origin https://github.com/<your-username>/threadkart.git
git push -u origin main
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| Photo search shows "0 similar products" | Make sure the AI service and the backend are both running; the AI service indexes all photos within about a minute of the backend being up (older versions gave up if the AI service started first). Check progress with the status command in §10. For real photos taken on a phone, install the CLIP model (`pip install -r requirements-ml.txt`, §10): the built-in matcher compares colour and texture only. |
| Forecasting / Insights say "No forecast yet" | Start the AI service, then **Admin → Forecasting → Create demo sales history & forecast** (development only, about a minute), or run `npm run demo:reset` with the AI service running. |
| Old product pictures still show, searching "kurties" finds nothing, or the menu shows only *Fabrics by the metre* | The database still holds the old catalogue (older versions of `demo:reset` stopped before loading it when `.env` had Razorpay keys). Stop `npm run dev`, then run `npm run db:migrate` and `npm run demo:reset` in the new folder (the home page heading should read "Sarees, suits & fabric, straight from the loom."). Then press **Ctrl+F5** once. Image URLs now carry a version (`?v=…`), so this happens at most once. |
| `port 5432 is already allocated` | Another Postgres is running. Set `POSTGRES_PORT=5433` in `.env` and update `DATABASE_URL`. |
| `relation "users" does not exist` | Run `npm run db:migrate`. |
| `Invalid environment configuration` on start | The listed variables are missing or too short in `.env` (secrets need 32+ characters). |
| Tests fail with `Refusing to reset non-test database` | `TEST_DATABASE_URL` must end in `_test`. |
| `npm install` fails building argon2 | Use Node 24 LTS (prebuilt binaries); avoid odd-numbered Node versions. |
| `POSTGRES_PASSWORD` error on `up` | `.env` missing or not in the project root. |
| Docker says WSL 2 is not installed | `wsl --install` in an admin PowerShell, then reboot. |
