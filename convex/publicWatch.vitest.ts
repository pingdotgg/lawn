import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { addVersion, createTest, insertVideo, seedVideo } from "./test.setup";

async function seedPublicStack() {
  const t = createTest();
  const { projectId, videoId: v1 } = await seedVideo(t, {
    publicId: "watch-v1",
    muxPlaybackId: "playback-v1",
  });
  // v2 becomes the stack head. createVersionRecord starts it at status
  // "uploading" and inherits the head's "public" visibility.
  const { videoId: v2 } = await addVersion(t, v1, "watch-v2");
  return { t, projectId, v1, v2 };
}

test("serves the latest ready version when the shared head is still processing", async () => {
  const { t, v1, v2 } = await seedPublicStack();

  // The head (v2) is still processing, so both the head's and the older
  // version's public links should resolve to the ready v1 instead of failing.
  // getByPublicIdForDownload shares the resolver, so it must stay in lockstep.
  for (const publicId of ["watch-v1", "watch-v2"]) {
    const result = await t.query(api.videos.getByPublicId, { publicId });
    expect(result?.video?._id).toBe(v1);

    const download = await t.query(api.videos.getByPublicIdForDownload, { publicId });
    expect(download?.video?._id).toBe(v1);
  }

  // Sanity: v2 really is the not-ready head.
  const head = await t.run((ctx) => ctx.db.get(v2));
  expect(head?.status).toBe("uploading");
});

test("each version link resolves to its own version once ready (browsing on)", async () => {
  const { t, v1, v2 } = await seedPublicStack();

  await t.run(async (ctx) => {
    await ctx.db.patch(v2, {
      status: "ready",
      muxPlaybackId: "playback-v2",
    });
  });

  const r1 = await t.query(api.videos.getByPublicId, { publicId: "watch-v1" });
  expect(r1?.video?._id).toBe(v1);
  expect(r1?.video?.versionNumber).toBe(1);

  const r2 = await t.query(api.videos.getByPublicId, { publicId: "watch-v2" });
  expect(r2?.video?._id).toBe(v2);
  expect(r2?.video?.versionNumber).toBe(2);
  expect(r2?.allowVersionBrowsing).toBe(true);

  // The switcher lists every public, ready version oldest-first.
  const versions = await t.query(api.videos.listPublicVersions, { publicId: "watch-v1" });
  expect(versions.map((version) => [version.versionNumber, version.isLatest])).toEqual([
    [1, false],
    [2, true],
  ]);
});

test("disabling version browsing collapses links to the latest version", async () => {
  const { t, v1, v2 } = await seedPublicStack();

  await t.run(async (ctx) => {
    await ctx.db.patch(v2, {
      status: "ready",
      muxPlaybackId: "playback-v2",
    });
  });

  await t.withIdentity({ subject: "owner" }).mutation(api.videos.setPublicVersionBrowsing, {
    videoId: v1,
    enabled: false,
  });

  // The flag is applied across every version in the stack.
  const flags = await t.run(async (ctx) => ({
    v1: (await ctx.db.get(v1))?.allowPublicVersionBrowsing,
    v2: (await ctx.db.get(v2))?.allowPublicVersionBrowsing,
  }));
  expect(flags.v1).toBe(false);
  expect(flags.v2).toBe(false);

  // With browsing off, every link resolves to the latest ready version...
  for (const publicId of ["watch-v1", "watch-v2"]) {
    const result = await t.query(api.videos.getByPublicId, { publicId });
    expect(result?.video?._id).toBe(v2);
    expect(result?.allowVersionBrowsing).toBe(false);
  }

  // ...and the switcher is empty.
  const versions = await t.query(api.videos.listPublicVersions, { publicId: "watch-v1" });
  expect(versions).toEqual([]);
});

test("setVisibility toggles every version in the stack and gates the public URL", async () => {
  const { t, v1, v2 } = await seedPublicStack();

  await t.run(async (ctx) => {
    await ctx.db.patch(v2, {
      status: "ready",
      muxPlaybackId: "playback-v2",
    });
  });

  await t
    .withIdentity({ subject: "owner" })
    .mutation(api.videos.setVisibility, { videoId: v2, visibility: "private" });

  const afterPrivate = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
  }));
  expect(afterPrivate.v1?.visibility).toBe("private");
  expect(afterPrivate.v2?.visibility).toBe("private");

  // Private disables the public watch link for every version in the stack.
  for (const publicId of ["watch-v1", "watch-v2"]) {
    const result = await t.query(api.videos.getByPublicId, { publicId });
    expect(result).toBeNull();
  }

  await t
    .withIdentity({ subject: "owner" })
    .mutation(api.videos.setVisibility, { videoId: v1, visibility: "public" });

  const afterPublic = await t.run(async (ctx) => ({
    v1: await ctx.db.get(v1),
    v2: await ctx.db.get(v2),
  }));
  expect(afterPublic.v1?.visibility).toBe("public");
  expect(afterPublic.v2?.visibility).toBe("public");
});

test("reports processing when a public video has no ready version yet", async () => {
  const t = createTest();
  await seedVideo(t, { title: "Fresh upload", publicId: "processing-v1", status: "processing" });

  const result = await t.query(api.videos.getByPublicId, { publicId: "processing-v1" });
  expect(result?.processing).toBe(true);
  expect(result?.video).toBeNull();
  expect(result?.title).toBe("Fresh upload");
});

test("is unavailable when the only public version failed", async () => {
  const t = createTest();
  await seedVideo(t, { publicId: "failed-v1", status: "failed" });

  const result = await t.query(api.videos.getByPublicId, { publicId: "failed-v1" });
  expect(result).toBeNull();
});

test("returns null for an unknown public id", async () => {
  const { t } = await seedPublicStack();
  const result = await t.query(api.videos.getByPublicId, { publicId: "does-not-exist" });
  expect(result).toBeNull();
});

test("dashboard aliases resolve public ids throughout the upload lifecycle", async () => {
  const { t, projectId } = await seedPublicStack();

  for (const status of ["uploading", "processing", "ready", "failed"] as const) {
    const videoId = await t.run((ctx) =>
      insertVideo(ctx, projectId, { publicId: `alias-${status}`, status }),
    );

    await expect(t.query(api.videos.getPublicIdByVideoId, { videoId })).resolves.toBe(
      `alias-${status}`,
    );
  }
});

test("dashboard aliases do not reveal private, missing, or malformed video ids", async () => {
  const { t, projectId } = await seedPublicStack();
  const privateVideoId = await t.run((ctx) =>
    insertVideo(ctx, projectId, { publicId: "private-alias", visibility: "private" }),
  );
  const missingVideoId = await t.run(async (ctx) => {
    const videoId = await insertVideo(ctx, projectId, { publicId: "deleted-alias" });
    await ctx.db.delete(videoId);
    return videoId;
  });

  await expect(
    t.query(api.videos.getPublicIdByVideoId, { videoId: privateVideoId }),
  ).resolves.toBeNull();
  await expect(
    t.query(api.videos.getPublicIdByVideoId, { videoId: missingVideoId }),
  ).resolves.toBeNull();
  await expect(
    t.query(api.videos.getPublicIdByVideoId, { videoId: "not-a-convex-id" }),
  ).resolves.toBeNull();
});
