import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./functions";
import {
  findMembership,
  findTeamBySlug,
  requireActor,
  requireTeamAccess,
  sessionActor,
} from "./auth";
import { DELETE_WITH_SUBSCRIPTION_MESSAGE, getTeamSubscriptionState } from "./billingHelpers";
import { DELETE_BATCH_DOCS } from "./projects";
import { generateOpaqueToken } from "./security";
import { deleteVideoAndDependentsBatch } from "./videos";

function normalizedEmail(value: string) {
  return value.trim().toLowerCase();
}

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .substring(0, 50);
}

export const create = mutation({
  args: {
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);

    const baseSlug = generateSlug(args.name);
    let slug = baseSlug;
    for (let counter = 1; await findTeamBySlug(ctx, slug); counter++) {
      slug = `${baseSlug}-${counter}`;
    }

    const teamId = await ctx.db.insert("teams", {
      name: args.name,
      slug,
      ownerClerkId: actor.userId,
      plan: "basic",
      billingStatus: "not_subscribed",
    });

    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: actor.userId,
      userEmail: normalizedEmail(actor.email),
      userName: actor.name,
      userAvatarUrl: actor.avatarUrl,
      role: "owner",
    });

    return {
      teamId,
      slug,
    };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const actor = ctx.actor;
    if (!actor) return [];

    const memberships = await ctx.db
      .query("teamMembers")
      .withIndex("by_user", (q) => q.eq("userClerkId", actor.userId))
      .collect();

    const teams = await Promise.all(
      memberships.map(async (membership) => {
        const team = await ctx.db.get(membership.teamId);
        return team ? { ...team, role: membership.role } : null;
      }),
    );

    return teams.filter((t): t is NonNullable<typeof t> => Boolean(t));
  },
});

export const get = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    const { membership } = await requireTeamAccess(ctx, ctx.actor, args.teamId);
    const team = await ctx.db.get(args.teamId);
    if (!team) return null;
    return { ...team, role: membership.role };
  },
});

export const getMembers = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, ctx.actor, args.teamId);

    return await ctx.db
      .query("teamMembers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
  },
});

export const update = mutation({
  args: {
    teamId: v.id("teams"),
    name: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, ctx.actor, args.teamId, "admin");

    if (args.name) await ctx.db.patch(args.teamId, { name: args.name });
  },
});

export const inviteMember = mutation({
  args: {
    teamId: v.id("teams"),
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
    const { actor } = await requireTeamAccess(ctx, ctx.actor, args.teamId, "admin");

    const inviteEmail = normalizedEmail(args.email);

    const existingMembership = await ctx.db
      .query("teamMembers")
      .withIndex("by_team_and_email", (q) =>
        q.eq("teamId", args.teamId).eq("userEmail", inviteEmail),
      )
      .unique();

    if (existingMembership) {
      throw new ConvexError("This person is already a member of this team.");
    }

    const existingInvite = await ctx.db
      .query("teamInvites")
      .withIndex("by_team_and_email", (q) => q.eq("teamId", args.teamId).eq("email", inviteEmail))
      .unique();

    if (existingInvite) {
      await ctx.db.delete(existingInvite._id);
    }

    const token = generateOpaqueToken(32);
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days

    await ctx.db.insert("teamInvites", {
      teamId: args.teamId,
      email: inviteEmail,
      role: args.role,
      invitedByClerkId: actor.userId,
      invitedByName: actor.name,
      token,
      expiresAt,
    });

    return token;
  },
});

export const getInvites = query({
  args: { teamId: v.id("teams") },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, ctx.actor, args.teamId, "admin");

    const invites = await ctx.db
      .query("teamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();

    return invites.filter((i) => i.expiresAt > Date.now());
  },
});

export const acceptInvite = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);

    const invite = await ctx.db
      .query("teamInvites")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();

    if (!invite) {
      throw new Error("Invalid invite");
    }

    if (invite.expiresAt < Date.now()) {
      throw new Error("Invite has expired");
    }

    if (invite.email !== normalizedEmail(actor.email)) {
      throw new Error("Invite is for a different email address");
    }

    const existingMembership = await findMembership(ctx, invite.teamId, actor.userId);

    if (existingMembership) {
      throw new Error("You are already a member of this team");
    }

    await ctx.db.insert("teamMembers", {
      teamId: invite.teamId,
      userClerkId: actor.userId,
      userEmail: normalizedEmail(actor.email),
      userName: actor.name,
      userAvatarUrl: actor.avatarUrl,
      role: invite.role,
    });

    await ctx.db.delete(invite._id);

    const team = await ctx.db.get(invite.teamId);
    return team;
  },
});

export const getInviteByToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const invite = await ctx.db
      .query("teamInvites")
      .withIndex("by_token", (q) => q.eq("token", args.token))
      .unique();

    if (!invite || invite.expiresAt < Date.now()) {
      return null;
    }

    const team = await ctx.db.get(invite.teamId);

    return {
      team: team ? { name: team.name, slug: team.slug } : null,
      invitedBy: invite.invitedByName,
      email: invite.email,
      role: invite.role,
    };
  },
});

export const removeMember = mutation({
  args: {
    teamId: v.id("teams"),
    membershipId: v.id("teamMembers"),
  },
  handler: async (ctx, args) => {
    const { actor } = await requireTeamAccess(ctx, ctx.actor, args.teamId, "admin");

    const [team, membership] = await Promise.all([
      ctx.db.get(args.teamId),
      ctx.db.get(args.membershipId),
    ]);

    if (!team || !membership || membership.teamId !== team._id) {
      throw new Error("User is not a member of this team");
    }

    if (team.ownerClerkId === membership.userClerkId) {
      throw new Error("Cannot remove the team owner");
    }

    if (membership.userClerkId === actor.userId) {
      throw new Error("Cannot remove yourself.");
    }

    await ctx.db.delete(membership._id);
  },
});

export const updateMemberRole = mutation({
  args: {
    teamId: v.id("teams"),
    membershipId: v.id("teamMembers"),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("viewer")),
  },
  handler: async (ctx, args) => {
    await requireTeamAccess(ctx, ctx.actor, args.teamId, "admin");

    const [team, membership] = await Promise.all([
      ctx.db.get(args.teamId),
      ctx.db.get(args.membershipId),
    ]);

    if (!team || !membership || membership.teamId !== team._id) {
      throw new Error("User is not a member of this team");
    }

    if (team.ownerClerkId === membership.userClerkId) {
      throw new Error("Cannot change the team owner's role");
    }

    await ctx.db.patch(membership._id, { role: args.role });
  },
});

/** Deletes a team's data. Only `billing.deleteTeam` calls this, after checking Stripe. */
export const deleteTeamData = internalMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Runs inside `billing.deleteTeam`, which carries the owner's session.
    await requireTeamAccess(ctx, await sessionActor(ctx), args.teamId, "owner");
    const subscriptionState = await getTeamSubscriptionState(ctx, args.teamId);
    if (subscriptionState.liveSubscriptionCount > 0) {
      throw new Error(DELETE_WITH_SUBSCRIPTION_MESSAGE);
    }

    // Delete all team members
    const members = await ctx.db
      .query("teamMembers")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    for (const member of members) {
      await ctx.db.delete(member._id);
    }

    // Delete all invites
    const invites = await ctx.db
      .query("teamInvites")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    for (const invite of invites) {
      await ctx.db.delete(invite._id);
    }

    // Delete all projects and their videos/comments. by_team is intentionally
    // team-wide here, so it already covers nested folders regardless of depth.
    const projects = await ctx.db
      .query("projects")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();

    for (const project of projects) {
      const videos = await ctx.db
        .query("videos")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .collect();

      for (const video of videos) {
        let done = false;
        while (!done) {
          ({ done } = await deleteVideoAndDependentsBatch(ctx, video._id, DELETE_BATCH_DOCS));
        }
      }

      await ctx.db.delete(project._id);
    }

    await ctx.db.delete(args.teamId);
    return null;
  },
});

export const linkStripeCustomer = internalMutation({
  args: {
    teamId: v.id("teams"),
    stripeCustomerId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.teamId, {
      stripeCustomerId: args.stripeCustomerId,
    });
    return null;
  },
});
