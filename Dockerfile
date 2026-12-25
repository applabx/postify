# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS base
# Refresh the OS packages in the layer itself (not just the mutable base tag):
# this picks up Debian security updates such as util-linux +deb12u4 and
# libc6 +deb12u15 that the Trivy HIGH/CRITICAL gate correctly blocks on.
RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates util-linux libc6 libc-bin \
  && rm -rf /var/lib/apt/lists/*

# ─── Dependencies ─────────────────────────────────────────────────────────────
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

# ─── Builder ──────────────────────────────────────────────────────────────────
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Source fingerprint baked into the image: the release smoke gate recomputes it
# from the checkout it expects to be live, so a stale build cannot masquerade as
# the labelled commit.
RUN node scripts/source-fingerprint.mjs --json > .build-fingerprint && cat .build-fingerprint

# Generate Prisma client for the container's OS
RUN npx prisma generate

# Build Next.js (use --webpack to avoid Turbopack/native binding issues on some platforms)
ENV NEXT_TELEMETRY_DISABLED=1
RUN npx next build --webpack

# Build the dedicated publish worker bundle (dist/worker/worker.js)
RUN node scripts/build-worker.mjs

# ─── Runner ───────────────────────────────────────────────────────────────────
FROM base AS runner
WORKDIR /app

# One-shot operational media self-test. Defaults to off; the release workflow
# enables it for a single verification build.
ARG MEDIA_SELF_TEST="false"
ENV MEDIA_SELF_TEST=$MEDIA_SELF_TEST

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PRISMA_HIDE_UPDATE_MESSAGE=1

# Remove the base image's bundled global npm. Runtime never invokes npm/npx
# (docker-entrypoint.sh uses node directly), and the bundled npm ships
# vulnerable packages (tar, sigstore) flagged by the Trivy gate.
RUN rm -rf /usr/local/lib/node_modules/npm

# Create runtime user WITH home directory. npm/npx write their cache to
# $HOME/.npm; without /home/nextjs the first npx invocation fails with
# EACCES and the container enters a restart loop.
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid 1001 -m -d /home/nextjs nextjs

# Copy built app
COPY --from=builder /app/.build-fingerprint ./.build-fingerprint
COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
# Prisma CLI (build/index.js) — required by docker-entrypoint.sh to run
# `prisma migrate deploy` offline. Without it, npx/npm try to download the
# CLI from the registry at container startup (slow, network-dependent, and
# the source of the EACCES crash since npm needs a writable HOME first).
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma

# Copy startup script
COPY --from=builder /app/docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh

# Dedicated publish worker bundle (run with `PUBLISH_WORKER=true node worker.js`)
COPY --from=builder /app/dist/worker/worker.js ./worker.js

# POSTIFY-BRAND-UX-01 one-off idempotent brand portfolio backfill (run inside container).
COPY --from=builder /app/scripts/backfill-brand-ux-01.mjs ./backfill-brand-ux-01.mjs

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Liveness/readiness probe for the container orchestrator. The image ships
# Node, so probe the public health endpoint with node's fetch instead of
# adding curl to the runtime image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["./docker-entrypoint.sh"]
