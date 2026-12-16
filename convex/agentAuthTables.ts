import { defineTable } from "convex/server";
import { v } from "convex/values";

export const clientAuthMethod = v.union(
  v.literal("none"),
  v.literal("client_secret_basic"),
  v.literal("client_secret_post"),
);

export const oauthRequest = v.object({
  clientId: v.id("agentClients"),
  redirectUri: v.string(),
  state: v.string(),
  challenge: v.string(),
});

// Chosen by the person on the approval page. Account-wide: it covers every team
// they belong to, capped by their role in each.
export const agentAccess = v.union(v.literal("full"), v.literal("read"));

// Who an agent acts as. Captured from the approving person's verified Clerk
// identity, never from the agent.
export const agentUser = {
  userId: v.string(),
  userName: v.string(),
  userEmail: v.string(),
  userAvatarUrl: v.optional(v.string()),
};

// Only hashes of bearer tokens, polling secrets and authorization codes are
// stored. A database read never yields a usable credential.
export const agentAuthTables = {
  // OAuth clients created by dynamic registration (hosted MCP).
  agentClients: defineTable({
    name: v.string(),
    redirectUris: v.array(v.string()),
    method: clientAuthMethod,
    secretHash: v.optional(v.string()),
  }),

  // A pending or answered approval request. The CLI holds a private polling
  // secret from the start; OAuth gets a fresh authorization code on approval.
  // Neither is the approval code in the URL the person opens.
  agentGrants: defineTable({
    approvalHash: v.string(),
    exchangeHash: v.optional(v.string()),
    oauth: v.optional(oauthRequest),
    name: v.string(),
    // What the client asked for. The person can grant less, never more.
    requestedAccess: v.optional(agentAccess),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("denied")),
    user: v.optional(v.object(agentUser)),
    access: v.optional(agentAccess),
    expiresAt: v.number(),
  })
    .index("by_approval_hash", ["approvalHash"])
    .index("by_exchange_hash", ["exchangeHash"])
    // Finds what a person approved, so it can all be withdrawn at once.
    .index("by_user_id", ["user.userId"])
    .index("by_expires_at", ["expiresAt"]),

  // A live CLI login or MCP connection. Belongs to a person, not a team.
  agentConnections: defineTable({
    name: v.string(),
    ...agentUser,
    access: agentAccess,
    clientId: v.optional(v.id("agentClients")),
    accessHash: v.string(),
    accessExpiresAt: v.number(),
    refreshHash: v.optional(v.string()),
    lastUsedAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_access_hash", ["accessHash"])
    .index("by_refresh_hash", ["refreshHash"])
    .index("by_user_id_and_expires_at", ["userId", "expiresAt"])
    .index("by_expires_at", ["expiresAt"]),

  // Refresh tokens that were already rotated. Seeing one again means it leaked.
  agentSpentRefresh: defineTable({
    hash: v.string(),
    connectionId: v.id("agentConnections"),
    expiresAt: v.number(),
  })
    .index("by_hash", ["hash"])
    .index("by_expires_at", ["expiresAt"]),

  // One row per change an agent made, written in the same transaction as the
  // change. Outlives the connection so a revoked agent stays traceable.
  agentAuditLog: defineTable({
    connectionId: v.id("agentConnections"),
    connectionName: v.string(),
    userId: v.string(),
    // The function that ran, e.g. "videos.update".
    action: v.string(),
    // JSON of the arguments, with secrets removed.
    args: v.string(),
  })
    .index("by_connection_id", ["connectionId"])
    .index("by_user_id", ["userId"]),
};
