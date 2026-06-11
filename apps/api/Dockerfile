# syntax=docker/dockerfile:1
# Build context is the REPO ROOT (workspace lockfile lives there). Builds the API image;
# the same image runs either the API (default CMD) or the worker (override the command).

# ── build: install all deps, compile to dist/ ──────────────────────────────────
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json ./apps/api/
RUN npm ci
COPY apps/api ./apps/api
RUN npm run build --workspace @increment/api

# ── deps: production-only node_modules ─────────────────────────────────────────
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/
RUN npm ci --omit=dev

# ── runtime ────────────────────────────────────────────────────────────────────
FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app/apps/api
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/api/package.json ./package.json
# SQL migrations are assets (not compiled); place them where migrate.js expects them.
COPY apps/api/src/db/migrations ./dist/db/migrations
EXPOSE 3000
# API by default; worker overrides with: node dist/worker.js
CMD ["node", "dist/main.js"]
