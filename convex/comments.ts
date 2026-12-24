import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { MutationCtx } from "./_generated/server";
import { mutation, query } from "./functions";
import { requireActor, requireVideoAccess, type Actor } from "./auth";
import { resolveActiveShareGrant } from "./shareAccess";
import { resolvePublicVideo } from "./videos";

function toThreadedComments<
  T extends { _id: string; parentId?: string; timestampSeconds: number; _creationTime: number },
>(comments: T[]) {
  const topLevel: T[] = [];
  const repliesByParent = new Map<string, T[]>();

  for (const comment of comments) {
    if (!comment.parentId) {
      topLevel.push(comment);
      continue;
    }

    const replies = repliesByParent.get(comment.parentId);
    if (replies) {
      replies.push(comment);
    } else {
      repliesByParent.set(comment.parentId, [comment]);
    }
  }

  topLevel.sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  for (const replies of repliesByParent.values()) {
    replies.sort((a, b) => a._creationTime - b._creationTime);
  }

  return topLevel.map((comment) => ({
    ...comment,
    replies: repliesByParent.get(comment._id) ?? [],
  }));
}

function toPublicCommentPayload(comment: Doc<"comments">) {
  return {
    _id: comment._id,
    _creationTime: comment._creationTime,
    text: comment.text,
    timestampSeconds: comment.timestampSeconds,
    parentId: comment.parentId,
    resolved: comment.resolved,
    userName: comment.userName,
    userAvatarUrl: comment.userAvatarUrl,
  };
}

async function insertComment(
  ctx: MutationCtx,
  actor: Actor,
  videoId: Id<"videos">,
  args: { text: string; timestampSeconds: number; parentId?: Id<"comments"> },
) {
  if (args.parentId) {
    const parent = await ctx.db.get(args.parentId);
    if (!parent || parent.videoId !== videoId) {
      throw new Error("Invalid parent comment");
    }
  }

  return await ctx.db.insert("comments", {
    videoId,
    userClerkId: actor.userId,
    userName: actor.name,
    userAvatarUrl: actor.avatarUrl,
    text: args.text,
    timestampSeconds: args.timestampSeconds,
    parentId: args.parentId,
    resolved: false,
  });
}

export const list = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    await requireVideoAccess(ctx, ctx.actor, args.videoId);

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video_and_timestamp", (q) => q.eq("videoId", args.videoId))
      .collect();

    return comments;
  },
});

export const create = mutation({
  args: {
    videoId: v.id("videos"),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
  },
  handler: async (ctx, args) => {
    const { actor } = await requireVideoAccess(ctx, ctx.actor, args.videoId, "viewer");

    return await insertComment(ctx, actor, args.videoId, args);
  },
});

export const createForPublic = mutation({
  args: {
    publicId: v.string(),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
  },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);
    const video = await resolvePublicVideo(ctx, args.publicId);

    if (!video) {
      throw new Error("Video not found");
    }

    return await insertComment(ctx, actor, video._id, args);
  },
});

export const createForShareGrant = mutation({
  args: {
    grantToken: v.string(),
    text: v.string(),
    timestampSeconds: v.number(),
    parentId: v.optional(v.id("comments")),
  },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);
    const resolved = await resolveActiveShareGrant(ctx, args.grantToken);

    if (!resolved) {
      throw new Error("Invalid share grant");
    }

    const video = await ctx.db.get(resolved.shareLink.videoId);
    if (!video || video.status !== "ready") {
      throw new Error("Video not found");
    }

    return await insertComment(ctx, actor, video._id, args);
  },
});

export const remove = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const actor = requireActor(ctx.actor);

    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    if (comment.userClerkId !== actor.userId) {
      await requireVideoAccess(ctx, ctx.actor, comment.videoId, "admin");
    }

    const replies = await ctx.db
      .query("comments")
      .withIndex("by_parent", (q) => q.eq("parentId", args.commentId))
      .collect();

    for (const reply of replies) {
      await ctx.db.delete(reply._id);
    }

    await ctx.db.delete(args.commentId);
  },
});

export const toggleResolved = mutation({
  args: { commentId: v.id("comments") },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    await requireVideoAccess(ctx, ctx.actor, comment.videoId, "member");

    await ctx.db.patch(args.commentId, { resolved: !comment.resolved });
  },
});

/** Sets the resolved state outright, for callers that cannot see the current one. */
export const setResolved = mutation({
  args: { commentId: v.id("comments"), resolved: v.boolean() },
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) throw new Error("Comment not found");

    await requireVideoAccess(ctx, ctx.actor, comment.videoId, "member");

    await ctx.db.patch(args.commentId, { resolved: args.resolved });
  },
});

export const getThreaded = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, args) => {
    await requireVideoAccess(ctx, ctx.actor, args.videoId);

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", args.videoId))
      .collect();

    return toThreadedComments(comments);
  },
});

export const getThreadedForPublic = query({
  args: { publicId: v.string() },
  handler: async (ctx, args) => {
    const video = await resolvePublicVideo(ctx, args.publicId);
    if (!video) {
      return [];
    }

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", video._id))
      .collect();

    return toThreadedComments(comments.map(toPublicCommentPayload));
  },
});

export const getThreadedForShareGrant = query({
  args: { grantToken: v.string() },
  handler: async (ctx, args) => {
    const resolved = await resolveActiveShareGrant(ctx, args.grantToken);
    if (!resolved) {
      return [];
    }

    const video = await ctx.db.get(resolved.shareLink.videoId);
    if (!video || video.status !== "ready") {
      return [];
    }

    const comments = await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", video._id))
      .collect();

    return toThreadedComments(comments.map(toPublicCommentPayload));
  },
});
