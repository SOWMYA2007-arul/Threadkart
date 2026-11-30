# Deploying ThreadKart

ThreadKart deploys as **one Linux VM running Docker Compose**: six containers, HTTPS through
Caddy with automatic Let's Encrypt certificates, daily database backups, and GitHub Actions
building images and deploying on every push to `main`. This works on any cloud that offers a
VM (AWS EC2/Lightsail, Azure, Google Cloud, DigitalOcean, Hetzner, Oracle Cloud and so on), so
the provider is your choice.

> **What was verified, and how.** Docker Hub is unreachable from the sandbox this was built in,
> so the images themselves were **not built there**. Instead:
> - each image's steps were reproduced natively (same install commands, same file layout) and the
>   result run in production mode;
> - `docker compose config` validated the stack;
> - the Caddyfile's security headers were tested against the production build in Chromium (no
>   Content-Security-Policy violations on 12 pages);
> - backup → restore was tested end to end.
>
> The first real image build happens in CI (`images` job). That job also runs `caddy validate`.
> Do the post-deploy smoke test (§7) on the first real deployment.

## 1. What runs

```
                Internet
                   │  80 / 443
           ┌───────▼────────┐
           │  web (Caddy)   │  HTTPS, security headers, React build, gzip/zstd
           └───┬────────┬───┘
       /api/*, /media/*  │ everything else → /srv (the SPA)
           ┌───▼────────┐
           │  backend   │  Node/Express API  ──────►  Cloudinary, Razorpay, SMTP
           └───┬────┬───┘
               │    │ X-Service-Token
               │ ┌──▼──────────┐
               │ │     ai      │  FastAPI: photo search, assistant, matching,  ──► Gemini (optional)
               │ └──┬──────────┘  demand intelligence, forecasting
           ┌───▼────▼───┐
           │     db     │  PostgreSQL 17 + pgvector      ◄── backup (daily pg_dump)
           └────────────┘
   migrate: one-off container that applies migrations before the API starts
```

Only `web` publishes ports. The database, API and AI service sit on the internal Docker
network, and nothing else is reachable from outside.

## 2. What you need

| Item | Notes |
|---|---|
| A VM | Ubuntu 24.04 LTS. **2 vCPU / 4 GB RAM** with `AI_ML=false`; **4 vCPU / 8 GB** with `AI_ML=true` (CLIP + sentence-transformers need ~3 GB for the AI container). 30 GB disk. |
| A domain | An A (and AAAA, if IPv6) record pointing at the VM. Required for HTTPS. |
| Firewall | Allow inbound 22 (SSH, ideally your IP only), 80 and 443 (TCP) and 443 (UDP, HTTP/3). Nothing else. |
| Cloudinary | Free account: cloud name, API key, API secret. Production refuses local disk storage. |
| Razorpay | **Test Mode** keys and a webhook secret. Production refuses the built-in mock gateway. |
| SMTP | Any transactional provider (password resets and verification emails). Production refuses to start without it. |
| Gemini (optional) | AI Studio API key for the assistant. Without it the assistant runs in rule-based basic mode. |

## 3. Prepare the server (once)

```bash
# On the VM, as a sudo user
sudo apt-get update && sudo apt-get -y upgrade
curl -fsSL https://get.docker.com | sudo sh          # Docker Engine + compose plugin
sudo usermod -aG docker $USER && newgrp docker
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443 && sudo ufw enable
sudo mkdir -p /opt/threadkart && sudo chown $USER /opt/threadkart
```

Docker publishes ports by writing its own iptables rules, which bypass `ufw`. That's why
`docker-compose.prod.yml` only publishes ports on `web`. Don't add `ports:` to the other services.

## 4. First deployment (by hand)

From your machine (PowerShell or any shell), copy the stack definition:

```powershell
scp docker-compose.prod.yml .env.production.example user@your-server:/opt/threadkart/
ssh user@your-server "mkdir -p /opt/threadkart/deploy/backup"
scp deploy/Caddyfile user@your-server:/opt/threadkart/deploy/
scp deploy/backup/backup.sh deploy/backup/restore.sh user@your-server:/opt/threadkart/deploy/backup/
```

On the server:

```bash
cd /opt/threadkart
cp .env.production.example .env.production && chmod 600 .env.production
nano .env.production        # fill in every REQUIRED value; secrets: openssl rand -hex 32
chmod +x deploy/backup/*.sh

C="docker compose --env-file .env.production -f docker-compose.prod.yml"
# Images: from GHCR once CI has pushed them (see §5)…
$C pull
# …or build them on the server instead (slower; needs the full repository checked out here):
# $C build

$C up -d                    # migrate runs first, then the API, AI service, web and backups
$C ps                       # every service "running"/"healthy"; migrate "exited (0)"
$C logs -f web              # watch Caddy obtain the certificate

# Create the first admin (uses ADMIN_EMAIL / ADMIN_PASSWORD from .env.production),
# then delete ADMIN_PASSWORD from the file.
$C run --rm backend node dist/scripts/create-admin.js
```

**Portfolio demo with the sample catalogue (optional):** set `SERVE_SAMPLE_MEDIA=true` and a
private `SEED_SELLER_PASSWORD` (12+ characters) in `.env.production`, run `$C up -d` again, then:

```bash
$C run --rm backend node dist/scripts/seed.js --force --no-synthetic-events
```

Sample sellers are marked `is_sample` and use `@sample.threadkart.local` addresses. Real
sellers and orders are never touched, and re-running replaces only the sample data.

## 5. Continuous delivery (GitHub Actions)

`.github/workflows/ci.yml` runs on every push and pull request:

| Job | What it does |
|---|---|
| `web` | lint, typecheck, backend integration tests (real pgvector), frontend tests, build |
| `ai` | ruff, pytest, including the pgvector store tests |
| `security` | `npm audit --audit-level=high`, `pip-audit` on all requirement files, `detect-secrets` against `.secrets.baseline` |
| `e2e` | migrates and seeds a fresh database, starts the API, AI service and the **production** frontend build, runs Playwright on desktop and mobile; uploads the report on failure |
| `images` | builds the three images (pull requests: build only; `main`: push to `ghcr.io/<owner>/threadkart-{backend,web,ai}` tagged `latest` and the commit SHA) |

`.github/workflows/deploy.yml` runs after CI succeeds on `main` (or by hand). It:
1. copies `docker-compose.prod.yml`, the Caddyfile and the backup scripts to the server;
2. pulls the images for that commit and restarts the stack (migrations run first);
3. checks `https://<your domain>/api/v1/health`;
4. **rolls back to the previous release automatically** if the health check fails.

One-time setup in the repository settings:

1. **Environments → New environment → `production`.** Optionally add yourself as a required
   reviewer, so every deploy waits for a click.
2. Environment **secrets**:
   - `DEPLOY_HOST`: server name or IP;
   - `DEPLOY_USER`: an SSH user in the `docker` group;
   - `DEPLOY_SSH_KEY`: a private key made just for deploys (`ssh-keygen -t ed25519 -f deploy_key`); put the public half in the server's `~/.ssh/authorized_keys`;
   - `DEPLOY_KNOWN_HOSTS`: output of `ssh-keyscan -t ed25519 <host>`, which pins the host key so the workflow can't be redirected to another machine;
   - `DEPLOY_PATH`: `/opt/threadkart`.
3. Environment **variable** `SITE_URL`, e.g. `https://threadkart.example.com`.
4. Set `IMAGE_PREFIX` in the server's `.env.production` to `ghcr.io/<your-github-user-lowercase>/threadkart`.

The deploy logs in to GHCR with the workflow's short-lived token, so private packages work and no
registry password is stored on the server.

**Migrations and rollbacks:** migrations only move forward. Rolling back the images doesn't undo
them, so write migrations that the previous release can still run against (add columns and
tables, don't rename or drop them in the same release). All current migrations follow this rule.

## 6. Operations

```bash
C="docker compose --env-file .env.production -f docker-compose.prod.yml"
$C ps                                   # status and health
$C logs --tail 200 backend              # JSON logs (rotated: 5 × 10 MB per service)
$C restart backend
```

**Deploy a specific version or roll back by hand:**
Actions → Deploy → Run workflow → tag = an earlier commit SHA. Or on the server:
`IMAGE_TAG=<sha> $C up -d`.

### Backups

The `backup` container runs `pg_dump` every `BACKUP_INTERVAL_HOURS` (default 24) into
`BACKUP_DIR` (default `/opt/threadkart/backups`). For each run it:
- checks the dump can be read back (`pg_restore --list`);
- writes a SHA-256 checksum next to it;
- keeps the newest `BACKUP_KEEP` dumps (default 14).

```bash
ls -lh backups/                                              # what you have
$C run --rm -e BACKUP_ONCE=1 backup                          # take one now (e.g. before a risky change)
$C run --rm --entrypoint /scripts/restore.sh backup /backups/<file>.dump threadkart   # verify only
```

**Restore** (replaces the current data):

```bash
$C stop backend ai web
$C run --rm --entrypoint /scripts/restore.sh backup /backups/<file>.dump threadkart --yes
$C up -d          # migrate re-applies anything newer than the backup
```

**Copy backups off the server.** Dumps on the same disk die with the disk. Sync the folder to
object storage daily, for example with rclone (S3, Backblaze B2, Google Drive and others):

```bash
# crontab -e   (after `rclone config` creates a remote called "offsite")
30 3 * * * rclone copy /opt/threadkart/backups offsite:threadkart-backups --max-age 48h
```

**Test a restore regularly:** restore the newest dump into a scratch database and count rows.
The scripts were tested this way: every table matched, and a tampered dump was refused by the checksum check.

Backups contain personal data (names, addresses, phone numbers). Keep the off-site bucket private
and encrypted, and delete old copies on the same schedule as local ones.

### Secrets

- All secrets live only in `.env.production` (mode 600) and GitHub environment secrets.
- Rotating `JWT_ACCESS_SECRET` invalidates outstanding access tokens. Browsers quietly get new
  ones from their refresh cookie, so nobody is signed out. To sign **everyone** out (e.g. after a
  suspected leak), also revoke the sessions:
  `$C exec db psql -U threadkart -c "UPDATE auth_sessions SET revoked_at = now(), revoke_reason = 'ADMIN' WHERE revoked_at IS NULL"`.
- Rotating `ANALYTICS_HASH_SECRET` breaks continuity of anonymised analytics, so do it only if it leaks.
- The API refuses to start in production with missing or weak secrets, the mock payment provider,
  local file storage, `COOKIE_SECURE=false`, an `http://` frontend origin or a high
  `AUTH_CREDENTIAL_LIMIT` (see `backend/src/config/env.ts`; tested in `security.test.ts`).

### Scaling beyond one VM

The stack assumes one API instance: rate limits and catalogue caches live in memory (see
SECURITY.md and PERFORMANCE.md). To scale out:
1. move Postgres to a managed service (with automated backups);
2. move rate limiting to Redis;
3. run several backend containers behind Caddy or a load balancer;
4. keep the AI service separate (it's CPU-heavy).

## 7. Post-deploy smoke test

Do this after the first deployment and after infrastructure changes:

- [ ] `https://<domain>` loads, and `http://` redirects to `https://`.
- [ ] Headers are right: `curl -sI https://<domain> | grep -iE "strict-transport|content-security|x-frame"`.
- [ ] `curl https://<domain>/api/v1/health` returns `"db":"ok"`.
- [ ] `https://<domain>/api/docs` returns 404 (API docs are disabled in production).
- [ ] You can register, verify by email (a real email arrives), sign in, and sign out.
- [ ] A seller can upload a photo, and it's served from `res.cloudinary.com`.
- [ ] A test-mode Razorpay payment confirms the order; then check Razorpay → Webhooks shows a successful delivery.
- [ ] Photo search and the assistant answer. Check `$C logs ai` for "degraded" if CLIP couldn't load.
- [ ] `ls backups/` shows a dump after the first interval (or run `BACKUP_ONCE=1` now).
- [ ] The browser console shows no Content-Security-Policy errors on the home, product, checkout and admin pages.
