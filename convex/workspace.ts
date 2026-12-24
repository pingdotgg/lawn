import { v } from "convex/values";
import { query } from "./functions";
import { findMembership, findTeamBySlug } from "./auth";

export const resolveContext = query({
  args: {
    teamSlug: v.optional(v.string()),
    projectId: v.optional(v.string()),
    videoId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = ctx.actor;
    if (!actor) return null;

    const projectId = args.projectId ? ctx.db.normalizeId("projects", args.projectId) : undefined;
    const videoId = args.videoId ? ctx.db.normalizeId("videos", args.videoId) : undefined;
    if ((args.projectId && !projectId) || (args.videoId && !videoId)) {
      return null;
    }

    const video = videoId ? await ctx.db.get(videoId) : null;
    if (videoId && !video) return null;

    const canonicalProjectId = video?.projectId ?? projectId;
    const project = canonicalProjectId ? await ctx.db.get(canonicalProjectId) : null;
    if (canonicalProjectId && !project) return null;

    const team = project
      ? await ctx.db.get(project.teamId)
      : args.teamSlug
        ? await findTeamBySlug(ctx, args.teamSlug)
        : null;
    if (!team) return null;

    const membership = await findMembership(ctx, team._id, actor.userId);
    if (!membership) return null;

    // An empty team slug is still a path segment, so only drop missing ids.
    const canonicalPath = ["/dashboard", team.slug, project?._id, video?._id]
      .filter((part) => part !== undefined)
      .join("/");

    const sameTeamSlug = args.teamSlug === undefined || args.teamSlug === team.slug;
    const sameProjectId = args.projectId === undefined || args.projectId === project?._id;
    const sameVideoId = args.videoId === undefined || args.videoId === video?._id;

    return {
      team: {
        ...team,
        role: membership.role,
      },
      project: project ?? undefined,
      video: video ?? undefined,
      canonicalPath,
      isCanonical: sameTeamSlug && sameProjectId && sameVideoId,
    };
  },
});
