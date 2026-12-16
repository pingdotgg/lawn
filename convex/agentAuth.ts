import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./functions";
import { agentActor, requireActor, type Actor } from "./auth";
import { agentAccess, clientAuthMethod, oauthRequest } from "./agentAuthTables";
import {
  agentApiOrigin,
  configuredSiteOrigin,
  deploymentEnvironment,
  destructiveAgentCommandsAllowed,
} from "./deployment";
import { generateSecret, hashSecret, SECRET_PATTERN } from "./security";

// Storage for CLI logins and hosted MCP connections. Everything that touches a
// credential is internal: only the HTTP actions in agentHttp.ts call it, and
// they pass hashes, never raw tokens. See docs/agents.md.

const MINUTE = 60_000;
const GRANT_LIFETIME_MS = 10 * MINUTE;
const AUTHORIZATION_CODE_LIFETIME_MS = 2 * MINUTE;
export const CONNECTION_LIFETIME_MS = 90 * 24 * 60 * MINUTE;
const LAST_USED_RESOLUTION_MS = MINUTE;
const EXPIRE_BATCH = 100;
// The Account page lists this many, so a person never holds a connection they
// cannot see and revoke.
export const MAX_CONNECTIONS_PER_PERSON = 100;

export const registerClient = internalMutation({
  args: {
    name: v.string(),
    redirectUris: v.array(v.string()),
    method: clientAuthMethod,
    secretHash: v.optional(v.string()),
  },
  handler: async (ctx, args) => await ctx.db.insert("agentClients", args),
});

export const client = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const clientId = ctx.db.normalizeId("agentClients", args.id);
    return clientId ? await ctx.db.get(clientId) : null;
  },
});

export const begin = internalMutation({
  args: {
    approvalHash: v.string(),
    name: v.string(),
    requestedAccess: v.optional(agentAccess),
    // CLI: the private polling secret. OAuth: the pending authorization request.
    exchangeHash: v.optional(v.string()),
    oauth: v.optional(oauthRequest),
  },
  handler: async (ctx, args) => {
    await ctx.db.insert("agentGrants", {
      ...args,
      status: "pending",
      expiresAt: Date.now() + GRANT_LIFETIME_MS,
    });
    return null;
  },
});

// Runs in one transaction, so an approval mints exactly one connection even
// when two polls or two token requests race.
export const exchange = internalMutation({
  args: {
    exchangeHash: v.string(),
    accessHash: v.string(),
    oauth: v.optional(
      v.object({
        clientId: v.id("agentClients"),
        // OAuth 2.1 clients leave this out: PKCE already binds the code. When
        // it is sent it must match what the authorization request used.
        redirectUri: v.optional(v.string()),
        challenge: v.string(),
        refreshHash: v.string(),
        accessExpiresAt: v.number(),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const grant = await ctx.db
      .query("agentGrants")
      .withIndex("by_exchange_hash", (q) => q.eq("exchangeHash", args.exchangeHash))
      .unique();
    const { oauth } = args;
    if (!grant || grant.expiresAt <= Date.now() || Boolean(grant.oauth) !== Boolean(oauth)) {
      return { status: "expired" as const };
    }
    if (grant.status !== "approved") return { status: grant.status };
    const { user, access } = grant;
    if (!user || !access) return { status: "expired" as const };
    if (
      oauth &&
      (grant.oauth?.clientId !== oauth.clientId ||
        (oauth.redirectUri !== undefined && grant.oauth.redirectUri !== oauth.redirectUri) ||
        grant.oauth.challenge !== oauth.challenge)
    ) {
      return { status: "expired" as const };
    }

    // At the cap, the connection closest to expiring makes room for the new one.
    const existing = await ctx.db
      .query("agentConnections")
      .withIndex("by_user_id_and_expires_at", (q) => q.eq("userId", user.userId))
      .take(MAX_CONNECTIONS_PER_PERSON);
    if (existing.length === MAX_CONNECTIONS_PER_PERSON) await ctx.db.delete(existing[0]._id);

    const expiresAt = Date.now() + CONNECTION_LIFETIME_MS;
    await ctx.db.insert("agentConnections", {
      name: grant.name,
      ...user,
      access,
      accessHash: args.accessHash,
      accessExpiresAt: oauth?.accessExpiresAt ?? expiresAt,
      expiresAt,
      ...(oauth ? { clientId: oauth.clientId, refreshHash: oauth.refreshHash } : {}),
    });
    await ctx.db.delete(grant._id);
    return { status: "approved" as const, access };
  },
});

export const refresh = internalMutation({
  args: {
    clientId: v.id("agentClients"),
    previous: v.string(),
    accessHash: v.string(),
    refreshHash: v.string(),
    accessExpiresAt: v.number(),
    // True when the client asked this refresh for write scope.
    wantsWrite: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const { clientId, previous, wantsWrite, ...tokens } = args;
    const connection = await ctx.db
      .query("agentConnections")
      .withIndex("by_refresh_hash", (q) => q.eq("refreshHash", previous))
      .unique();

    if (!connection) {
      // A refresh token that was already rotated came back, so it leaked.
      // Retire the whole connection, not just the stale token.
      const spent = await ctx.db
        .query("agentSpentRefresh")
        .withIndex("by_hash", (q) => q.eq("hash", previous))
        .unique();
      const current = spent ? await ctx.db.get(spent.connectionId) : null;
      if (current?.clientId === clientId) await ctx.db.delete(current._id);
      return { status: "invalid_grant" as const };
    }

    if (connection.clientId !== clientId || connection.expiresAt <= Date.now()) {
      return { status: "invalid_grant" as const };
    }
    // A refresh can never widen what the person approved. Refused before the
    // old token is spent, so the client can retry without the extra scope.
    if (wantsWrite && connection.access !== "full") {
      return { status: "invalid_scope" as const };
    }

    await ctx.db.insert("agentSpentRefresh", {
      hash: previous,
      connectionId: connection._id,
      expiresAt: connection.expiresAt,
    });
    // An access token never outlives its connection.
    const accessExpiresAt = Math.min(tokens.accessExpiresAt, connection.expiresAt);
    await ctx.db.patch(connection._id, { ...tokens, accessExpiresAt });
    return { status: "rotated" as const, access: connection.access, accessExpiresAt };
  },
});

export const revokeToken = internalMutation({
  args: { clientId: v.id("agentClients"), hash: v.string() },
  handler: async (ctx, args) => {
    const connection =
      (await ctx.db
        .query("agentConnections")
        .withIndex("by_access_hash", (q) => q.eq("accessHash", args.hash))
        .unique()) ??
      (await ctx.db
        .query("agentConnections")
        .withIndex("by_refresh_hash", (q) => q.eq("refreshHash", args.hash))
        .unique());
    if (connection?.clientId === args.clientId) await ctx.db.delete(connection._id);
    return null;
  },
});

function connectionSource(connection: Doc<"agentConnections">) {
  return connection.clientId ? ("mcp" as const) : ("cli" as const);
}

/**
 * The entry-point check for every agent request: resolves a bearer token's
 * hash to its live connection. Everything after this passes the connection id.
 */
export const authenticate = internalMutation({
  args: { accessHash: v.string() },
  handler: async (ctx, args) => {
    const connection = await ctx.db
      .query("agentConnections")
      .withIndex("by_access_hash", (q) => q.eq("accessHash", args.accessHash))
      .unique();
    const now = Date.now();
    if (!connection || connection.accessExpiresAt <= now || connection.expiresAt <= now) {
      return null;
    }
    if ((connection.lastUsedAt ?? 0) < now - LAST_USED_RESOLUTION_MS) {
      await ctx.db.patch(connection._id, { lastUsedAt: now });
    }
    return {
      connectionId: connection._id,
      source: connectionSource(connection),
      access: connection.access,
    };
  },
});

/** The actor behind a live connection. Null once it is revoked or expired. */
export const connectionActor = internalQuery({
  args: { connectionId: v.id("agentConnections") },
  handler: async (ctx, args): Promise<Actor | null> => {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection || connection.expiresAt <= Date.now()) return null;
    return agentActor(connection);
  },
});

/** Audit row for a change made by an action. Mutations log in their own transaction. */
export const recordAudit = internalMutation({
  args: { connectionId: v.id("agentConnections"), action: v.string(), args: v.string() },
  handler: async (ctx, args) => {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection) return null;
    await ctx.db.insert("agentAuditLog", {
      connectionId: connection._id,
      connectionName: connection.name,
      userId: connection.userId,
      action: args.action,
      args: args.args,
    });
    return null;
  },
});

export const revokeConnection = internalMutation({
  args: { connectionId: v.id("agentConnections") },
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.connectionId)) await ctx.db.delete(args.connectionId);
    return null;
  },
});

/**
 * Cuts off every agent a person has connected, and any approval still waiting
 * to be redeemed. Connections do not follow account suspension in Clerk, so
 * this is the switch to use when an account is disabled or compromised:
 *   bunx convex run agentAuth:revokeUser '{"userId":"user_..."}'
 */
export const revokeUser = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const connections = await ctx.db
      .query("agentConnections")
      .withIndex("by_user_id_and_expires_at", (q) => q.eq("userId", args.userId))
      .take(MAX_CONNECTIONS_PER_PERSON);
    for (const connection of connections) await ctx.db.delete(connection._id);

    // Approvals that were granted but not redeemed yet. Looked up by person,
    // so none is missed however many other requests are pending.
    const approved = await ctx.db
      .query("agentGrants")
      .withIndex("by_user_id", (q) => q.eq("user.userId", args.userId))
      .take(1000);
    for (const grant of approved) await ctx.db.delete(grant._id);

    return { connections: connections.length, grants: approved.length };
  },
});

export const expire = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let more = false;
    for (const table of ["agentGrants", "agentSpentRefresh", "agentConnections"] as const) {
      const rows = await ctx.db
        .query(table)
        .withIndex("by_expires_at", (q) => q.lte("expiresAt", now))
        .take(EXPIRE_BATCH);
      for (const row of rows) await ctx.db.delete(row._id);
      more ||= rows.length === EXPIRE_BATCH;
    }
    if (more) await ctx.scheduler.runAfter(0, internal.agentAuth.expire, {});
    return null;
  },
});

// --- Signed-in browser: approval page and account settings ------------------

async function pendingGrant(ctx: QueryCtx, code: string) {
  if (!SECRET_PATTERN.test(code)) return null;
  const approvalHash = await hashSecret(code);
  const grant = await ctx.db
    .query("agentGrants")
    .withIndex("by_approval_hash", (q) => q.eq("approvalHash", approvalHash))
    .unique();
  if (!grant || grant.status !== "pending" || grant.expiresAt <= Date.now()) return null;
  return grant;
}

/** What the approval page shows. Null when the request is gone or answered. */
export const approvalRequest = query({
  args: { code: v.string() },
  handler: async (ctx, args) => {
    requireActor(ctx.actor);
    const grant = await pendingGrant(ctx, args.code);
    if (!grant) return null;
    return {
      name: grant.name,
      source: grant.oauth ? ("mcp" as const) : ("cli" as const),
      // Where an MCP client sends the person after approval. Shown so they can
      // spot a connection that returns somewhere unexpected.
      redirectOrigin: grant.oauth ? new URL(grant.oauth.redirectUri).origin : null,
      requestedAccess: grant.requestedAccess ?? null,
    };
  },
});

function oauthCallbackUrl(
  request: { redirectUri: string; state: string },
  result: { code: string } | { error: string },
) {
  const destination = new URL(request.redirectUri);
  if (request.state) destination.searchParams.set("state", request.state);
  destination.searchParams.set("iss", agentApiOrigin());
  if ("code" in result) destination.searchParams.set("code", result.code);
  else destination.searchParams.set("error", result.error);
  return destination.href;
}

/**
 * Allow or deny a pending request as the signed-in person. `redirect` is where
 * an MCP client expects the browser next; CLI logins have none and just poll.
 */
export const answerApproval = mutation({
  args: {
    code: v.string(),
    decision: v.union(
      v.object({ allow: v.literal(true), access: agentAccess }),
      v.object({ allow: v.literal(false) }),
    ),
  },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);
    const grant = await pendingGrant(ctx, args.code);
    if (!grant) return null;

    if (!args.decision.allow) {
      await ctx.db.patch(grant._id, { status: "denied" });
      return {
        redirect: grant.oauth ? oauthCallbackUrl(grant.oauth, { error: "access_denied" }) : null,
      };
    }

    // A client that only asked to read never ends up with more.
    const access = grant.requestedAccess === "read" ? "read" : args.decision.access;
    const user = {
      userId: actor.userId,
      userName: actor.name,
      userEmail: actor.email,
      userAvatarUrl: actor.avatarUrl,
    };

    if (!grant.oauth) {
      await ctx.db.patch(grant._id, { status: "approved", user, access });
      return { redirect: null };
    }

    // OAuth swaps the approval for a short-lived, single-use authorization
    // code that only the client holding the PKCE verifier can redeem.
    const authorizationCode = generateSecret();
    await ctx.db.patch(grant._id, {
      status: "approved",
      user,
      access,
      exchangeHash: await hashSecret(authorizationCode),
      expiresAt: Date.now() + AUTHORIZATION_CODE_LIFETIME_MS,
    });
    return { redirect: oauthCallbackUrl(grant.oauth, { code: authorizationCode }) };
  },
});

/** The signed-in person's connections, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const actor = requireActor(ctx.actor);
    const connections = await ctx.db
      .query("agentConnections")
      .withIndex("by_user_id_and_expires_at", (q) => q.eq("userId", actor.userId))
      .order("desc")
      .take(MAX_CONNECTIONS_PER_PERSON);
    return connections.map((connection) => ({
      _id: connection._id,
      name: connection.name,
      source: connectionSource(connection),
      access: connection.access,
      createdAt: connection._creationTime,
      lastUsedAt: connection.lastUsedAt ?? null,
      expiresAt: connection.expiresAt,
    }));
  },
});

export const revoke = mutation({
  args: { connectionId: v.id("agentConnections") },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);
    const connection = await ctx.db.get(args.connectionId);
    if (connection?.userId === actor.userId) await ctx.db.delete(connection._id);
    return null;
  },
});

/** Where agents connect to this deployment. Feeds the setup instructions. */
export const endpoints = query({
  args: {},
  handler: async (ctx) => {
    requireActor(ctx.actor);
    // Without a site URL the deployment cannot build approval links yet.
    const siteOrigin = configuredSiteOrigin();
    if (!siteOrigin) return null;
    const apiOrigin = agentApiOrigin();
    return {
      siteOrigin,
      apiOrigin,
      mcpUrl: `${apiOrigin}/mcp`,
      // The CLI talks to production unless told otherwise.
      isProduction: deploymentEnvironment() === "production",
      destructiveCommandsAllowed: destructiveAgentCommandsAllowed(),
    };
  },
});
