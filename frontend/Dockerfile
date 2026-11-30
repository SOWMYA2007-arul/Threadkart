# syntax=docker/dockerfile:1.7
# ThreadKart web tier: the React build served by Caddy (automatic HTTPS), which also proxies
# /api and /media to the backend container. Build from the repository root:
#   docker build -f frontend/Dockerfile -t threadkart-web .

ARG NODE_VERSION=24
ARG CADDY_VERSION=2

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY e2e/package.json e2e/
RUN npm ci -w @threadkart/shared -w @threadkart/frontend --include-workspace-root=false
COPY shared/ shared/
COPY frontend/ frontend/
RUN npm run build -w @threadkart/shared && npm run build -w @threadkart/frontend

FROM caddy:${CADDY_VERSION}-alpine AS runtime
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/frontend/dist /srv
# Fail the image build (and CI) on a broken Caddyfile, not at deploy time.
RUN SITE_ADDRESS=:80 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
EXPOSE 80 443
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:2019/config/ || exit 1
