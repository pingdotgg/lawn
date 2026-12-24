/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import stripeSchema from "../node_modules/@convex-dev/stripe/src/component/schema";
import { internal } from "./_generated/api";
import schema from "./schema";
import { createVersionRecord } from "./videos";

const modules = import.meta.glob("./**/*.ts");
const stripeModules = import.meta.glob("../node_modules/@convex-dev/stripe/src/component/**/*.ts");

test("deleting a team removes everything in it, however many batches that takes", async () => {
  const t = convexTest(schema, modules);
  t.registerComponent("stripe", stripeSchema, stripeModules);
  const teamId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "owner",
      userEmail: "owner@example.com",
      userName: "Owner",
      role: "owner",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    const v1 = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "public",
      publicId: "v1",
      status: "ready",
      workflowStatus: "review",
    });
    const { videoId: v2 } = await createVersionRecord(ctx, {
      sourceVideoId: v1,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      publicId: "v2",
    });
    for (let index = 0; index < 600; index += 1) {
      await ctx.db.insert("comments", {
        videoId: v2,
        userClerkId: "owner",
        userName: "Owner",
        text: `Comment ${index}`,
        timestampSeconds: index,
        resolved: false,
      });
    }
    const shareLinkId = await ctx.db.insert("shareLinks", {
      videoId: v1,
      token: "link",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: false,
      viewCount: 0,
    });
    await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "grant",
      createdAt: Date.now(),
      expiresAt: Date.now() + 1000,
    });
    return teamId;
  });

  await t.withIdentity({ subject: "owner" }).mutation(internal.teams.deleteTeamData, { teamId });

  const left = await t.run(async (ctx) => {
    const tables = [
      "teams",
      "teamMembers",
      "projects",
      "videos",
      "comments",
      "shareLinks",
      "shareAccessGrants",
      "searchEntries",
    ] as const;
    const rows = await Promise.all(tables.map((table) => ctx.db.query(table).collect()));
    return rows.flat();
  });
  expect(left).toEqual([]);
});
