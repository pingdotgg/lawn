import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { getTeamStorageUsedBytes } from "./billingHelpers";
import { addVersion, createTest, insertVideo, seedTeam, seedVideo } from "./test.setup";
import { deleteVideoAndDependentsBatch, MAX_VIDEO_STACK_SIZE } from "./videos";

const testPagination = { cursor: null, numItems: 1_000 };

afterEach(() => {
  vi.useRealTimers();
});

test("materializes v1 and appends after the actual latest version", async () => {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t, {
    title: "First cut",
    description: "Original notes",
    workflowStatus: "done",
  });
  const { videoId: v2 } = await addVersion(t, v1, "v2");

  await t.run(async (ctx) => {
    await ctx.db.patch(v2, {
      title: "Second cut",
      description: "Latest notes",
      visibility: "private",
      workflowStatus: "done",
    });
  });

  const { videoId: v3 } = await addVersion(t, v1, "v3");

  const documents = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
    v3: await ctx.db.get(v3),
  }));

  expect(documents.v1).toMatchObject({
    versionStackId: v1,
    versionNumber: 1,
    supersededByVideoId: v2,
  });
  expect(documents.v2).toMatchObject({
    versionStackId: v1,
    versionNumber: 2,
    supersededByVideoId: v3,
  });
  expect(documents.v3).toMatchObject({
    versionStackId: v1,
    versionNumber: 3,
    title: "Second cut",
    description: "Latest notes",
    visibility: "private",
    workflowStatus: "review",
    projectId,
  });

  const visible = await t.withIdentity({ subject: "owner" }).query(api.videos.list, {
    projectId,
    paginationOpts: testPagination,
  });
  expect(visible.page.map((video) => [video._id, video.versionNumber])).toEqual([[v3, 3]]);
});

test("selects the stack head independently of version number ordering", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  const { videoId: v3 } = await addVersion(t, v1, "v3");
  await t.run((ctx) => ctx.db.patch(v2, { versionNumber: 99 }));
  const { videoId: v4 } = await addVersion(t, v2, "v4");

  const state = await t.run(async (ctx) => ({
    v2: await ctx.db.get(v2),
    v3: await ctx.db.get(v3),
    v4: await ctx.db.get(v4),
  }));
  expect(state.v2?.supersededByVideoId).toBe(v3);
  expect(state.v3?.supersededByVideoId).toBe(v4);
  expect(state.v4?.versionNumber).toBe(4);
});

test("rejects a stack with more than one head", async () => {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t, { versionNumber: 1 });
  await t.run(async (ctx) => {
    await ctx.db.patch(v1, { versionStackId: v1 });
    await insertVideo(ctx, projectId, { publicId: "v2", versionStackId: v1, versionNumber: 2 });
  });

  await expect(addVersion(t, v1, "v3")).rejects.toThrow("exactly one latest version");
});

test("rejects deletion when the stack is not one connected chain", async () => {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t, { versionNumber: 1 });
  await t.run(async (ctx) => {
    const v2 = await insertVideo(ctx, projectId, {
      publicId: "v2",
      versionStackId: v1,
      versionNumber: 2,
    });
    const v3 = await insertVideo(ctx, projectId, {
      publicId: "v3",
      versionStackId: v1,
      versionNumber: 3,
    });
    await ctx.db.patch(v1, { versionStackId: v1, supersededByVideoId: v2 });
    await ctx.db.patch(v3, { supersededByVideoId: v3 });
  });

  await expect(
    t.withIdentity({ subject: "owner" }).mutation(api.videos.remove, {
      videoId: v1,
    }),
  ).rejects.toThrow("one connected acyclic chain");
});

test("rejects deletion when stack versions cross projects", async () => {
  const t = createTest();
  const { teamId, videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  await t.run(async (ctx) => {
    const projectId = await ctx.db.insert("projects", { teamId, name: "Other" });
    await ctx.db.patch(v2, { projectId });
  });

  await expect(
    t.withIdentity({ subject: "owner" }).mutation(api.videos.remove, {
      videoId: v1,
    }),
  ).rejects.toThrow("must belong to the same project");
});

test("moves the whole stack and rewires middle and latest deletions", async () => {
  const t = createTest();
  const { teamId, videoId: v1 } = await seedVideo(t);
  const destinationProjectId = await t.run((ctx) =>
    ctx.db.insert("projects", { teamId, name: "Destination" }),
  );
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  const { videoId: v3 } = await addVersion(t, v1, "v3");

  const authed = t.withIdentity({ subject: "owner" });
  await authed.mutation(api.videos.move, {
    videoId: v2,
    projectId: destinationProjectId,
  });

  const movedProjects = await t.run(async (ctx) =>
    Promise.all([v1, v2, v3].map(async (videoId) => (await ctx.db.get(videoId))?.projectId)),
  );
  expect(movedProjects).toEqual([destinationProjectId, destinationProjectId, destinationProjectId]);

  await authed.mutation(api.videos.remove, { videoId: v2 });
  const afterMiddleDelete = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
    v3: await ctx.db.get(v3),
  }));
  expect(afterMiddleDelete.v2).toBeNull();
  expect(afterMiddleDelete.v1).toMatchObject({
    versionNumber: 1,
    supersededByVideoId: v3,
  });
  expect(afterMiddleDelete.v3).toMatchObject({
    versionNumber: 2,
  });
  expect(afterMiddleDelete.v3?.supersededByVideoId).toBeUndefined();

  const latestDelete = await authed.mutation(api.videos.remove, { videoId: v3 });
  expect(latestDelete.replacementVideoId).toBe(v1);

  const promoted = await t.run((ctx) => ctx.db.get(v1));
  expect(promoted).toMatchObject({
    versionStackId: v1,
    versionNumber: 1,
  });
  expect(promoted?.supersededByVideoId).toBeUndefined();

  const visible = await authed.query(api.videos.list, {
    projectId: destinationProjectId,
    paginationOpts: testPagination,
  });
  expect(visible.page.map((video) => [video._id, video.versionNumber])).toEqual([[v1, 1]]);
});

test("deleting v1 preserves stable identities and supports creating the next version", async () => {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "first-v2");
  const { videoId: v3 } = await addVersion(t, v2, "first-v3");

  const survivorShareLinkId = await t.run((ctx) =>
    ctx.db.insert("shareLinks", {
      videoId: v2,
      token: "survivor-share-link",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: true,
      viewCount: 0,
    }),
  );

  const authed = t.withIdentity({ subject: "owner" });
  const result = await authed.mutation(api.videos.remove, { videoId: v1 });
  expect(result.replacementVideoId).toBe(v2);

  const versions = await authed.query(api.videos.listVersions, { videoId: v2 });
  expect(versions.map((version) => [version._id, version.versionNumber])).toEqual([
    [v3, 2],
    [v2, 1],
  ]);

  const preserved = await t.run(async (ctx) => ({
    v2: await ctx.db.get(v2),
    v3: await ctx.db.get(v3),
    survivorShareLink: await ctx.db.get(survivorShareLinkId),
  }));
  expect(preserved.v2).toMatchObject({
    publicId: "first-v2",
    versionStackId: v1,
    versionNumber: 1,
    supersededByVideoId: v3,
  });
  expect(preserved.v3).toMatchObject({
    publicId: "first-v3",
    versionStackId: v1,
    versionNumber: 2,
  });
  expect(preserved.survivorShareLink).toMatchObject({
    videoId: v2,
    token: "survivor-share-link",
  });

  const { videoId: v4, versionStackId, versionNumber } = await addVersion(t, v2, "first-v4");
  expect({ versionStackId, versionNumber }).toEqual({
    versionStackId: v1,
    versionNumber: 3,
  });
  const appended = await t.run((ctx) => ctx.db.get(v4));
  expect(appended).toMatchObject({
    publicId: "first-v4",
    versionStackId: v1,
    versionNumber: 3,
  });

  const visible = await authed.query(api.videos.list, {
    projectId,
    paginationOpts: testPagination,
  });
  expect(visible.page.map((video) => video._id)).toEqual([v4]);
});

test("deletes dependents in resumable batches after removing the version row", async () => {
  vi.useFakeTimers();
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  const { videoId: v3 } = await addVersion(t, v2, "v3");

  const dependents = await t.run(async (ctx) => {
    for (let index = 0; index < 26; index += 1) {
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
      videoId: v2,
      token: "batch-link",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: true,
      viewCount: 0,
    });
    const grantId = await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "batch-grant",
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    return { shareLinkId, grantId };
  });

  const result = await t
    .withIdentity({ subject: "owner" })
    .mutation(api.videos.remove, { videoId: v2 });
  expect(result.replacementVideoId).toBe(v3);

  const immediate = await t.run(async (ctx) => ({
    target: await ctx.db.get(v2),
    v1: await ctx.db.get(v1),
    v3: await ctx.db.get(v3),
    remainingComments: await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", v2))
      .collect(),
  }));
  expect(immediate.target).toBeNull();
  expect(immediate.v1).toMatchObject({
    versionNumber: 1,
    supersededByVideoId: v3,
  });
  expect(immediate.v3).toMatchObject({
    versionNumber: 2,
  });
  expect(immediate.remainingComments).toHaveLength(18);

  vi.runOnlyPendingTimers();
  await t.finishInProgressScheduledFunctions();
  const afterFirstContinuation = await t.run((ctx) =>
    ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", v2))
      .collect(),
  );
  expect(afterFirstContinuation).toHaveLength(10);

  await t.finishAllScheduledFunctions(() => vi.runAllTimers());

  const completed = await t.run(async (ctx) => ({
    comments: await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", v2))
      .collect(),
    shareLink: await ctx.db.get(dependents.shareLinkId),
    grant: await ctx.db.get(dependents.grantId),
  }));
  expect(completed).toEqual({
    comments: [],
    shareLink: null,
    grant: null,
  });
});

test("deletes a video only after its dependents are gone", async () => {
  const t = createTest();
  const { videoId } = await seedVideo(t);
  await t.run(async (ctx) => {
    for (let index = 0; index < 10; index += 1) {
      await ctx.db.insert("comments", {
        videoId,
        userClerkId: "owner",
        userName: "Owner",
        text: `Comment ${index}`,
        timestampSeconds: index,
        resolved: false,
      });
    }
  });
  const deleteBatch = () =>
    t.run(async (ctx) => {
      const result = await deleteVideoAndDependentsBatch(ctx, videoId, 8);
      const comments = await ctx.db.query("comments").collect();
      return { ...result, comments: comments.length, video: await ctx.db.get(videoId) };
    });

  expect(await deleteBatch()).toMatchObject({ deleted: 8, done: false, comments: 2 });
  expect(await t.run((ctx) => ctx.db.get(videoId))).not.toBeNull();
  expect(await deleteBatch()).toEqual({ deleted: 3, done: true, comments: 0, video: null });
});

test("deletes an unstacked legacy video with no replacement", async () => {
  const t = createTest();
  const { videoId } = await seedVideo(t);

  const result = await t
    .withIdentity({ subject: "owner" })
    .mutation(api.videos.remove, { videoId });
  expect(result.replacementVideoId).toBeNull();
  await expect(t.run((ctx) => ctx.db.get(videoId))).resolves.toBeNull();
});

test("deletes an entire video stack and its dependents", async () => {
  vi.useFakeTimers();
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  const { videoId: v3 } = await addVersion(t, v2, "v3");

  const dependentIds = await t.run(async (ctx) => {
    const commentId = await ctx.db.insert("comments", {
      videoId: v1,
      userClerkId: "owner",
      userName: "Owner",
      text: "Old notes",
      timestampSeconds: 1,
      resolved: false,
    });
    const shareLinkId = await ctx.db.insert("shareLinks", {
      videoId: v2,
      token: "stack-delete-link",
      createdByClerkId: "owner",
      createdByName: "Owner",
      allowDownload: true,
      viewCount: 0,
    });
    const grantId = await ctx.db.insert("shareAccessGrants", {
      shareLinkId,
      token: "stack-delete-grant",
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    return { commentId, shareLinkId, grantId };
  });

  await t.withIdentity({ subject: "owner" }).mutation(api.videos.removeStack, {
    videoId: v3,
  });

  const removedVideos = await t.run((ctx) =>
    Promise.all([v1, v2, v3].map((videoId) => ctx.db.get(videoId))),
  );
  expect(removedVideos).toEqual([null, null, null]);

  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const removedDependents = await t.run((ctx) =>
    Promise.all([
      ctx.db.get(dependentIds.commentId),
      ctx.db.get(dependentIds.shareLinkId),
      ctx.db.get(dependentIds.grantId),
    ]),
  );
  expect(removedDependents).toEqual([null, null, null]);
});

test("storage counts every stored version while project lists only the head", async () => {
  const t = createTest();
  const { teamId, projectId, videoId: v1 } = await seedVideo(t, { fileSize: 100 });
  const { videoId: v2 } = await addVersion(t, v1, "v2", 200);

  await expect(t.run((ctx) => getTeamStorageUsedBytes(ctx, teamId))).resolves.toBe(300);
  const listed = await t
    .withIdentity({ subject: "owner" })
    .query(api.videos.list, { projectId, paginationOpts: testPagination });
  expect(listed.page.map((video) => video._id)).toEqual([v2]);
});

test("public version paths enforce authentication and member authorization", async () => {
  const t = createTest();
  const { teamId, videoId } = await seedVideo(t);
  await t.run(async (ctx) => {
    for (const role of ["viewer", "member"] as const) {
      await ctx.db.insert("teamMembers", {
        teamId,
        userClerkId: role,
        userEmail: `${role}@example.com`,
        userName: role,
        role,
      });
    }
  });

  await expect(t.query(api.videos.listVersions, { videoId })).rejects.toThrow("Not authenticated");
  await expect(
    t.withIdentity({ subject: "viewer" }).mutation(api.videos.createVersion, {
      sourceVideoId: videoId,
      fileSize: 1,
      contentType: "video/mp4",
    }),
  ).rejects.toThrow("Requires member role or higher");
  await expect(
    t.withIdentity({ subject: "member" }).mutation(api.videos.remove, {
      videoId,
    }),
  ).rejects.toThrow("Requires admin role or higher");
  await expect(
    t.withIdentity({ subject: "member" }).mutation(api.videos.removeStack, {
      videoId,
    }),
  ).rejects.toThrow("Requires admin role or higher");

  const versions = await t
    .withIdentity({ subject: "member" })
    .query(api.videos.listVersions, { videoId });
  expect(versions).toHaveLength(1);
});

test("rolling back a provisional middle version renumbers and remains appendable", async () => {
  vi.useFakeTimers();
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  const { videoId: v3 } = await addVersion(t, v2, "v3");

  await t.run(async (ctx) => {
    for (let index = 0; index < 10; index += 1) {
      await ctx.db.insert("comments", {
        videoId: v2,
        userClerkId: "owner",
        userName: "Owner",
        text: `Rollback comment ${index}`,
        timestampSeconds: index,
        resolved: false,
      });
    }
  });

  await t.mutation(internal.videos.finalizeAbandonedUpload, {
    videoId: v2,
    uploadError: "Upload cancelled.",
  });

  const immediate = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
    v3: await ctx.db.get(v3),
    remainingComments: await ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", v2))
      .collect(),
  }));
  expect(immediate.v2).toBeNull();
  expect(immediate.v1).toMatchObject({
    versionNumber: 1,
    supersededByVideoId: v3,
  });
  expect(immediate.v3).toMatchObject({
    versionNumber: 2,
  });
  expect(immediate.remainingComments).toHaveLength(2);

  const appended = await addVersion(t, v1, "v4");
  expect(appended).toMatchObject({
    versionStackId: v1,
    versionNumber: 3,
  });

  const versions = await t
    .withIdentity({ subject: "owner" })
    .query(api.videos.listVersions, { videoId: appended.videoId });
  expect(versions.map((version) => [version._id, version.versionNumber])).toEqual([
    [appended.videoId, 3],
    [v3, 2],
    [v1, 1],
  ]);

  await t.finishAllScheduledFunctions(() => vi.runAllTimers());
  const remainingComments = await t.run((ctx) =>
    ctx.db
      .query("comments")
      .withIndex("by_video", (q) => q.eq("videoId", v2))
      .collect(),
  );
  expect(remainingComments).toEqual([]);
});

test("hard failure after promotion rolls back a version before a Mux asset exists", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");

  await t.run((ctx) => ctx.db.patch(v2, { s3Key: "videos/promoted-v2/cut.mp4" }));
  await t.mutation(internal.videos.claimProcessing, { videoId: v2 });

  await t.mutation(internal.videos.finalizeAbandonedUpload, {
    videoId: v2,
    uploadError: "Uploaded object failed validation.",
  });

  const state = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
  }));
  expect(state.v2).toBeNull();
  expect(state.v1?.supersededByVideoId).toBeUndefined();
});

test("failure after Mux promotion stays retryable as the latest version", async () => {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");

  await t.run((ctx) =>
    ctx.db.patch(v2, {
      s3Key: "videos/retryable-v2/cut.mp4",
      status: "processing",
      muxAssetId: "mux-asset-v2",
    }),
  );

  const updated = await t.mutation(internal.videos.markMuxAssetAsFailed, {
    videoId: v2,
    muxAssetId: "mux-asset-v2",
    uploadError: "Mux could not encode this asset.",
  });
  expect(updated).toBe(true);

  const state = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
  }));
  expect(state.v1?.supersededByVideoId).toBe(v2);
  expect(state.v2).toMatchObject({
    status: "failed",
    s3Key: "videos/retryable-v2/cut.mp4",
  });

  const listed = await t
    .withIdentity({ subject: "owner" })
    .query(api.videos.list, { projectId, paginationOpts: testPagination });
  expect(listed.page.map((video) => video._id)).toEqual([v2]);
});

test("a late failure report never takes the file of a version that is already encoding", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId } = await addVersion(t, v1, "v2");
  await t.run((ctx) =>
    ctx.db.patch(videoId, {
      status: "processing",
      muxAssetId: "mux-asset",
      s3Key: "videos/kept-v2/cut.mp4",
    }),
  );

  await t.mutation(internal.videos.finalizeAbandonedUpload, {
    videoId,
    uploadError: "Permanent processing failure.",
  });

  expect(await t.run((ctx) => ctx.db.get(videoId))).toMatchObject({
    status: "processing",
    muxAssetId: "mux-asset",
    s3Key: "videos/kept-v2/cut.mp4",
  });
});

test("stale provisional versions roll back even before storage is initiated", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");

  const claimed = await t.mutation(internal.videos.claimStaleUpload, {
    videoId: v2,
    cutoff: Date.now() + 1000,
    isMissing: true,
  });
  expect(claimed).toBe(true);

  const state = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
  }));
  expect(state.v2).toBeNull();
  expect(state.v1?.supersededByVideoId).toBeUndefined();
});

test("version stack operations enforce the explicit stack limit", async () => {
  const t = createTest();
  const { projectId, v1, latestId } = await t.run(async (ctx) => {
    const { projectId } = await seedTeam(ctx);
    const v1 = await insertVideo(ctx, projectId, { versionNumber: 1 });
    await ctx.db.patch(v1, { versionStackId: v1 });

    let previousId = v1;
    for (let versionNumber = 2; versionNumber <= MAX_VIDEO_STACK_SIZE; versionNumber += 1) {
      const videoId = await insertVideo(ctx, projectId, {
        publicId: `v${versionNumber}`,
        versionStackId: v1,
        versionNumber,
      });
      await ctx.db.patch(previousId, { supersededByVideoId: videoId });
      previousId = videoId;
    }
    return { projectId, v1, latestId: previousId };
  });

  const versions = await t
    .withIdentity({ subject: "owner" })
    .query(api.videos.listVersions, { videoId: v1 });
  expect(versions).toHaveLength(MAX_VIDEO_STACK_SIZE);

  await expect(addVersion(t, v1, "overflow")).rejects.toThrow(
    `at most ${MAX_VIDEO_STACK_SIZE} versions`,
  );

  const overflowId = await t.run(async (ctx) => {
    const videoId = await insertVideo(ctx, projectId, {
      publicId: "corrupt",
      versionStackId: v1,
      versionNumber: MAX_VIDEO_STACK_SIZE + 1,
    });
    await ctx.db.patch(latestId, { supersededByVideoId: videoId });
    return videoId;
  });

  const authed = t.withIdentity({ subject: "owner" });
  await expect(authed.query(api.videos.listVersions, { videoId: overflowId })).rejects.toThrow(
    `at most ${MAX_VIDEO_STACK_SIZE} versions`,
  );
  await expect(
    authed.mutation(api.videos.move, {
      videoId: overflowId,
      projectId,
    }),
  ).rejects.toThrow(`at most ${MAX_VIDEO_STACK_SIZE} versions`);
  await expect(authed.mutation(api.videos.remove, { videoId: overflowId })).rejects.toThrow(
    `at most ${MAX_VIDEO_STACK_SIZE} versions`,
  );
});

test("concurrent version creation serializes into one ordered chain", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  await Promise.all([addVersion(t, v1, "a"), addVersion(t, v1, "b")]);

  const versions = await t
    .withIdentity({ subject: "owner" })
    .query(api.videos.listVersions, { videoId: v1 });
  expect(versions.map((version) => version.versionNumber)).toEqual([3, 2, 1]);
  const rows = await t.run((ctx) => Promise.all(versions.map(({ _id }) => ctx.db.get(_id))));
  expect(rows.map((row) => row?.supersededByVideoId)).toEqual([
    undefined,
    versions[0]._id,
    versions[1]._id,
  ]);
});

test("concurrent version creation and deletion preserve a contiguous chain", async () => {
  const t = createTest();
  const { videoId: v1 } = await seedVideo(t);
  const { videoId: v2 } = await addVersion(t, v1, "v2");
  await addVersion(t, v2, "v3");
  const owner = t.withIdentity({ subject: "owner" });
  const [{ videoId: v4 }] = await Promise.all([
    addVersion(t, v1, "v4"),
    owner.mutation(api.videos.remove, { videoId: v2 }),
  ]);

  const versions = await owner.query(api.videos.listVersions, { videoId: v4 });
  expect(versions.map((version) => version.versionNumber)).toEqual([3, 2, 1]);
  expect(versions.map((version) => version._id)).toContain(v4);
  expect(await t.run((ctx) => ctx.db.get(v2))).toBeNull();
});

test("a new version keeps the stack's public version browsing setting", async () => {
  const t = createTest();
  // The team turned version browsing off for this video.
  const { videoId: v1 } = await seedVideo(t, { allowPublicVersionBrowsing: false });
  const { videoId: v2 } = await addVersion(t, v1, "public-v2");

  await t.run((ctx) => ctx.db.patch(v2, { status: "ready" }));

  expect(await t.run((ctx) => ctx.db.get(v2))).toMatchObject({
    allowPublicVersionBrowsing: false,
  });
  // So the new cut's public link still offers no other versions to browse.
  expect(await t.query(api.videos.listPublicVersions, { publicId: "public-v2" })).toEqual([]);
});
