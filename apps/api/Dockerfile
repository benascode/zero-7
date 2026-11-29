# syntax=docker/dockerfile:1.7
# Build aus dem Repo-Root: docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable

FROM base AS build
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/api...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
# Der Dashboard-Build lädt die Vendure-Konfiguration und damit die Validierung in env.ts.
# Die Platzhalter gelten nur für diesen Befehl und landen weder im Image noch im Bundle.
RUN pnpm --filter @zero7/shared build \
 && pnpm --filter @zero7/api build \
 && NODE_ENV=production \
    DB_PASSWORD=build-only \
    COOKIE_SECRET=build-only-build-only-build-only-0000 \
    SUPERADMIN_USERNAME=build-only \
    SUPERADMIN_PASSWORD=build-only-build-only \
    pnpm --filter @zero7/api build:dashboard
RUN pnpm deploy --filter @zero7/api --prod --legacy /out \
 && cp -r apps/api/dist /out/dist \
 && cp -r apps/api/static /out/static
# esbuild-Binaries sind reine Build-Werkzeuge (über @vendure/dashboard); zur Laufzeit unbenutzt.
# Das Postinstall-Skript von esbuild legt eine Kopie des Binaries nach bin/esbuild.
RUN rm -rf /out/node_modules/.pnpm/@esbuild+* \
      /out/node_modules/.pnpm/esbuild@*/node_modules/esbuild/bin/esbuild

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production VENDURE_DISABLE_TELEMETRY=true
# npm, Yarn und Corepack braucht es zur Laufzeit nicht; sie bringen nur eigene Schwachstellen mit.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=build --chown=node:node /out ./
# Läuft nie als root
USER node
EXPOSE 3000
# Server: (Standard) · Worker: node --require ./dist/instrumentation.js dist/index-worker.js · Migration: node dist/migrate.js
CMD ["node", "--require", "./dist/instrumentation.js", "dist/index.js"]
