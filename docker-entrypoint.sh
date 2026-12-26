#!/bin/sh
set -e

export POSTIFY_STARTED_AT=$(date +%s%3N)

echo "[Postify] Running database migrations..."
# Direct invocation of the Prisma CLI shipped in the image. Avoids npx/npm
# entirely: no registry download, no $HOME/.npm cache requirement, no
# network dependency at container startup.
node ./node_modules/prisma/build/index.js migrate deploy

# POSTIFY-BRAND-UX-01: idempotent brand portfolio backfill. Runs before the
# server accepts traffic so persisted Brand rows exist for every OpenClaw
# allowlist key before the Brands module is used. Safe across restarts and
# concurrent replicas (idempotent, unique-race tolerant); skips when no
# OpenClaw allowlist is configured (non-OpenClaw environments).
if [ -n "$POSTIFY_INTERNAL_BRANDS" ]; then
  if [ ! -f ./backfill-brand-ux-01.mjs ]; then
    echo "[Postify] POSTIFY_INTERNAL_BRANDS is set but ./backfill-brand-ux-01.mjs is missing from the image; refusing to start with an incomplete brand portfolio." >&2
    exit 1
  fi
  echo "[Postify] Running idempotent brand portfolio backfill..."
  backfill_out="$(mktemp)"
  if node ./backfill-brand-ux-01.mjs > "$backfill_out" 2>&1; then
    node -e "const fs=require('fs');const r=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));const x=r.reconciliation||{};console.log('[Postify] Brand backfill ok:',JSON.stringify({created:r.brandsCreated.length,existing:r.brandsExisting.length,inventoryLinked:r.inventoryLinked,candidatesCreated:r.candidatesCreated.length,candidatesExisting:r.candidatesExisting.length,persistedBrands:x.persistedBrands,unclassifiedAccounts:x.unclassifiedAccounts}))" "$backfill_out" || cat "$backfill_out"
  else
    cat "$backfill_out" >&2
    rm -f "$backfill_out"
    echo "[Postify] Brand backfill failed; refusing to start with an incomplete brand portfolio." >&2
    exit 1
  fi
  rm -f "$backfill_out"
else
  echo "[Postify] POSTIFY_INTERNAL_BRANDS not set; skipping brand portfolio backfill."
fi

echo "[Postify] Starting application..."
exec node server.js
