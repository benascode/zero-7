# syntax=docker/dockerfile:1.7
# Build aus dem Repo-Root: docker build -f apps/shop/Dockerfile .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/shop/package.json apps/shop/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/shop...
COPY packages/shared packages/shared
COPY apps/shop apps/shop
RUN pnpm --filter @zero7/shared build && pnpm --filter @zero7/shop build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
# npm, Yarn und Corepack braucht es zur Laufzeit nicht; sie bringen nur eigene Schwachstellen mit.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/shop/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/shop/.next/static ./apps/shop/.next/static
USER node
EXPOSE 3001
CMD ["node", "apps/shop/server.js"]
