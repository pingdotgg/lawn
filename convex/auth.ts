import type { Auth, UserIdentity } from "convex/server";
import { ConvexError } from "convex/values";
import { QueryCtx, MutationCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";

/**
 * Who a request acts as. Entry points authenticate once and produce this; every
 * access check below takes it explicitly and never reads `ctx.auth` itself.
 *
 * - Browser sessions: built from the Clerk identity by the `query`, `mutation`
 *   and `action` builders in convex/functions.ts.
 * - CLI logins and MCP connections: built from the stored connection by the
 *   `agent*` builders. `agent` says which connection acts for the person and
 *   what it may do.
 */
export type Actor = {
  /** Clerk user id. */
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string;
  agent?: {
    connectionId: Id<"agentConnections">;
    access: AgentAccess;
  };
};

export type AgentAccess = Doc<"agentConnections">["access"];

function optionalString(identity: UserIdentity, key: string): string | undefined {
  const value = identity[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function identityName(identity: UserIdentity): string {
  const name = optionalString(identity, "name");
  if (name) return name;

  const firstName = optionalString(identity, "firstName");
  const lastName = optionalString(identity, "lastName");
  if (firstName && lastName) return `${firstName} ${lastName}`;

  return optionalString(identity, "email") ?? "Unknown";
}

/** The signed-in person behind a browser session, or null when signed out. */
export async function sessionActor(ctx: { auth: Auth }): Promise<Actor | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;

  return {
    userId: identity.subject,
    name: identityName(identity),
    email: optionalString(identity, "email") ?? "",
    avatarUrl: optionalString(identity, "pictureUrl"),
  };
}

/** The person a live agent connection acts as. */
export function agentActor(connection: Doc<"agentConnections">): Actor {
  return {
    userId: connection.userId,
    name: connection.userName,
    email: connection.userEmail,
    avatarUrl: connection.userAvatarUrl,
    agent: { connectionId: connection._id, access: connection.access },
  };
}

export function requireActor(actor: Actor | null): Actor {
  if (!actor) {
    throw new Error("Not authenticated");
  }
  return actor;
}

const ROLE_HIERARCHY = {
  owner: 4,
  admin: 3,
  member: 2,
  viewer: 1,
} as const;

type Role = keyof typeof ROLE_HIERARCHY;

export async function findMembership(
  ctx: QueryCtx | MutationCtx,
  teamId: Id<"teams">,
  userId: string,
) {
  return await ctx.db
    .query("teamMembers")
    .withIndex("by_team_and_user", (q) => q.eq("teamId", teamId).eq("userClerkId", userId))
    .unique();
}

export async function findTeamBySlug(ctx: QueryCtx | MutationCtx, slug: string) {
  return await ctx.db
    .query("teams")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
}

async function requireMembership(
  ctx: QueryCtx | MutationCtx,
  actor: Actor,
  teamId: Id<"teams">,
  requiredRole?: Role,
) {
  const membership = await findMembership(ctx, teamId, actor.userId);

  if (!membership) {
    throw new ConvexError("Not a team member");
  }

  if (requiredRole && ROLE_HIERARCHY[membership.role] < ROLE_HIERARCHY[requiredRole]) {
    throw new ConvexError(`Requires ${requiredRole} role or higher`);
  }

  return membership;
}

export async function requireTeamAccess(
  ctx: QueryCtx | MutationCtx,
  maybeActor: Actor | null,
  teamId: Id<"teams">,
  requiredRole?: Role,
) {
  const actor = requireActor(maybeActor);
  const membership = await requireMembership(ctx, actor, teamId, requiredRole);
  return { actor, membership };
}

export async function requireProjectAccess(
  ctx: QueryCtx | MutationCtx,
  maybeActor: Actor | null,
  projectId: Id<"projects">,
  requiredRole?: Role,
) {
  const actor = requireActor(maybeActor);

  const project = await ctx.db.get(projectId);
  if (!project) {
    throw new ConvexError("Project not found");
  }

  const membership = await requireMembership(ctx, actor, project.teamId, requiredRole);
  return { actor, membership, project };
}

export async function requireVideoAccess(
  ctx: QueryCtx | MutationCtx,
  maybeActor: Actor | null,
  videoId: Id<"videos">,
  requiredRole?: Role,
) {
  const actor = requireActor(maybeActor);

  const video = await ctx.db.get(videoId);
  if (!video) {
    throw new ConvexError("Video not found");
  }

  const access = await requireProjectAccess(ctx, actor, video.projectId, requiredRole);
  return { ...access, video };
}
