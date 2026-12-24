# Agents: the lawn CLI and hosted MCP server

lawn can be driven headlessly, by the `lawn` CLI or by any MCP client pointed at `/mcp`. Both run the same commands, and both act as the person who approved them: a connection can never do more than that person can do in the web app.

```
lawn CLI    →  POST /api/agents/v1/<command>  ┐
MCP client  →  POST /mcp (OAuth)              ┴→  convex/agentCommands.ts  →  convex/agentApi.ts
```

## How a request is authorized

1. **Authenticate once, at the entry point.** The HTTP action hashes the bearer token and looks up its connection (`agentAuth.authenticate`). From there only the connection id travels.
2. **Resolve the actor from the database.** The `agent*` builders in [`convex/functions.ts`](../convex/functions.ts) re-read the connection and build an `Actor` from it. Nothing downstream reads `ctx.auth`, and an identity is never accepted as an argument. Revoking a connection takes effect on the next call.
3. **Run the same handler as the web app.** Every function an agent can reach is an internal twin of a public function, registered in [`convex/agentApi.ts`](../convex/agentApi.ts) and [`convex/agentActions.ts`](../convex/agentActions.ts). Same validators, same handler, same role, membership and billing checks. Those two files are the allowlist: anything not in them is unreachable. Billing and team membership are deliberately absent.
4. **Mutations use the trigger wrapper**, so search indexing behaves exactly as it does for browser writes.

Browser sessions take the same path: the `query`, `mutation` and `action` builders authenticate the Clerk session into `ctx.actor`, and handlers pass it to the checks in [`convex/auth.ts`](../convex/auth.ts) explicitly.

## Connections

A connection belongs to a person, not a team, and lasts 90 days. The person chooses **Full access** or **Read-only** on the approval page.

- Read-only is enforced twice: the command layer refuses write commands, and the agent mutation wrapper refuses every write regardless of how it was reached.
- Only hashes of tokens, polling secrets and authorization codes are stored.
- CLI tokens only work on the CLI API and MCP tokens only work on `/mcp`.
- People manage their connections on the Account page (`/account`), reached from the user menu.

**CLI.** `lawn login` starts a ten-minute request and prints an approval URL. The CLI keeps a separate polling secret to itself. The first poll after approval consumes the request and returns the token, once.

**MCP.** OAuth 2.1 with dynamic client registration, the authorization code flow with S256 PKCE, one-hour access tokens and rotating refresh tokens. Reusing a spent refresh token retires the whole connection. Client names are unverified, so the approval page shows where the browser will be sent back to.

**Disabling an account.** Connections do not follow account suspension or deletion in Clerk. A connection keeps working for as long as its person is still a member of a team. Removing them from the team cuts the agent off from that team at once. To cut off everything a person connected, run:

```sh
bunx convex run agentAuth:revokeUser '{"userId":"user_..."}'
```

## Destructive commands

`delete`, `rmdir`, `delete-comment` and `unshare` are permanent. They need `confirm: true` (`--yes` in the CLI), checked on the server. Tool annotations alone are advisory. The skill and the MCP instructions tell agents to get an explicit yes from the person first.

Preview deployments refuse destructive commands entirely.

Upload commands only touch a video that is still waiting for its file. Restarting or aborting an upload on a finished video is refused. Completing one again is safe: it returns the video and starts nothing twice.

## Audit trail

Every change an agent makes writes a row to `agentAuditLog` with the connection, the person, the function that ran and its arguments (secrets removed). Mutations write it in their own transaction, so a change and its audit row commit together. Storage actions are not one transaction, so theirs is written before the action runs and records that the agent started it. Rows outlive the connection and are not pruned.

## Deployments

`scripts/vercel-build.sh` stamps the functions with the Vercel environment and site URL before they are bundled ([`convex/deploymentStamp.ts`](../convex/deploymentStamp.ts), read through [`convex/deployment.ts`](../convex/deployment.ts)). That stamp is the only signal used to tell production from a preview. It is part of the build, so no request can change it.

|             | Web app (approval pages, links) | Agent endpoints                            | Destructive commands |
| ----------- | ------------------------------- | ------------------------------------------ | -------------------- |
| Production  | `https://lawn.video`            | `https://lawn.video` (rewritten to Convex) | Allowed              |
| Preview     | The branch's Vercel URL         | That preview's own `*.convex.site` URL     | Refused              |
| Local `dev` | `SITE_URL`, set by `dev.sh`     | The local Convex site URL                  | Allowed              |

- The rewrite in [`vercel.json`](../vercel.json) is pinned to the `lawn.video` host. A preview build never proxies into production Convex.
- The production API is public by design. What protects it is the token, the access level and the person's team role, not where a request comes from.
- A deployment built outside Vercel needs `SITE_URL` set on the Convex deployment to the web app's origin. Without it, logins are unavailable.
- To host under another domain, change the host and destination in `vercel.json` and `PRODUCTION_SITE_URL` in `scripts/vercel-build.sh` together.

## Working on it locally

```sh
bun run dev                       # sets SITE_URL for the local deployment
export LAWN_URL=http://127.0.0.1:3211   # your local Convex site URL (VITE_CONVEX_SITE_URL)
bun run cli login
bun run cli whoami
```

Uploads and downloads need the `RAILWAY_*` storage variables, and processing needs `MUX_*` (see `AGENTS.md`).

## Releasing the CLI

The CLI lives in [`cli/`](../cli) and compiles to a standalone binary with Bun. `bun run cli:build local` builds for this machine into `dist/cli`.

1. Bump `version` in `cli/package.json`.
2. Push a tag named `cli-v<version>`.
3. [`.github/workflows/cli-release.yml`](../.github/workflows/cli-release.yml) builds macOS and Linux for x64 and arm64 and attaches them, with `SHA256SUMS`, to a GitHub release.

[`public/install.sh`](../public/install.sh) installs from the repository's latest release and verifies the checksum. `lawn self-update` runs that same installer from production.
