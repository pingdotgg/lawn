# Setup

## Development

Install dependencies:

```bash
bun install
```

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
grouped by section (convex, clerk, stripe, mux, storage).

For a cloud deployment, set the Stripe, Mux and storage values in the Convex
dashboard or via `npx convex env set`, plus `CLERK_JWT_ISSUER_DOMAIN`, which is
only derived automatically for local dev.

Stripe webhook endpoint (for the Convex Stripe component):

- `https://<your-deployment>.convex.site/stripe/webhook`
