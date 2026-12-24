# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Build from the repository root: docker build -f dockerfiles/shop.Dockerfile .
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
# pnpm from npm (Node 26 no longer ships corepack); version = packageManager in package.json
RUN npm install --global --no-audit --no-fund pnpm@12.30.1
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/shop/package.json apps/shop/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/shop...
COPY packages/shared packages/shared
COPY apps/shop apps/shop
RUN pnpm --filter @zero7/shared build && pnpm --filter @zero7/shop build

# Distroless: Node.js only; no shell, no package manager, user "nonroot" (65532).
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661 AS runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build /repo/apps/shop/.next/standalone ./
COPY --from=build /repo/apps/shop/.next/static ./apps/shop/.next/static
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:3001/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The distroless nonroot image already runs as uid 65532; stated explicitly for scanners and reviews.
USER 65532:65532
CMD ["apps/shop/server.js"]
