# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# One image per service: docker build -f dockerfiles/service.Dockerfile --build-arg SERVICE=inventory .
ARG SERVICE
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# pnpm from npm (Node 26 no longer ships corepack); version = packageManager in package.json
RUN npm install --global --no-audit --no-fund pnpm@12.30.1

FROM base AS build
ARG SERVICE
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages packages
COPY apps/${SERVICE} apps/${SERVICE}
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter "@zero7/${SERVICE}..."
RUN pnpm --filter "@zero7/${SERVICE}..." run build \
 && pnpm deploy --filter "@zero7/${SERVICE}" --prod --legacy /out \
 && cp -r apps/${SERVICE}/dist /out/dist

# Distroless: Node.js only; no shell, no package manager, user "nonroot" (65532).
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=4 \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Service: (default) · Migration: dist/migrate.js
# The distroless nonroot image already runs as uid 65532; stated explicitly for scanners and reviews.
USER 65532:65532
CMD ["dist/main.js"]
