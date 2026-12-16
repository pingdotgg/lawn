#!/usr/bin/env bash
# Deploy Convex, build the app, then start any pending data migrations.
# Previews run them via --preview-run; production runs them right after deploy.
# Migrations run in the background and finished ones are skipped, so this is cheap.
set -euo pipefail

# Stamp the functions with the kind of deployment they are part of, before they
# are bundled. convex/deployment.ts reads this to decide where agents connect
# and to keep destructive agent commands off previews. It is part of the build,
# so no request can change it. Anything that is not a production build counts
# as a preview.
#
# PRODUCTION_SITE_URL must match the host pinned in vercel.json, which is what
# routes lawn.video's agent endpoints to the production Convex deployment.
PRODUCTION_SITE_URL="https://lawn.video"
if [ "${VERCEL_ENV:-}" = "production" ]; then
  stamp_environment="production"
  stamp_site_url="$PRODUCTION_SITE_URL"
else
  stamp_environment="preview"
  preview_host="${VERCEL_BRANCH_URL:-${VERCEL_URL:-}}"
  stamp_site_url="${preview_host:+https://$preview_host}"
fi
# Only Vercel's own checkout is stamped. Running this script by hand must not
# leave a developer's working tree marked as a preview.
if [ -n "${VERCEL:-}" ] || [ -n "${VERCEL_ENV:-}" ]; then
  cat > convex/deploymentStamp.ts <<STAMP
// Written by scripts/vercel-build.sh for this build.
export const deploymentStamp: { environment: string; siteUrl: string } = {
  environment: "$stamp_environment",
  siteUrl: "$stamp_site_url",
};
STAMP
fi

bunx convex deploy \
  --cmd 'bun run build' \
  --cmd-url-env-var-name VITE_CONVEX_URL \
  --preview-run migrations:runAll

if [ "${VERCEL_ENV:-}" = "production" ]; then
  bunx convex run migrations:runAll
fi
