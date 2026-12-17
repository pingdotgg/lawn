# Setup

## Development

Install dependencies:

```bash
bun install
```

### Try the local demo

Run `bun run dev:mock` without service credentials or a `.env.local` file.
Open the URL Vite prints and select **Log in** to join Demo Studio as a viewer.
Open **Sample project**, then **Color test**, or use these links on the default port.

- [Dashboard video](http://localhost:5296/dashboard/studio/samples/test-pattern)
- [Public watch page](http://localhost:5296/watch/test-pattern)
- [Shared review](http://localhost:5296/share/review)

All three pages play and download the same silent 20-second test pattern.
Post a comment, then open another link in the same tab to see it there.
In the dashboard, use a comment's menu to reply. You can delete only your
own comments and replies. Use the video's **Share** dialog to copy the two
demo links. Change the last part of either link to see the unavailable
video or invalid link page.

Comments survive a refresh in the same tab. Select **Reset demo** in the
dashboard header (the circular arrow on phones) to restore the sample
discussion. Tabs don't sync. If the browser blocks session storage,
refreshing resets the discussion.

Only the Vite dev server in `mock` mode uses demo data. Uploads, live presence,
account changes and changes to sharing settings require live services.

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
