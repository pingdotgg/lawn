import presenceTest from "@convex-dev/presence/test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { createTest, insertVideo, seedTeam } from "./test.setup";

test("project presence is authorized and strictly bounded to requested videos", async () => {
  const t = createTest();
  presenceTest.register(t);
  const { projectId, videoIds, otherVideoId } = await t.run(async (ctx) => {
    const { teamId, projectId } = await seedTeam(ctx);
    const otherProjectId = await ctx.db.insert("projects", { teamId, name: "Other" });
    const videoIds = [];
    for (let index = 0; index < 41; index += 1) {
      videoIds.push(await insertVideo(ctx, projectId, { publicId: `video-${index}` }));
    }
    const otherVideoId = await insertVideo(ctx, otherProjectId, { publicId: "other-video" });
    return { projectId, videoIds, otherVideoId };
  });

  const authed = t.withIdentity({ subject: "owner" });
  await expect(
    authed.query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
      videoIds,
    }),
  ).rejects.toThrow("Presence counts are limited to 40 videos");
  // Videos outside the project (deleted, moved, or foreign) are silently
  // omitted so the live subscription never crashes viewers mid-race.
  await expect(
    authed.query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
      videoIds: [otherVideoId, videoIds[0]],
    }),
  ).resolves.toEqual({ counts: { [videoIds[0]]: 0 } });
  await expect(
    authed.query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
      videoIds: [],
    }),
  ).resolves.toEqual({ counts: {} });
  // Clients deployed before the videoIds argument existed omit it entirely.
  await expect(
    authed.query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
    }),
  ).resolves.toEqual({ counts: {} });
  await authed.mutation(api.videoPresence.heartbeat, {
    videoId: videoIds[0],
    sessionId: "presence-session",
    clientId: "presence-client",
  });
  await expect(
    authed.query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
      videoIds: [videoIds[0]],
    }),
  ).resolves.toEqual({ counts: { [videoIds[0]]: 1 } });
  await expect(
    t.withIdentity({ subject: "not-a-member" }).query(api.videoPresence.listProjectOnlineCounts, {
      projectId,
      videoIds: [],
    }),
  ).rejects.toThrow("Not a team member");
});
