# syntax=docker/dockerfile:1.7
# ThreadKart API (Node/Express). Build from the repository root:
#   docker build -f backend/Dockerfile -t threadkart-backend .
# The same image runs the API (default), migrations, seeding and admin creation:
#   docker run --rm --env-file .env.production threadkart-backend node dist/scripts/migrate.js up

ARG NODE_VERSION=24

# ---- build: compile shared + backend TypeScript ------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY e2e/package.json e2e/
RUN npm ci -w @threadkart/shared -w @threadkart/backend --include-workspace-root=false
COPY shared/ shared/
COPY backend/ backend/
RUN npm run build -w @threadkart/shared && npm run build -w @threadkart/backend

# ---- deps: production dependencies only ----------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY e2e/package.json e2e/
RUN npm ci --omit=dev -w @threadkart/shared -w @threadkart/backend --include-workspace-root=false \
 && npm cache clean --force

# ---- runtime -----------------------------------------------------------------------------
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    BACKEND_PORT=4000
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=deps --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/shared/package.json ./shared/
COPY --from=build --chown=node:node /app/shared/dist ./shared/dist
COPY --from=build --chown=node:node /app/backend/package.json ./backend/
COPY --from=build --chown=node:node /app/backend/dist ./backend/dist
# Migrations (applied by the one-off `migrate` service) and the sample catalogue (optional demo seed).
COPY --chown=node:node database/migrations ./database/migrations
COPY --chown=node:node database/seeds ./database/seeds
USER node
WORKDIR /app/backend
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.BACKEND_PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# SIGTERM from `docker stop` triggers the graceful shutdown in src/server.ts.
CMD ["node", "dist/src/server.js"]
