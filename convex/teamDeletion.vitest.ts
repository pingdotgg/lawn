import { expect, test } from "vitest";
import stripeSchema from "../node_modules/@convex-dev/stripe/src/component/schema";
import { internal } from "./_generated/api";
import { addVersion, createTest, insertVideo, seedTeam } from "./test.setup";

const stripeModules = import.meta.glob("../node_modules/@convex-dev/stripe/src/component/**/*.ts");

test("deleting a team removes everything in it, however many batches that takes", async () => {
  const t = createTest();
  t.registerComponent("stripe", stripeSchema, stripeModules);
  const { teamId, v1 } = await t.run(async (ctx) => {
    const { teamId, projectId } = await seedTeam(ctx, "owner");
    return { teamId, v1: await insertVideo(ctx, projectId) };
  });
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  await t.run(async (ctx) => {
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
