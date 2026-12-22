# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Build from the repository root: docker build -f dockerfiles/api.Dockerfile .
FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# pnpm from npm (Node 26 no longer ships corepack); version = packageManager in package.json
RUN npm install --global --no-audit --no-fund pnpm@12.30.1

FROM base AS build
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/contracts/package.json packages/contracts/
COPY packages/messaging/package.json packages/messaging/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/api...
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/api apps/api
# The dashboard build loads the Vendure configuration and with it the validation in env.ts.
# The placeholders apply to this command only and end up neither in the image nor in the bundle.
# Workspace packages first (topological order), then the API itself.
RUN pnpm --filter "@zero7/api^..." run build \
 && pnpm --filter @zero7/api build \
 && NODE_ENV=production \
    DB_PASSWORD=build-only \
    COOKIE_SECRET=build-only-build-only-build-only-0000 \
    SUPERADMIN_USERNAME=build-only \
    SUPERADMIN_PASSWORD=build-only-build-only \
    pnpm --filter @zero7/api build:dashboard
RUN pnpm deploy --filter @zero7/api --prod --legacy /out \
 && cp -r apps/api/dist /out/dist \
 && mkdir -p /out/static/assets
# esbuild binaries are build tools only (via @vendure/dashboard), unused at runtime.
# The esbuild postinstall script places a copy of the binary in bin/esbuild.
# Keep only the files the runtime really loads: @vercel/nft (the tracer behind the
# Next.js standalone output) follows every require/import from the entry points (server,
# worker, migrations, instrumentation and the base-data script populate.js).
# This drops build-only dependencies such as the dashboard's React/Vite toolchain
# (~770 MB -> ~100 MB). dist/ (migrations loaded by glob, dashboard build) is copied whole,
# static/ holds the empty upload folder; tar keeps pnpm's symlinks.
WORKDIR /out
RUN nft=$(echo /repo/node_modules/.pnpm/@vercel+nft@*/node_modules/@vercel/nft/out/cli.js) \
 && for entry in dist/index.js dist/index-worker.js dist/migrate.js dist/instrumentation.js dist/scripts/populate.js; do \
      node "$nft" print "$entry" | awk '/^FILELIST:/ {f = 1; next} /^$/ {f = 0} f'; \
    done | grep '^node_modules/' | sort -u > /tmp/runtime-files \
 && mkdir /slim \
 && tar -cf - package.json dist static -T /tmp/runtime-files | tar -xf - -C /slim

# Distroless: Node.js and its libraries only; no shell, no package manager, runs as
# the unprivileged user "nonroot" (65532). The entrypoint is node.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:98f3e55809fbef854a14bbcfc7a83e70906ff818643b60ff1c997a1c9ff49ac9 AS runtime
ENV NODE_ENV=production VENDURE_DISABLE_TELEMETRY=true
WORKDIR /app
COPY --from=build /slim ./
EXPOSE 3000
# The worker (same image, no HTTP server) turns this off in Compose and Kubernetes uses its own probes.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Server: (default) · Worker: --require ./dist/instrumentation.js dist/index-worker.js · Migration: dist/migrate.js
# The distroless nonroot image already runs as uid 65532; stated explicitly for scanners and reviews.
USER 65532:65532
CMD ["--require", "./dist/instrumentation.js", "dist/index.js"]
