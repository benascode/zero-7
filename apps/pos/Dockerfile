# syntax=docker/dockerfile:1.7
# Build aus dem Repo-Root: docker build -f apps/pos/Dockerfile .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/pos/package.json apps/pos/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/pos...
COPY packages/shared packages/shared
COPY apps/pos apps/pos
RUN pnpm --filter @zero7/shared build && pnpm --filter @zero7/pos build

FROM nginxinc/nginx-unprivileged:1.29-alpine AS runtime
# Sicherheitsupdates der Alpine-Pakete einspielen, die das Basis-Image noch nicht enthält
USER root
RUN apk upgrade --no-cache
COPY apps/pos/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/pos/dist /usr/share/nginx/html
# Läuft nie als root (UID 101 = nginx im Basis-Image)
USER 101
EXPOSE 8080
