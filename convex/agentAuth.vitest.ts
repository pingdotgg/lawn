/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { triggers } from "./functions";
import schema from "./schema";
import { MAX_CONNECTIONS_PER_PERSON } from "./agentAuth";
import { generateSecret, hashSecret } from "./security";

const modules = import.meta.glob("./**/*.ts");

const OWNER = { subject: "owner", name: "Owner", email: "owner@example.com" };
const VIEWER = { subject: "viewer", name: "Viewer", email: "viewer@example.com" };
const STRANGER = { subject: "stranger", name: "Stranger", email: "stranger@example.com" };

// A team with an owner and a viewer, one folder and one video.
async function seed() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (rawCtx) => {
    const ctx = triggers.wrapDB(rawCtx);
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: OWNER.subject,
      plan: "basic",
    });
    for (const [user, role] of [
      [OWNER, "owner"],
      [VIEWER, "viewer"],
    ] as const) {
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId: user.subject,
        userEmail: user.email,
        userName: user.name,
        role,
      });
    }
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: OWNER.subject,
      uploaderName: OWNER.name,
      title: "First cut",
      visibility: "public",
      publicId: "first-cut",
      status: "ready",
      workflowStatus: "review",
    });
    return { teamId, projectId, videoId };
  });
  return { t, ...ids };
}

type Seeded = Awaited<ReturnType<typeof seed>>;
type Identity = typeof OWNER;

// The CLI flow end to end: start a login, approve it in the browser, poll.
async function connect(
  t: Seeded["t"],
  identity: Identity,
  access: "full" | "read",
  requestedAccess?: "read",
) {
  const code = generateSecret();
  const deviceCode = generateSecret();
  const exchangeHash = await hashSecret(deviceCode);
  await t.mutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    exchangeHash,
    name: "lawn CLI · test",
    requestedAccess,
  });
  await t.withIdentity(identity).mutation(api.agentAuth.answerApproval, {
    code,
    decision: { allow: true, access },
  });

  const token = generateSecret();
  const accessHash = await hashSecret(token);
  const result = await t.mutation(internal.agentAuth.exchange, { exchangeHash, accessHash });
  const agent = await t.mutation(internal.agentAuth.authenticate, { accessHash });
  if (!agent) throw new Error("The connection did not authenticate.");
  return { exchangeHash, accessHash, result, agent };
}

test("a CLI login mints exactly one connection, storing only hashes", async () => {
  const { t } = await seed();
  const { exchangeHash, accessHash, result, agent } = await connect(t, OWNER, "full");

  expect(result).toEqual({ status: "approved", access: "full" });
  expect(agent).toMatchObject({ source: "cli", access: "full" });

  // The approval is spent: polling again can never mint a second token.
  const replay = await t.mutation(internal.agentAuth.exchange, {
    exchangeHash,
    accessHash: await hashSecret(generateSecret()),
  });
  expect(replay).toEqual({ status: "expired" });

  const connections = await t.run((ctx) => ctx.db.query("agentConnections").collect());
  expect(connections).toHaveLength(1);
  expect(connections[0]).toMatchObject({
    userId: OWNER.subject,
    userName: OWNER.name,
    access: "full",
    accessHash,
  });
});

test("approval needs a signed-in person, and a denial mints nothing", async () => {
  const { t } = await seed();
  const code = generateSecret();
  const exchangeHash = await hashSecret(generateSecret());
  await t.mutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    exchangeHash,
    name: "lawn CLI · test",
  });

  await expect(
    t.mutation(api.agentAuth.answerApproval, {
      code,
      decision: { allow: true, access: "full" },
    }),
  ).rejects.toThrow("Not authenticated");

  // Still pending, so the poll keeps waiting.
  const accessHash = await hashSecret(generateSecret());
  expect(await t.mutation(internal.agentAuth.exchange, { exchangeHash, accessHash })).toEqual({
    status: "pending",
  });

  await t.withIdentity(OWNER).mutation(api.agentAuth.answerApproval, {
    code,
    decision: { allow: false },
  });
  expect(await t.mutation(internal.agentAuth.exchange, { exchangeHash, accessHash })).toEqual({
    status: "denied",
  });
  expect(await t.run((ctx) => ctx.db.query("agentConnections").collect())).toHaveLength(0);
});

test("a client that asked for read-only never receives full access", async () => {
  const { t } = await seed();
  const { result, agent } = await connect(t, OWNER, "full", "read");
  expect(result).toEqual({ status: "approved", access: "read" });
  expect(agent.access).toBe("read");
});

test("an agent acts as its person: same data, same triggers, with an audit row", async () => {
  const { t, videoId } = await seed();
  const { agent } = await connect(t, OWNER, "full");
  const as = { agentConnectionId: agent.connectionId };

  const video = await t.query(internal.agentApi.videosGet, { ...as, videoId });
  expect(video).toMatchObject({ title: "First cut", role: "owner" });

  await t.mutation(internal.agentApi.videosUpdate, { ...as, videoId, title: "Second cut" });
  const commentId = await t.mutation(internal.agentApi.commentsCreate, {
    ...as,
    videoId,
    text: "Looks good",
    timestampSeconds: 3,
  });

  // The comment carries the person's name, exactly as from the browser.
  const comment = await t.run((ctx) => ctx.db.get(commentId));
  expect(comment).toMatchObject({ userClerkId: OWNER.subject, userName: OWNER.name });

  // The rename went through the trigger wrapper, so search sees it.
  const results = await t
    .withIdentity(OWNER)
    .query(api.search.search, { teamSlug: "garden", query: "second" });
  expect(results.map((result) => result.title)).toEqual(["Second cut"]);

  const audit = await t.run((ctx) => ctx.db.query("agentAuditLog").collect());
  expect(audit.map((row) => row.action)).toEqual(["videos.update", "comments.create"]);
  expect(audit[0]).toMatchObject({
    connectionId: agent.connectionId,
    connectionName: "lawn CLI · test",
    userId: OWNER.subject,
  });
});

test("audit rows never contain share link passwords", async () => {
  const { t, videoId } = await seed();
  const { agent } = await connect(t, OWNER, "full");

  await t.mutation(internal.agentApi.shareLinksCreate, {
    agentConnectionId: agent.connectionId,
    videoId,
    password: "hunter22",
  });

  const [row] = await t.run((ctx) => ctx.db.query("agentAuditLog").collect());
  expect(row.action).toBe("shareLinks.create");
  expect(row.args).not.toContain("hunter22");
  expect(row.args).toContain("[redacted]");
});

test("a read-only connection can read but never write", async () => {
  const { t, videoId } = await seed();
  const { agent } = await connect(t, OWNER, "read");
  const as = { agentConnectionId: agent.connectionId };

  expect(await t.query(internal.agentApi.videosGet, { ...as, videoId })).toMatchObject({
    title: "First cut",
  });
  await expect(
    t.mutation(internal.agentApi.videosUpdate, { ...as, videoId, title: "Nope" }),
  ).rejects.toThrow("read-only");
  await expect(
    t.mutation(internal.agentApi.videosRemoveStacks, { ...as, videoIds: [videoId] }),
  ).rejects.toThrow("read-only");

  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({ title: "First cut" });
  expect(await t.run((ctx) => ctx.db.query("agentAuditLog").collect())).toHaveLength(0);
});

test("an agent is capped by its person's role and team membership", async () => {
  const { t, videoId } = await seed();

  // Full access never lifts a viewer above viewer.
  const viewer = await connect(t, VIEWER, "full");
  const asViewer = { agentConnectionId: viewer.agent.connectionId };
  expect(await t.query(internal.agentApi.videosGet, { ...asViewer, videoId })).toMatchObject({
    role: "viewer",
  });
  await expect(
    t.mutation(internal.agentApi.videosUpdate, { ...asViewer, videoId, title: "Nope" }),
  ).rejects.toThrow("Requires member role or higher");
  await expect(
    t.mutation(internal.agentApi.videosRemoveStacks, { ...asViewer, videoIds: [videoId] }),
  ).rejects.toThrow("Requires admin role or higher");

  // Someone outside the team sees nothing of it.
  const stranger = await connect(t, STRANGER, "full");
  const asStranger = { agentConnectionId: stranger.agent.connectionId };
  await expect(t.query(internal.agentApi.videosGet, { ...asStranger, videoId })).rejects.toThrow(
    "Not a team member",
  );
  expect(await t.query(internal.agentApi.teamsList, asStranger)).toEqual([]);
});

test("revoking a connection stops it immediately, and only its owner can revoke", async () => {
  const { t, videoId } = await seed();
  const { agent, accessHash } = await connect(t, OWNER, "full");
  const as = { agentConnectionId: agent.connectionId };

  // Someone else's revoke is a no-op.
  await t.withIdentity(VIEWER).mutation(api.agentAuth.revoke, { connectionId: agent.connectionId });
  expect(await t.withIdentity(VIEWER).query(api.agentAuth.list, {})).toEqual([]);
  expect(await t.withIdentity(OWNER).query(api.agentAuth.list, {})).toHaveLength(1);

  await t.withIdentity(OWNER).mutation(api.agentAuth.revoke, { connectionId: agent.connectionId });

  expect(await t.mutation(internal.agentAuth.authenticate, { accessHash })).toBeNull();
  await expect(t.query(internal.agentApi.videosGet, { ...as, videoId })).rejects.toThrow(
    "revoked or expired",
  );
});

test("an expired connection stops working", async () => {
  const { t, videoId } = await seed();
  const { agent, accessHash } = await connect(t, OWNER, "full");
  await t.run((ctx) => ctx.db.patch(agent.connectionId, { expiresAt: Date.now() - 1 }));

  expect(await t.mutation(internal.agentAuth.authenticate, { accessHash })).toBeNull();
  await expect(
    t.query(internal.agentApi.videosGet, { agentConnectionId: agent.connectionId, videoId }),
  ).rejects.toThrow("revoked or expired");

  // The hourly sweep removes it.
  await t.mutation(internal.agentAuth.expire, {});
  expect(await t.run((ctx) => ctx.db.get(agent.connectionId))).toBeNull();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// The OAuth flow the hosted MCP server uses, at the storage layer.
async function connectOAuth(t: Seeded["t"], access: "full" | "read" = "full") {
  // Convex provides this in a real deployment. It is the issuer agents see.
  vi.stubEnv("CONVEX_SITE_URL", "https://lawn-test.convex.site");
  const redirectUri = "http://127.0.0.1:9999/callback";
  const clientId: Id<"agentClients"> = await t.mutation(internal.agentAuth.registerClient, {
    name: "Test client",
    redirectUris: [redirectUri],
    method: "none",
  });
  const code = generateSecret();
  const challenge = await hashSecret("verifier-verifier-verifier-verifier-verifier-1");
  await t.mutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    name: "Test client",
    oauth: { clientId, redirectUri, state: "state-1", challenge },
  });
  const answer = await t.withIdentity(OWNER).mutation(api.agentAuth.answerApproval, {
    code,
    decision: { allow: true, access },
  });
  if (!answer?.redirect) throw new Error("Expected an OAuth redirect.");
  const callback = new URL(answer.redirect);
  return { clientId, redirectUri, challenge, callback };
}

test("an OAuth approval returns a single-use code bound to the client and PKCE challenge", async () => {
  const { t } = await seed();
  const { clientId, redirectUri, challenge, callback } = await connectOAuth(t);

  expect(callback.origin + callback.pathname).toBe(redirectUri);
  expect(callback.searchParams.get("state")).toBe("state-1");
  expect(callback.searchParams.get("iss")).toBe("https://lawn-test.convex.site");
  const authorizationCode = callback.searchParams.get("code") ?? "";
  const exchangeHash = await hashSecret(authorizationCode);
  // Fresh token hashes for one exchange attempt with the given PKCE challenge.
  const attempt = async (pkceChallenge: string) => ({
    exchangeHash,
    accessHash: await hashSecret(generateSecret()),
    oauth: {
      clientId,
      redirectUri,
      challenge: pkceChallenge,
      refreshHash: await hashSecret(generateSecret()),
      accessExpiresAt: Date.now() + 3_600_000,
    },
  });

  // The wrong PKCE challenge is refused, and does not burn the code.
  expect(await t.mutation(internal.agentAuth.exchange, await attempt("wrong"))).toEqual({
    status: "expired",
  });

  const granted = await attempt(challenge);
  expect(await t.mutation(internal.agentAuth.exchange, granted)).toEqual({
    status: "approved",
    access: "full",
  });

  // A code works once.
  expect(await t.mutation(internal.agentAuth.exchange, await attempt(challenge))).toEqual({
    status: "expired",
  });

  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: granted.accessHash }),
  ).toMatchObject({ source: "mcp", access: "full" });
});

test("refresh tokens rotate, and reusing a spent one retires the connection", async () => {
  const { t } = await seed();
  const { clientId, redirectUri, challenge, callback } = await connectOAuth(t);
  const hashes = async () => ({
    accessHash: await hashSecret(generateSecret()),
    refreshHash: await hashSecret(generateSecret()),
    accessExpiresAt: Date.now() + 3_600_000,
  });

  const first = await hashes();
  await t.mutation(internal.agentAuth.exchange, {
    exchangeHash: await hashSecret(callback.searchParams.get("code") ?? ""),
    accessHash: first.accessHash,
    oauth: {
      clientId,
      redirectUri,
      challenge,
      refreshHash: first.refreshHash,
      accessExpiresAt: first.accessExpiresAt,
    },
  });

  const second = await hashes();
  expect(
    await t.mutation(internal.agentAuth.refresh, {
      clientId,
      previous: first.refreshHash,
      ...second,
    }),
  ).toEqual({ status: "rotated", access: "full", accessExpiresAt: second.accessExpiresAt });

  // The old access token died with the rotation; the new one works.
  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: first.accessHash }),
  ).toBeNull();
  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: second.accessHash }),
  ).not.toBeNull();

  // The first refresh token shows up again: it leaked, so everything goes.
  expect(
    await t.mutation(internal.agentAuth.refresh, {
      clientId,
      previous: first.refreshHash,
      ...(await hashes()),
    }),
  ).toEqual({ status: "invalid_grant" });
  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: second.accessHash }),
  ).toBeNull();
  expect(await t.run((ctx) => ctx.db.query("agentConnections").collect())).toHaveLength(0);
});

test("a token request without redirect_uri still redeems the code, as OAuth 2.1 allows", async () => {
  const { t } = await seed();
  const { clientId, challenge, callback } = await connectOAuth(t);

  const result = await t.mutation(internal.agentAuth.exchange, {
    exchangeHash: await hashSecret(callback.searchParams.get("code") ?? ""),
    accessHash: await hashSecret(generateSecret()),
    oauth: {
      clientId,
      challenge,
      refreshHash: await hashSecret(generateSecret()),
      accessExpiresAt: Date.now() + 3_600_000,
    },
  });
  expect(result).toEqual({ status: "approved", access: "full" });
});

test("a person never holds more connections than the Account page can show", async () => {
  const { t } = await seed();
  const first = await connect(t, OWNER, "full");

  // Fill up to the cap with connections that all outlive the first one.
  await t.run(async (ctx) => {
    const original = await ctx.db.get(first.agent.connectionId);
    if (!original) throw new Error("Missing connection.");
    for (let index = 1; index < MAX_CONNECTIONS_PER_PERSON; index += 1) {
      await ctx.db.insert("agentConnections", {
        name: original.name,
        userId: original.userId,
        userName: original.userName,
        userEmail: original.userEmail,
        access: original.access,
        accessExpiresAt: original.accessExpiresAt,
        accessHash: `filler-${index}`,
        expiresAt: original.expiresAt + index,
      });
    }
  });

  const newest = await connect(t, OWNER, "read");

  const listed = await t.withIdentity(OWNER).query(api.agentAuth.list, {});
  expect(listed).toHaveLength(MAX_CONNECTIONS_PER_PERSON);
  expect(listed.some((connection) => connection._id === newest.agent.connectionId)).toBe(true);
  // The one closest to expiring made room, and it no longer authenticates.
  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: first.accessHash }),
  ).toBeNull();
});

test("a refresh cannot widen a read-only grant, and never outlives its connection", async () => {
  const { t } = await seed();
  const { clientId, redirectUri, challenge, callback } = await connectOAuth(t, "read");
  const first = {
    accessHash: await hashSecret(generateSecret()),
    refreshHash: await hashSecret(generateSecret()),
    accessExpiresAt: Date.now() + 3_600_000,
  };
  await t.mutation(internal.agentAuth.exchange, {
    exchangeHash: await hashSecret(callback.searchParams.get("code") ?? ""),
    accessHash: first.accessHash,
    oauth: {
      clientId,
      redirectUri,
      challenge,
      refreshHash: first.refreshHash,
      accessExpiresAt: first.accessExpiresAt,
    },
  });
  const next = async () => ({
    accessHash: await hashSecret(generateSecret()),
    refreshHash: await hashSecret(generateSecret()),
    accessExpiresAt: Date.now() + 3_600_000,
  });

  // Asking for write is refused, and the refresh token is not spent by it.
  expect(
    await t.mutation(internal.agentAuth.refresh, {
      clientId,
      previous: first.refreshHash,
      wantsWrite: true,
      ...(await next()),
    }),
  ).toEqual({ status: "invalid_scope" });

  // With ten minutes left on the connection, the new token gets ten minutes.
  const connectionExpiresAt = Date.now() + 600_000;
  await t.run(async (ctx) => {
    const [connection] = await ctx.db.query("agentConnections").collect();
    await ctx.db.patch(connection._id, { expiresAt: connectionExpiresAt });
  });
  expect(
    await t.mutation(internal.agentAuth.refresh, {
      clientId,
      previous: first.refreshHash,
      ...(await next()),
    }),
  ).toEqual({ status: "rotated", access: "read", accessExpiresAt: connectionExpiresAt });
});

test("revoking a person cuts off every connection and approval they hold", async () => {
  const { t, videoId } = await seed();
  const cli = await connect(t, OWNER, "full");
  const other = await connect(t, VIEWER, "full");

  // Plenty of other pending requests, which must not hide the owner's.
  await t.run(async (ctx) => {
    for (let index = 0; index < 1100; index += 1) {
      await ctx.db.insert("agentGrants", {
        approvalHash: `noise-${index}`,
        name: "noise",
        status: "pending",
        expiresAt: Date.now() + index,
      });
    }
  });

  // An approval the owner granted that has not been redeemed yet.
  const code = generateSecret();
  const exchangeHash = await hashSecret(generateSecret());
  await t.mutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    exchangeHash,
    name: "lawn CLI · pending",
  });
  await t.withIdentity(OWNER).mutation(api.agentAuth.answerApproval, {
    code,
    decision: { allow: true, access: "full" },
  });

  expect(await t.mutation(internal.agentAuth.revokeUser, { userId: OWNER.subject })).toEqual({
    connections: 1,
    grants: 1,
  });

  expect(
    await t.mutation(internal.agentAuth.authenticate, { accessHash: cli.accessHash }),
  ).toBeNull();
  expect(
    await t.mutation(internal.agentAuth.exchange, {
      exchangeHash,
      accessHash: await hashSecret(generateSecret()),
    }),
  ).toEqual({ status: "expired" });
  // Nobody else is affected.
  expect(
    await t.query(internal.agentApi.videosGet, {
      agentConnectionId: other.agent.connectionId,
      videoId,
    }),
  ).toMatchObject({ role: "viewer" });
});
