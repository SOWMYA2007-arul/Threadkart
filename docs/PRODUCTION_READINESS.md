# Production readiness

**Verdict: ready to deploy as a public portfolio demo** (Razorpay Test Mode, sample or test data).
**Not ready to take real customers' money or personal data.** The items in §2 remain, and most
of them are operational or legal rather than code.

This follows the brief's rule: *"Do not claim the project is production-ready until security,
testing and deployment checks have been completed."* The checks below were completed in development
and CI. The ones that can only happen on a real server are listed separately in §3.

## 1. Done and verified

| Area | Status | Evidence |
|---|---|---|
| Automated tests | ✅ 345 passing: backend 147, frontend 52, AI 129 (+2 pgvector tests that run in CI), E2E 17 (desktop + mobile) | `npm test`, `pytest`, `npm run e2e`; repeated E2E runs to check for flakiness |
| Spec §13 test areas | ✅ auth, role permissions, product creation, search, cart calculations, MOQ, stock reservation, checkout, payment verification, order processing, image upload, AI search relevance, assistant accuracy, matching quality, demand analytics, forecasting | [ARCHITECTURE §16](ARCHITECTURE.md), [evaluation/](evaluation/README.md) |
| Security controls (§14) | ✅ every requirement mapped to code and a test | [SECURITY.md](SECURITY.md) |
| Authorisation | ✅ all 94 API routes checked for 401/403 by role; new routes fail CI until classified | `backend/tests/security.test.ts` |
| Dependencies | ✅ `npm audit`: 0 vulnerabilities; `pip-audit`: none | CI `security` job |
| Secrets | ✅ none in the repository; production refuses weak or placeholder config | `.secrets.baseline`, `env.ts` guard tests |
| Performance | ✅ hot catalogue paths optimised and measured at 20k listings; LCP ≤ 1.2 s and CLS ≤ 0.01 on throttled mobile | [PERFORMANCE.md](PERFORMANCE.md) |
| Containers | ✅ Dockerfiles (multi-stage, non-root, health checks); build steps reproduced natively and run in production mode | [DEPLOYMENT.md](DEPLOYMENT.md) |
| HTTPS + headers | ✅ Caddy with automatic certificates, HSTS, strict CSP (checked in Chromium: no violations) | `deploy/Caddyfile` |
| Backups | ✅ daily verified `pg_dump`, checksums, retention, tested restore | `deploy/backup/` |
| CI/CD | ✅ lint, tests, audits, E2E on the production build, image builds, SSH deploy with health check and automatic rollback | `.github/workflows/` |

## 2. Still needed before real customers

| # | Item | Why it matters | Effort |
|---|---|---|---|
| 1 | **Independent security review / penetration test** | Self-testing finds what the author thought of | external |
| 2 | **Privacy compliance (India's DPDP Act 2023)**: privacy policy, consent for analytics, data-retention and deletion process, grievance officer | Legal requirement for personal data | legal + small code (account deletion/export) |
| 3 | **Razorpay live mode**: KYC, live keys, settlement and refund reconciliation | Test Mode moves no real money | business + config |
| 4 | **Seller payouts** (Razorpay Route or manual settlement) | The platform collects payment but has no automated way to pay sellers | new feature |
| 5 | **GST compliance review** of invoices and tax rates by an accountant | Invoices are generated from configured rates, not verified by a professional | external |
| 6 | **Monitoring and alerting**: uptime checks, error tracking (e.g. Sentry), disk and backup alerts | Today you'd find out about an outage from a user | ½ day |
| 7 | **Off-site backups** configured and a restore drill on the real server | Local dumps die with the disk | 1 hour |
| 8 | **Real-data AI re-evaluation**: CLIP and Gemini rows, real search logs for demand grouping, ≥ 26 weeks of orders for forecasting, your own matching labels | Current numbers are partly synthetic or developer-labelled | after launch |
| 9 | **Transactional email deliverability** (SPF/DKIM/DMARC for the sending domain) | Verification and reset emails land in spam otherwise | 1 hour |
| 10 | **Scale-out readiness** (shared rate-limit store, managed Postgres) | Only needed past one server | when needed |

## 3. Do on the first real deployment

The [post-deploy smoke test](DEPLOYMENT.md#7-post-deploy-smoke-test) covers what the sandbox couldn't:
- real image builds;
- a real certificate;
- Cloudinary uploads;
- a Razorpay test payment and its webhook;
- email delivery;
- CLIP loading.
