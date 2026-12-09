# syntax=docker/dockerfile:1.7
# Images for the API, the worker, one-off tasks and the backup job. NOT BUILT on the
# development machine (no Docker there): CI builds every target (.github/workflows/ci.yml).
#
#   docker build --build-arg APP_VERSION=$(git rev-parse --short HEAD) -t school-backend .        # API (default target)
#   docker build --target worker -t school-backend-worker .                                       # worker
#   docker build --target backup -t school-backend-backup .                                       # backup job
#   docker run --env-file .env school-backend                                                     # API
#   docker run --env-file .env school-backend node scripts/migrate.js                             # migrations, school creation…
#
# Targets: api (default), worker (same files, its own health check), backup (no Chromium;
# pg_dump/pg_restore 18 and the MongoDB Database Tools). Not in any image: tests, docs,
# migration snapshots (only drizzle-kit reads them), the demo seeders and dev-only scripts
# (see .dockerignore). Base image pinned by version and digest; let Dependabot/Renovate
# bump both, and rebuild at least weekly so Chromium and Debian patches are picked up.

ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

FROM ${NODE_IMAGE} AS deps
# Optional packages the code loads only when configured, not in package.json, e.g.
# --build-arg EXTRA_NPM_PACKAGES=@sentry/node@11 for error reporting with SENTRY_DSN (AUD-153)
ARG EXTRA_NPM_PACKAGES=""
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --ignore-scripts \
 && if [ -n "${EXTRA_NPM_PACKAGES}" ]; then npm install --no-save --omit=dev --ignore-scripts ${EXTRA_NPM_PACKAGES}; fi

# ---------------------------------------------------------------- shared runtime files
FROM ${NODE_IMAGE} AS base
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    PORT=3000 \
    STORAGE_LOCAL_DIR=/app/storage
LABEL org.opencontainers.image.title="school-backend" \
      org.opencontainers.image.source="https://github.com/Suman-00X/School-Backend" \
      org.opencontainers.image.revision="${APP_VERSION}" \
      org.opencontainers.image.version="${APP_VERSION}"
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
# Read at run time: migrations/ and migrations-platform/ (SQL + meta/_journal.json; every
# migration run and every new school migrates the platform registry first), assets/fonts
# (PDFs), scripts/ (one-off tasks). .dockerignore leaves out what is not needed.
COPY --chown=node:node migrations ./migrations
COPY --chown=node:node migrations-platform ./migrations-platform
COPY --chown=node:node assets ./assets
COPY --chown=node:node scripts ./scripts
# Uploaded files when STORAGE_DRIVER=local: mount a volume here (production uses S3)
RUN mkdir -p /app/storage && chown node:node /app/storage
ENTRYPOINT ["/usr/bin/tini", "--"]

# ---------------------------------------------------------------- backup job
# Node (backup.js reads the registry), pg_dump/pg_restore 18 from the PostgreSQL apt
# repository, the MongoDB Database Tools (pinned tarball, checksum verified; the MongoDB
# apt repository has no arm64 build for Debian) and rclone for BACKUP_UPLOAD_COMMAND
# (off-site copies, client-side encrypted with a crypt remote). No Chromium, no listener.
FROM base AS backup
ARG TARGETARCH
ARG MONGO_TOOLS_VERSION=100.20.1
# SHA-256 of the tarballs, recorded when this version was pinned (2026-11-30)
ARG MONGO_TOOLS_SHA256_AMD64=8f25dcd1d769560fae1b5e724dc0c5eba54f2410dd293a9bab62be055507e521
ARG MONGO_TOOLS_SHA256_ARM64=02e492384155af7d0623148668bc9eaf228529c32555e33d450b3ec18c8dcdd0
RUN set -eux \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 rclone \
 && case "${TARGETARCH:-amd64}" in \
      amd64) build=debian12-x86_64; sum=${MONGO_TOOLS_SHA256_AMD64} ;; \
      arm64) build=ubuntu2204-arm64; sum=${MONGO_TOOLS_SHA256_ARM64} ;; \
      *) echo "no MongoDB tools for ${TARGETARCH}"; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/tools.tgz "https://fastdl.mongodb.org/tools/db/mongodb-database-tools-${build}-${MONGO_TOOLS_VERSION}.tgz" \
 && echo "${sum}  /tmp/tools.tgz" | sha256sum -c - \
 && tar -xzf /tmp/tools.tgz -C /tmp \
 && install -m 0755 /tmp/mongodb-database-tools-*/bin/mongodump /tmp/mongodb-database-tools-*/bin/mongorestore /usr/local/bin/ \
 && rm -rf /tmp/tools.tgz /tmp/mongodb-database-tools-* \
 && apt-get purge -y gnupg curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* \
 && pg_dump --version && mongodump --version && rclone version
ENV BACKUP_DIR=/backups
RUN mkdir -p /backups && chown node:node /backups
USER node
HEALTHCHECK --interval=5m --timeout=10s --start-period=30s --retries=1 \
  CMD node scripts/backup-scheduler.js --check || exit 1
CMD ["node", "scripts/backup-scheduler.js"]

# ---------------------------------------------------------------- API and worker
# Chromium prints certificates and report cards to PDF; the Noto fonts cover Indian scripts.
# Chrome's own sandbox needs user namespaces, which Docker's default seccomp profile blocks:
# where that is the case set PDF_BROWSER_NO_SANDBOX=true on the container (the compose files
# do, with the reason). It is not baked into the image. The renderer runs with JavaScript
# off and every network request blocked (src/common/export/htmlPdf.js).
FROM base AS app
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium fonts-noto-core \
 && rm -rf /var/lib/apt/lists/*
ENV PDF_BROWSER_PATH=/usr/bin/chromium
USER node

FROM app AS worker
ENV WORKER_HEARTBEAT_FILE=/tmp/worker-heartbeat
# Healthy while the worker rewrites its heartbeat file (every 15 s)
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const s=require('fs').statSync(process.env.WORKER_HEARTBEAT_FILE);process.exit(Date.now()-s.mtimeMs<60000?0:1)" || exit 1
# The preload starts OpenTelemetry tracing when OTEL_ENABLED=true (no-op otherwise)
CMD ["node", "--import", "./src/common/observability/tracing.register.js", "src/worker.js"]

FROM app AS api
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tini forwards SIGTERM so the API drains connections on shutdown. The preload starts
# OpenTelemetry tracing when OTEL_ENABLED=true (no-op otherwise)
CMD ["node", "--import", "./src/common/observability/tracing.register.js", "src/server.js"]
