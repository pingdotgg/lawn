import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createTest, insertVideo, seedTeam } from "./test.setup";

test("video pages remain accessible and expose capped comment counts", async () => {
  const t = createTest();
  const { projectId, videoIds, newestVideoId } = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx);
    const videoIds = [];
    for (let index = 0; index < 45; index += 1) {
      videoIds.push(await insertVideo(ctx, projectId, { publicId: `video-${index}` }));
    }
    const newestVideoId = videoIds.at(-1)!;
    for (let index = 0; index < 201; index += 1) {
      await ctx.db.insert("comments", {
        videoId: newestVideoId,
        userClerkId: "owner",
        userName: "Owner",
        text: `Comment ${index}`,
        timestampSeconds: index,
        resolved: false,
      });
    }
    return { projectId, videoIds, newestVideoId };
  });

  const authed = t.withIdentity({ subject: "owner" });
  const first = await authed.query(api.videos.list, {
    projectId,
    paginationOpts: { cursor: null, numItems: 40 },
  });
  const second = await authed.query(api.videos.list, {
    projectId,
    paginationOpts: { cursor: first.continueCursor, numItems: 40 },
  });

  expect(first.page).toHaveLength(40);
  expect(first.isDone).toBe(false);
  expect(second.page).toHaveLength(5);
  expect(second.isDone).toBe(true);
  expect(new Set([...first.page, ...second.page].map((video) => video._id))).toEqual(
    new Set(videoIds),
  );
  expect(first.page.find((video) => video._id === newestVideoId)).toMatchObject({
    commentCount: 200,
    commentCountIsCapped: true,
  });
});

test("folder count responses identify capped values", async () => {
  const t = createTest();
  const { teamId, projectId } = await t.run(async (ctx) => {
    const { teamId, projectId } = await seedTeam(ctx);
    for (let index = 0; index < 101; index += 1) {
      await ctx.db.insert("projects", {
        teamId,
        name: `Folder ${index}`,
        parentId: projectId,
      });
      await insertVideo(ctx, projectId, { publicId: `count-video-${index}` });
    }
    return { teamId, projectId };
  });

  const projects = await t.withIdentity({ subject: "owner" }).query(api.projects.list, { teamId });
  expect(projects.find((project) => project._id === projectId)).toMatchObject({
    videoCount: 100,
    videoCountIsCapped: true,
    subfolderCount: 100,
    subfolderCountIsCapped: true,
  });
});

test("stale upload selection includes legacy rows without activity timestamps", async () => {
  const t = createTest();
  const videoIds = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx);
    return [
      await insertVideo(ctx, projectId, { publicId: "legacy", status: "uploading" }),
      await insertVideo(ctx, projectId, {
        publicId: "dated",
        status: "uploading",
        uploadUpdatedAt: 1,
      }),
    ];
  });

  const candidates = await t.query(internal.videos.listStaleUploadCandidates, {
    cutoff: Date.now() + 1_000,
    limit: 2,
  });
  expect(new Set(candidates.map((candidate) => candidate.videoId))).toEqual(new Set(videoIds));
});

test("asset-less Mux rows rotate so valid candidates cannot remain blocked", async () => {
  const t = createTest();
  const validVideoId = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx);
    for (let index = 0; index < 30; index += 1) {
      await insertVideo(ctx, projectId, {
        publicId: `interrupted-${index}`,
        status: "processing",
        muxLastPolledAt: 0,
      });
    }
    return await insertVideo(ctx, projectId, {
      publicId: "valid-asset",
      status: "processing",
      muxAssetId: "mux-valid",
      muxLastPolledAt: 1,
    });
  });

  const first = await t.mutation(internal.videos.claimMuxProcessingCandidates, { limit: 10 });
  const second = await t.mutation(internal.videos.claimMuxProcessingCandidates, { limit: 10 });

  expect(first).toEqual([]);
  expect(second).toContainEqual({ videoId: validVideoId, muxAssetId: "mux-valid" });
});
