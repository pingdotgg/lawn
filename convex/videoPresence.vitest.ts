import presenceTest from "@convex-dev/presence/test";
import { expect, test } from "vitest";
import { api, components } from "./_generated/api";
import { createTest, insertVideo, seedTeam, seedVideo } from "./test.setup";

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

test("a watcher whose stored data does not fit is listed under a fallback name", async () => {
  const t = createTest();
  presenceTest.register(t);
  const { videoId } = await seedVideo(t);
  const { roomToken } = await t
    .withIdentity({ subject: "owner" })
    .mutation(api.videoPresence.heartbeat, { videoId, sessionId: "member", clientId: "client" });
  const roomId = `video:${videoId}`;
  await t.run(async (ctx) => {
    const guest = { roomId, userId: "guest:abcdef", sessionId: "guest" };
    await ctx.runMutation(components.presence.public.heartbeat, guest);
    await ctx.runMutation(components.presence.public.updateRoomUser, {
      roomId,
      userId: "clerk:owner",
      data: { kind: "member", name: "Owner" },
    });
  });

  const watchers = await t.query(api.videoPresence.list, { roomToken });
  expect(watchers.map(({ data }) => data?.displayName).sort()).toEqual(["Guest ABCD", "Member"]);
});
