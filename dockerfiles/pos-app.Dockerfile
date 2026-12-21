# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Build from the repository root: docker build -f dockerfiles/pos-app.Dockerfile .
FROM node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818 AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# pnpm from npm (Node 26 no longer ships corepack); version = packageManager in package.json
RUN npm install --global --no-audit --no-fund pnpm@12.30.1
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/pos-app/package.json apps/pos-app/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter @zero7/pos-app...
COPY packages/shared packages/shared
COPY apps/pos-app apps/pos-app
RUN pnpm --filter @zero7/shared build && pnpm --filter @zero7/pos-app build

FROM nginxinc/nginx-unprivileged:1.31.7-alpine-slim@sha256:a8cb0f33d51fa107c96fd2bd3a71aaf564ec131e9d2bdf8700944f0ed8b170d7 AS runtime
# alpine-slim: nginx without njs and dynamic modules (the POS config uses none).
# Apply Alpine security updates the base image does not contain yet. UPDATES changes on
# every CI run, so a cached layer never keeps outdated packages.
ARG UPDATES=local
USER root
RUN echo "security updates: ${UPDATES}" && apk upgrade --no-cache
COPY apps/pos-app/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/pos-app/dist /usr/share/nginx/html
# Never runs as root; an unprivileged UID above 10000 like the Node.js images (nginx needs
# only /tmp writable, the files are world-readable).
USER 65532:65532
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=4 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/health"]
