# Setup

## Development

Install dependencies:

```bash
bun install
```

### Try the local demo

Run `bun run dev:mock` without a `.env.local` file or service credentials.
Open the local URL printed by Vite, select **Log in**, then open **Sample project**
and **Color test**. You can also open
[`/dashboard/studio/samples/test-pattern`](http://localhost:5296/dashboard/studio/samples/test-pattern)
on the default port.

The demo signs you in as a viewer and plays the 20-second silent test pattern
from the player tests. Click a timestamp to seek, add a comment, or reply.
Comments stay in the current tab until you reload. Uploads, public sharing,
live presence, and account changes are unavailable.

Only the Vite dev server in `mock` mode uses the demo data. Normal development
and production builds use the real integrations.

### Develop with live services

Run app + Convex locally:

```bash
bun run dev
```

Run only the web app:

```bash
bun run dev:web
```

## Build / Run

```bash
bun run build
bun run start
```

## Quality checks

```bash
bun run typecheck
bun run lint
```

## Environment variables

Copy `.env.example` to `.env.local` and fill it in — it lists every variable,
grouped by section (convex, clerk, stripe, mux, storage, autumn, chunkify).

- Root `.env.example` — local dev env (client `VITE_*` vars + secrets that
  `bun run dev` seeds into the local Convex deployment).
- `convex/.env.example` — the Convex **deployment** env vars to set in the
  dashboard or via `npx convex env set` for cloud/prod.

Stripe webhook endpoint (for the Convex Stripe component):

- `https://<your-deployment>.convex.site/stripe/webhook`
