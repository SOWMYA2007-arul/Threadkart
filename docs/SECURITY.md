# ThreadKart security

This document covers what ThreadKart protects, what attacks it is designed for, how each
requirement in the project brief (§14) is implemented, and which automated test proves it.
Where something is only partly covered, it says so.

> **Status:** these controls are implemented and tested in development and CI. They have **not**
> had an independent penetration test. A real launch would also need the operational items in
> "Known limits" below.

## 1. What needs protecting

| Asset | Why it matters | Where it lives |
|---|---|---|
| Customer accounts and sessions | Account takeover lets someone order to a different address or read order history | `users`, `refresh_tokens`, browser cookies |
| Seller accounts | A hijacked seller can change prices, stock, or listings | `users`, `sellers` |
| Admin accounts | Full control of moderation, sellers and audits | `users` (role `ADMIN`) |
| Payment state | Marking an unpaid order as paid ships goods for free | `payments`, `orders` |
| Seller verification documents (GST, ID) | Personal and business identity data | private storage, served only via short-lived signed links to admins |
| Customer addresses and phone numbers | Personal data | `addresses`, order snapshots |
| Search and browsing behaviour | Privacy: individual histories must not be exposed | `search_events`, `product_events` (actor hashed) |
| Secrets (JWT key, Razorpay keys, AI token, Gemini key) | Each one unlocks something above | environment variables only |

**Not stored at all:** card numbers, UPI PINs, CVVs. Razorpay's hosted checkout collects them;
ThreadKart only receives order/payment ids and a signature.

## 2. Threat model

| # | Threat | Main defences |
|---|---|---|
| T1 | Password guessing / credential stuffing | Argon2id hashes; 20 attempts per 15 min per IP on login, registration and reset; same error for unknown email and wrong password |
| T2 | Stolen access token (e.g. via XSS) | Tokens live 15 min, in memory only (never `localStorage`); React escapes all output (no `dangerouslySetInnerHTML` in the codebase); strict CSP on the API |
| T3 | Stolen or replayed refresh token | `HttpOnly`, `SameSite=Strict`, `Secure` cookie scoped to `/api/v1/auth`; rotated on every use; a reused token revokes its whole family; only a SHA-256 hash is stored |
| T4 | Cross-site request forgery | Bearer tokens for the API (not sent automatically); for the cookie endpoints: `SameSite=Strict` + double-submit CSRF token + `Origin` allow-list |
| T5 | Privilege escalation (customer → seller/admin, seller → another seller's data) | Server-side role check on every route; every seller query is scoped by `seller_id`; fields such as `role` are never taken from request bodies |
| T6 | Forged payment confirmation | Server verifies the Razorpay HMAC signature and order id; webhooks verified on the raw body with a separate secret; duplicate events ignored; invalid signatures audited |
| T7 | SQL injection | Every query is parameterised (`$1…`); sort/filter options are allow-listed by zod schemas |
| T8 | Malicious uploads (scripts disguised as images, oversized files, path traversal) | Type detected from magic bytes, not names; 5 MB / 1 file limit; EXIF and GPS stripped; random server-chosen file names; private documents in a separate folder that is never served |
| T9 | Leaking internals through errors | One error envelope (`code`, `message`, `requestId`); stack traces and SQL only in server logs |
| T10 | Abuse of costly AI endpoints | Per-user/IP rate limits (assistant 20 per 10 min, photo search 12 per min); the AI service is internal and requires a service token |
| T11 | Re-identifying shoppers from demand analytics | Actors stored as keyed hashes; demand groups below 5 distinct users are withheld in SQL, not just hidden in the UI |
| T12 | Secrets committed to the repository | `.env` git-ignored; startup refuses placeholder or weak secrets in production; CI secret scan against an audited baseline |
| T13 | Tampering with audit history | `audit_logs` is append-only (a database trigger rejects `UPDATE` and `DELETE`) |

## 3. Requirements → implementation → tests

Brief §14 requirement by requirement. Test files are under `backend/tests/` unless shown otherwise.

| Requirement | Implementation | Automated proof |
|---|---|---|
| Password hashing | Argon2id (19 MiB memory, 2 passes) in `lib/password.ts`; rehash on login if parameters change | `auth.test.ts` asserts the stored hash starts with `$argon2id$` |
| Server-side RBAC | `authenticate` + `requireRole` middleware; seller routes scoped by `seller_id` | `security.test.ts` **authorisation matrix**: discovers all 94 routes from the source, checks each protected one returns 401 anonymously and 403 for every wrong role, and fails if a new route is not classified. Also tests seller-to-seller isolation. E2E `access.spec.ts` checks the same in the browser |
| Input validation | zod schemas shared between frontend and backend (`shared/src`), `validateBody`, typed query parsing | `catalogue.test.ts` (invalid filters), `security.test.ts` (bad filters → 400 with the standard envelope) |
| SQL injection protection | Parameterised queries throughout; no string-built SQL from user input | `security.test.ts` sends injection payloads to search, sort, category and id; checks status codes, no hashes in output, and the product count is unchanged |
| Rate limiting | `middleware/rateLimit.ts`: credentials, email, checkout, payments, events, assistant, photo search | `auth.test.ts` "rate-limits credential attempts"; production refuses `AUTH_CREDENTIAL_LIMIT` > 50 |
| Secure cookies / tokens | `lib/cookies.ts`, `auth.service.ts` (rotation, reuse detection) | `auth.test.ts`: cookie flags, rotation, reuse revokes the family, logout; `security.test.ts`: forged, `alg: none` and garbage tokens → 401 |
| HTTPS in production | Caddy terminates TLS with automatic certificates and redirects HTTP; HSTS header; `Secure` cookies forced in production | `security.test.ts` checks HSTS and that production refuses `COOKIE_SECURE=false` and `http://` origins. *TLS itself is verified at deployment, see DEPLOYMENT.md* |
| CORS | Allow-list from `FRONTEND_ORIGIN`, credentials only for listed origins | `security.test.ts`: allowed origin echoed, foreign origin and foreign preflight refused |
| Security headers | `helmet` (CSP, frame-ancestors, nosniff, referrer policy, COOP) on the API; `deploy/Caddyfile` adds HSTS, a strict CSP (no inline scripts, no `eval`), `X-Frame-Options: DENY` and a Permissions-Policy for the SPA | `security.test.ts` "sends security headers"; the SPA's CSP was checked in Chromium against the production build (no violations) |
| Environment-based secrets | `config/env.ts` (backend) and `core/config.py` (AI) validate at startup and refuse placeholders, short secrets, the mock payment provider and local file storage in production | `security.test.ts` "production configuration guard" starts the config in a fresh process and checks it refuses each unsafe setting; `.secrets.baseline` + CI `detect-secrets` step |
| File upload validation | `middleware/upload.ts`, `lib/files.ts` | `files.test.ts` (magic bytes, EXIF/GPS stripping), `image-search.test.ts` (non-images rejected before the AI service sees them), AI `test_api.py` (oversized → 413); `security.test.ts` (path traversal on `/media`) |
| Payment webhook verification | `modules/payments` (HMAC over the raw body, constant-time compare, idempotent by event id) | `commerce.test.ts` "rejects tampered signatures…", "confirms from a signed webhook, ignores duplicates and rejects forgeries" |
| Never store raw card details | Razorpay hosted checkout; no card fields in the schema or API | Schema review (`database/migrations`); no card fields in `shared` types |
| Audit logs | `audit_logs` table, append-only trigger; admin decisions, document views, payment signature failures, refresh-token reuse, demand/forecast runs | `dashboards.test.ts`, `demand.test.ts`, `forecast.test.ts` assert audit rows; trigger tested in `security.test.ts` ("audit history is append-only") |
| Database backups | `backup` service in `docker-compose.prod.yml` (daily `pg_dump`, retention), `scripts/restore.sh` | Backup and restore tested end to end, see DEPLOYMENT.md |
| Privacy-conscious analytics | Keyed actor hashes (`ANALYTICS_HASH_SECRET`); k = 5 minimum users enforced in SQL | `demand.test.ts` "withholds the overview below k" |
| Internal AI service | Service token checked with `hmac.compare_digest`; not exposed publicly in the production compose file | AI `test_api.py` "every route except health requires the service token" (enumerates all routes) |
| Error responses don't leak | Central `errorHandler`; request ids for support | `security.test.ts` "error responses use the standard envelope and never include stack traces or SQL" |
| Mass assignment | Explicit field lists in update schemas | `security.test.ts` "profile updates ignore fields a user must not set" |
| Body size limits | 100 KB JSON, 256 KB webhook, 5 MB upload | `security.test.ts` "rejects oversized JSON bodies"; AI `test_api.py` |

## 4. Dependency and secret scans (latest run)

| Check | Result |
|---|---|
| `npm audit` (all workspaces, incl. dev) | 0 vulnerabilities |
| `pip-audit` on `requirements.txt`, `requirements-ml.txt`, `requirements-dev.txt` | No known vulnerabilities |
| `detect-secrets` over the repository | 17 findings, all reviewed: placeholders in `.env.example`, CI's throwaway test-database password, test-only secrets in `vitest.config.ts`, test passwords, and the mock payment provider's fixed keys (that provider is refused in production). Recorded in `.secrets.baseline`; CI fails on anything new |

CI runs all three on every push (see `.github/workflows/ci.yml`).

## 5. Findings fixed during the Phase 10 review

- **Mobile layout let hidden text escape the page width** (not a security issue, but it broke tap targets): fixed in `Matches.tsx`; guarded by E2E `layout.spec.ts`.
- **Production would have accepted `COOKIE_SECURE=false` or an `http://` frontend origin.** Both are now startup errors.
- **The SPA's strict CSP (no `eval`) was being tripped by zod**, which probes for `new Function` whenever a schema is created. A same-origin `zod-jitless.js` now switches zod to jitless mode before any module loads. Testing the production build in Chromium with the exact Caddy headers then showed no CSP violations on 12 pages, admin dashboards included.
- **A production demo seed would have used the sample sellers' published default password.** `seed.js --force` in production now requires a private `SEED_SELLER_PASSWORD`.
- **Demo data can never reach a live site as "real" activity.** `npm run demo:reset` creates fictional customers, orders and verified-purchase reviews for testing. It refuses to run when `NODE_ENV=production` (no override flag), and everything it creates belongs to `@demo.threadkart.local` accounts that the next run removes. The plain catalogue seed (`db:seed --force`) creates no orders or reviews.
- **Re-seeding the sample catalogue failed once anyone had ordered from a sample seller** (it tried to delete the seller). Sample sellers are now updated in place, so customers' order history is never touched.
- **Stock-movement history for another seller's variant answered `200 []` instead of `404`.** No data leaked (the query was already scoped to the seller), but it was the only seller route that differed. It now returns 404 like the rest.

- **Admin-initiated password resets** (Admin → Users → Reset password) send the user a single-use, hashed, 24-hour token by email; the admin never sees or chooses a password. Not available for admin accounts or yourself. Every reset is audited. Outside production the API also returns the link so it can be tested without SMTP; production responses never include it.
- **The demo's admin actions** are made by `operations@demo.threadkart.local`, whose password is a fresh random value on every reset, never printed or stored anywhere but as an Argon2id hash. It exists only so the audit log shows real entries; the demo script still refuses to run in production.
- **`photos:fetch`** only downloads from `images.pexels.com` over HTTPS (other hosts in an API response are refused), only JPEGs under 6 MB, and reads the API key from the environment or `.env` without logging or writing it.

## 6. Known limits

These are honest gaps, not oversights to hide:

- **Access tokens are stateless.** A suspended user keeps API access until their current access token expires (at most 15 minutes). Suspension revokes all refresh tokens immediately. If instant revocation becomes necessary, add a per-request user-status check (one indexed query).
- **Rate limits are kept in memory.** This is correct for the single backend instance in the production compose file. Running several replicas needs a shared store (Redis or Postgres).
- **No WAF or bot management.** Behind Cloudflare or a similar proxy this would come for free; it's not part of this repository.
- **No penetration test, no formal privacy review (DPDP Act 2023).** Both would be required before handling real customers' data.
- **Email is development-grade** unless SMTP is configured; password-reset links rely on the mailbox being secure.
- **Seller KYC is manual.** Admins view uploaded documents; there is no automated GST/PAN verification.

## 7. Reporting a vulnerability

This is a portfolio project. Please report issues privately to the repository owner rather than
opening a public issue.
