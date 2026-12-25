/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { runAgentCommand } from "./agentCommands";
import { getVideoStorageBytes } from "./billingHelpers";
import schema from "./schema";

const FILE_SIZE = 1_000;
const send = vi.fn();
const createMuxAsset = vi.fn();
const deleteMuxAsset = vi.fn();
const getSignedUrl = vi.fn();
let storageLimit: number;

vi.mock("./s3", async (original) => ({
  ...(await original<typeof import("./s3")>()),
  getS3Client: () => ({ send, config: {} }),
}));
vi.mock("./mux", async (original) => ({
  ...(await original<typeof import("./mux")>()),
  createMuxAssetFromInputUrl: createMuxAsset,
  deleteMuxAsset,
  verifyMuxWebhookSignature: () => {},
}));
vi.mock("./billingHelpers", async (original) => {
  const helpers = await original<typeof import("./billingHelpers")>();
  return {
    ...helpers,
    assertTeamCanStoreBytes: async (
      ...[ctx, teamId, bytes]: Parameters<typeof helpers.assertTeamCanStoreBytes>
    ) => {
      if ((await helpers.getTeamStorageUsedBytes(ctx, teamId)) + bytes > storageLimit) {
        throw new ConvexError("Storage limit reached.");
      }
    },
    assertTeamHasActiveSubscription: async () => {},
  };
});
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl }));

const modules = import.meta.glob("./**/*.ts");
const identity = { subject: "owner", email: "owner@example.com", name: "Owner" };
const deletedKeys = () =>
  send.mock.calls
    .map(([command]) => command)
    .filter((command) => command.constructor.name === "DeleteObjectCommand")
    .map((command) => command.input.Key);

let storedBytes: number | null;

beforeEach(() => {
  storedBytes = FILE_SIZE;
  storageLimit = Infinity;
  deleteMuxAsset.mockReset().mockResolvedValue(undefined);
  getSignedUrl.mockReset().mockResolvedValue("https://storage.example/file");
  createMuxAsset.mockReset().mockResolvedValue({ id: "asset" });
  send.mockReset().mockImplementation(async (command) => {
    if (command.constructor.name !== "HeadObjectCommand") return {};
    if (storedBytes === null) throw Object.assign(new Error("missing"), { name: "NotFound" });
    return { ContentLength: storedBytes, ContentType: "video/mp4" };
  });
});

async function seedUpload(status: Doc<"videos">["status"] = "uploading") {
  const t = convexTest(schema, modules);
  const videoId = await t.run(async (ctx) => {
    const teamId = await ctx.db.insert("teams", {
      name: "Garden",
      slug: "garden",
      ownerClerkId: "owner",
      plan: "basic",
      billingStatus: "active",
    });
    await ctx.db.insert("teamMembers", {
      teamId,
      userClerkId: "owner",
      userEmail: "owner@example.com",
      userName: "Owner",
      role: "owner",
    });
    const projectId = await ctx.db.insert("projects", { teamId, name: "Campaign" });
    return await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "public",
      publicId: "public",
      status,
      workflowStatus: "review",
      s3Key: "videos/cut.mp4",
      fileSize: FILE_SIZE,
      contentType: "video/mp4",
    });
  });
  return {
    t: t.withIdentity(identity),
    videoId,
    read: () => t.run((ctx) => ctx.db.get(videoId)),
    patch: (fields: Partial<Doc<"videos">>) => t.run((ctx) => ctx.db.patch(videoId, fields)),
    sweep: () => t.action(internal.videoActions.sweepMediaDeletions, {}),
  };
}

test("a file survives a Mux failure and can be processed again", async () => {
  const { t, videoId, read } = await seedUpload();
  createMuxAsset.mockRejectedValueOnce(new Error("Mux is down"));

  await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow();
  expect(createMuxAsset).toHaveBeenCalledOnce();
  await t.action(api.videoActions.markUploadFailed, { videoId });
  expect(await read()).toMatchObject({ status: "failed", s3Key: "videos/cut.mp4" });
  expect(deletedKeys()).toEqual([]);

  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "asset" });
});

test("a client that lost its connection cannot delete a finished upload", async () => {
  for (const status of ["uploading", "processing", "ready"] as const) {
    const { t, videoId, read } = await seedUpload(status);
    await t.action(api.videoActions.markUploadFailed, { videoId });
    expect((await read())?.s3Key).toBe("videos/cut.mp4");
  }
  expect(deletedKeys()).toEqual([]);
});

test("an upload that never finished is still cleaned up", async () => {
  storedBytes = null;
  const { t, videoId, read, sweep } = await seedUpload();
  await t.action(api.videoActions.markUploadFailed, { videoId });
  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  const video = await read();
  expect(video?.status).toBe("failed");
  expect(video?.s3Key).toBeUndefined();
});

test("retrying processing starts it only when no other call has", async () => {
  const { t, videoId, patch } = await seedUpload("processing");
  const retry = () => t.action(api.videoActions.markUploadComplete, { videoId });

  await patch({ uploadUpdatedAt: Date.now() });
  await expect(retry()).rejects.toThrow("still starting");
  await patch({ muxAssetId: "first" });
  await retry();
  expect(createMuxAsset).not.toHaveBeenCalled();

  await patch({ muxAssetId: undefined, uploadUpdatedAt: Date.now() - 11 * 60 * 1000 });
  await retry();
  expect(createMuxAsset).toHaveBeenCalledOnce();
});

test("processing a file that is gone fails for good instead of offering a retry", async () => {
  storedBytes = null;
  const { t, videoId } = await seedUpload();
  await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
    ConvexError,
  );
});

const MULTIPART = {
  s3MultipartUploadId: "session",
  s3MultipartPartSizeBytes: FILE_SIZE,
  s3MultipartPartCount: 1,
};
const PARTS = [{ partNumber: 1, etag: "etag" }];

// Runs `act` once, just before the first call of this storage command answers.
function duringStorageCall(name: string, act: () => Promise<unknown>) {
  const answer = send.getMockImplementation()!;
  let done = false;
  send.mockImplementation(async (command) => {
    if (!done && command.constructor.name === name) {
      done = true;
      await act();
    }
    return await answer(command);
  });
}

test("a finished multipart upload survives a storage failure and can be completed again", async () => {
  const { t, videoId, read, patch, sweep } = await seedUpload();
  await patch(MULTIPART);
  const complete = () =>
    t.action(api.videoActions.completeMultipartUpload, { videoId, parts: PARTS });

  duringStorageCall("HeadObjectCommand", async () => {
    throw new Error("Storage is down");
  });
  await expect(complete()).rejects.toThrow("Storage is down");
  await sweep();
  expect(deletedKeys()).toEqual([]);

  duringStorageCall("CompleteMultipartUploadCommand", async () => {
    throw Object.assign(new Error("already completed"), { name: "NoSuchUpload" });
  });
  await complete();
  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect(await read()).toMatchObject({ status: "processing", s3Key: "videos/cut.mp4" });

  // The reply to that was lost, so the client asks once more.
  await complete();
  expect((await read())?.status).toBe("processing");
});

test("running out of storage never costs a finished upload", async () => {
  const { t, videoId, read, patch, sweep } = await seedUpload();
  await patch(MULTIPART);
  storageLimit = FILE_SIZE;
  storedBytes = FILE_SIZE * 2;
  const kept = {
    status: "failed",
    s3Key: "videos/cut.mp4",
    uploadError: "Storage limit reached.",
  };

  await expect(
    t.action(api.videoActions.completeMultipartUpload, { videoId, parts: PARTS }),
  ).rejects.toThrow(ConvexError);
  expect(await read()).toMatchObject(kept);
  await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
    ConvexError,
  );
  expect(await read()).toMatchObject(kept);
  await sweep();
  expect(deletedKeys()).toEqual([]);
});

test("a file over the limit counts at its real size and is processed once there is room", async () => {
  storedBytes = 50 * FILE_SIZE;
  storageLimit = 10 * FILE_SIZE;
  for (const report of ["markUploadComplete", "markUploadFailed"] as const) {
    // The client declared far less than it sent.
    const { t, videoId, read } = await seedUpload();
    await t.action(api.videoActions[report], { videoId }).catch(() => {});
    expect(await read()).toMatchObject({
      status: "failed",
      s3Key: "videos/cut.mp4",
      fileSize: storedBytes,
      uploadError: "Storage limit reached.",
    });
    expect(getVideoStorageBytes((await read())!)).toBe(storedBytes);
    await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
      "Storage limit reached.",
    );
    await expect(t.action(api.videoActions.getOriginalPlaybackUrl, { videoId })).rejects.toThrow();
  }

  const { t, videoId, read } = await seedUpload("failed");
  storageLimit = storedBytes;
  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "asset" });
});

test("uploading the same file again never resets a video that has it", async () => {
  const upload = { filename: "cut.mp4", contentType: "video/mp4" };
  for (const status of ["processing", "ready"] as const) {
    const { t, videoId, read } = await seedUpload(status);
    const before = await read();
    const start = (fileSize: number) =>
      t.action(api.videoActions.initiateVideoUpload, { videoId, fileSize, ...upload });
    expect(await start(FILE_SIZE)).toMatchObject({ strategy: "already_uploaded" });
    await expect(start(FILE_SIZE + 1)).rejects.toThrow(ConvexError);
    expect(await read()).toEqual(before);
  }

  // The other client finishes while this one is still being given a URL.
  storedBytes = null;
  const { t, videoId, read } = await seedUpload();
  getSignedUrl.mockImplementationOnce(async () => {
    storedBytes = FILE_SIZE;
    await t.action(api.videoActions.markUploadComplete, { videoId });
    return "https://storage.example/other";
  });
  await expect(
    t.action(api.videoActions.initiateVideoUpload, { videoId, fileSize: FILE_SIZE, ...upload }),
  ).rejects.toThrow(ConvexError);
  expect(await read()).toMatchObject({ status: "processing", s3Key: "videos/cut.mp4" });
});

test("a multipart upload that finished without the server noticing resumes as uploaded", async () => {
  const fileSize = 300 * 1024 * 1024;
  storedBytes = fileSize;
  const { t, videoId, read, patch } = await seedUpload();
  await patch({ ...MULTIPART, fileSize });
  duringStorageCall("ListPartsCommand", async () => {
    throw Object.assign(new Error("already completed"), { name: "NoSuchUpload" });
  });
  const started = await t.action(api.videoActions.initiateVideoUpload, {
    videoId,
    fileSize,
    filename: "cut.mp4",
    contentType: "video/mp4",
  });
  expect(started).toMatchObject({ strategy: "already_uploaded" });
  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect((await read())?.status).toBe("processing");
});

test("dismissing a failed upload keeps the file the server kept", async () => {
  const { t, videoId, read, sweep } = await seedUpload("failed");
  await t.action(api.videoActions.abortVideoUpload, { videoId });
  await sweep();
  expect((await read())?.s3Key).toBe("videos/cut.mp4");
  expect(deletedKeys()).toEqual([]);
});

test("a stored file whose client disappeared is kept, an unfinished one is not", async () => {
  for (const [bytes, s3Key] of [
    [FILE_SIZE, "videos/cut.mp4"],
    [null, undefined],
  ] as const) {
    storedBytes = bytes;
    const { t, read, patch } = await seedUpload();
    await patch({ uploadUpdatedAt: 1 });
    await t.action(internal.videoActions.sweepStaleUploads, {});
    const video = await read();
    expect(video?.status).toBe("failed");
    expect(video?.s3Key).toBe(s3Key);
  }
});

test("two retries at once start Mux only once", async () => {
  const { t, videoId, read } = await seedUpload("failed");
  const retry = () => t.action(api.videoActions.markUploadComplete, { videoId });
  duringStorageCall("HeadObjectCommand", () => expect(retry()).rejects.toThrow("still starting"));
  await retry();
  expect(createMuxAsset).toHaveBeenCalledOnce();
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "asset" });
});

test("retrying after Mux failed drops the old asset, so a second retry starts again", async () => {
  const { t, videoId, read, patch, sweep } = await seedUpload("failed");
  await patch({ muxAssetId: "errored" });
  const retry = () => t.action(api.videoActions.markUploadComplete, { videoId });
  createMuxAsset.mockRejectedValueOnce(new Error("Mux is down"));
  await expect(retry()).rejects.toThrow();
  expect((await read())?.status).toBe("failed");
  await retry();
  expect(createMuxAsset).toHaveBeenCalledTimes(2);
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "asset" });
  await sweep();
  expect(deleteMuxAsset.mock.calls).toEqual([["errored"]]);
});

test("a processing attempt that was replaced can no longer change the video", async () => {
  for (const late of ["fails", "succeeds"]) {
    deleteMuxAsset.mockClear();
    const { t, videoId, read, patch, sweep } = await seedUpload();
    const start = () => t.action(api.videoActions.markUploadComplete, { videoId });
    createMuxAsset.mockImplementationOnce(async () => {
      await patch({ uploadUpdatedAt: Date.now() - 11 * 60 * 1000 });
      await start();
      await t.mutation(internal.videos.markAsReady, {
        videoId,
        muxAssetId: "asset",
        muxPlaybackId: "playback",
      });
      if (late === "fails") throw new Error("Mux timed out");
      return { id: "late" };
    });
    await expect(start()).rejects.toThrow();
    expect(await read()).toMatchObject({ status: "ready", muxAssetId: "asset" });
    await sweep();
    expect(deleteMuxAsset.mock.calls).toEqual(late === "fails" ? [] : [["late"]]);
  }
});

test("a Mux asset created while its video was deleted is deleted too", async () => {
  const { t, videoId, sweep } = await seedUpload();
  createMuxAsset.mockImplementationOnce(async () => {
    await t.mutation(api.videos.remove, { videoId });
    return { id: "late" };
  });
  await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow();
  await sweep();
  expect(deleteMuxAsset.mock.calls).toEqual([["late"]]);
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
});

test("a Mux event only changes the video that uses its asset", async () => {
  const logs = (["log", "error"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
  const { t, videoId, read, patch, sweep } = await seedUpload("processing");
  const event = (type: string, id: string) =>
    t.action(internal.muxActions.processWebhook, {
      rawBody: JSON.stringify({ type, data: { id, passthrough: videoId } }),
    });

  await event("video.asset.created", "current");
  await event("video.asset.created", "other");
  await event("video.asset.errored", "other");
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "current" });
  await event("video.asset.errored", "current");
  expect(await read()).toMatchObject({ status: "failed", s3Key: "videos/cut.mp4" });

  await patch({ status: "ready" });
  await event("video.asset.created", "other");
  expect(await read()).toMatchObject({ status: "ready", muxAssetId: "current" });
  await sweep();
  expect(deleteMuxAsset).not.toHaveBeenCalled();
  for (const log of logs) log.mockRestore();
});

test("the CLI can complete an upload again after losing the reply", async () => {
  vi.stubEnv("SITE_URL", "https://lawn.example");
  const { t, videoId, read, patch } = await seedUpload();
  const agent = await t.run(async (ctx) => ({
    connectionId: await ctx.db.insert("agentConnections", {
      userId: "owner",
      userName: "Owner",
      userEmail: "owner@example.com",
      name: "CLI",
      access: "full",
      accessHash: "hash",
      accessExpiresAt: Date.now() + 60_000,
      expiresAt: Date.now() + 60_000,
    }),
    access: "full" as const,
    source: "cli" as const,
  }));
  const complete = () =>
    t.action(
      async (ctx) => await runAgentCommand(ctx, agent, "upload-complete", { video: videoId }),
    );

  for (const status of ["processing", "processing", "ready"] as const) {
    if (status === "ready") await patch({ status });
    expect(await complete()).toMatchObject({ ok: true, value: { id: videoId, status } });
  }
  expect(createMuxAsset).toHaveBeenCalledOnce();

  await patch({ status: "processing", muxAssetId: undefined, uploadUpdatedAt: 1 });
  expect(await complete()).toMatchObject({ ok: true });
  expect(await read()).toMatchObject({ status: "processing", muxAssetId: "asset" });
  vi.unstubAllEnvs();
});

test("a cancel sent before the upload started cannot remove a later upload", async () => {
  const { t, videoId, read, patch } = await seedUpload();
  await t.mutation(internal.videos.finalizeAbandonedUpload, {
    videoId,
    s3Key: null,
    uploadError: "Upload cancelled.",
  });
  expect((await read())?.s3Key).toBe("videos/cut.mp4");

  await patch({ status: "processing", uploadUpdatedAt: Date.now() });
  await t.mutation(internal.videos.finalizeAbandonedUpload, {
    videoId,
    s3Key: null,
    uploadError: "Upload cancelled.",
  });
  expect(await read()).toMatchObject({ status: "processing", s3Key: "videos/cut.mp4" });
});

test("a small file that is already stored is not uploaded again", async () => {
  const { t, videoId } = await seedUpload();
  const upload = await t.action(api.videoActions.initiateVideoUpload, {
    videoId,
    filename: "cut.mp4",
    fileSize: FILE_SIZE,
    contentType: "video/mp4",
  });
  expect(upload).toEqual({ strategy: "already_uploaded", key: "videos/cut.mp4" });
});

test("a failed video counts towards storage while its file is kept", async () => {
  const { read, patch } = await seedUpload("failed");
  expect(getVideoStorageBytes((await read())!)).toBe(FILE_SIZE);
  await patch({ s3Key: undefined });
  expect(getVideoStorageBytes((await read())!)).toBe(0);
});

test("a new upload cannot replace a file that is already stored", async () => {
  const { t, videoId, read, patch } = await seedUpload("failed");
  const start = (fileSize: number) =>
    t.action(api.videoActions.initiateVideoUpload, {
      videoId,
      fileSize,
      filename: "cut.mp4",
      contentType: "video/mp4",
    });
  await expect(start(FILE_SIZE + 1)).rejects.toThrow(ConvexError);
  await expect(
    t.action(api.videoActions.getUploadUrl, {
      videoId,
      fileSize: FILE_SIZE,
      filename: "cut.mp4",
      contentType: "video/mp4",
    }),
  ).rejects.toThrow(ConvexError);
  await patch({ status: "uploading" });
  await expect(start(FILE_SIZE + 1)).rejects.toThrow(ConvexError);
  expect((await read())?.s3Key).toBe("videos/cut.mp4");

  storedBytes = null;
  expect(await start(FILE_SIZE + 1)).toMatchObject({ strategy: "single" });
});

test("a complete file is kept when its size is not what the client declared", async () => {
  storedBytes = FILE_SIZE + 1;
  const { t, videoId, read } = await seedUpload();
  await t.action(api.videoActions.markUploadFailed, { videoId });
  expect(await read()).toMatchObject({ status: "failed", s3Key: "videos/cut.mp4" });
});

test("the stale sweep leaves an upload alone that finishes while it runs", async () => {
  const { t, videoId, read, patch } = await seedUpload();
  await patch({ ...MULTIPART, uploadUpdatedAt: 1 });
  storedBytes = null;
  duringStorageCall("HeadObjectCommand", async () => {
    storedBytes = FILE_SIZE;
    await t.action(api.videoActions.completeMultipartUpload, { videoId, parts: PARTS });
    throw Object.assign(new Error("missing"), { name: "NotFound" });
  });
  await t.action(internal.videoActions.sweepStaleUploads, {});
  expect(await read()).toMatchObject({ status: "uploading", s3Key: "videos/cut.mp4" });
});

test("a retry ignores the webhook of the asset it replaced", async () => {
  const { t, videoId, read } = await seedUpload("processing");
  const now = Date.now();
  const report = (muxAssetId: string, createdAt: number) =>
    t.mutation(internal.videos.setMuxAssetReference, { videoId, muxAssetId, createdAt });
  await t.run((ctx) => ctx.db.patch(videoId, { uploadUpdatedAt: now }));
  expect(await report("old", now - 60_000)).toBe(false);
  expect(await report("new", now)).toBe(true);
  expect((await read())?.muxAssetId).toBe("new");

  // The last step of an upload that started before a deploy must not touch the attempt.
  await t.run((ctx) => ctx.db.patch(videoId, { muxAssetId: undefined }));
  await t.mutation(internal.videos.clearMultipartUploadId, { videoId });
  expect((await read())?.uploadUpdatedAt).toBe(now);
});

test("a multipart upload that completes meanwhile is not replaced or given up", async () => {
  for (const act of ["initiateVideoUpload", "markUploadFailed"] as const) {
    storedBytes = null;
    const { t, videoId, read, patch } = await seedUpload();
    await patch(MULTIPART);
    // Another client completes the upload right after storage said there is no file yet.
    duringStorageCall("HeadObjectCommand", async () => {
      storedBytes = FILE_SIZE;
      await t.action(api.videoActions.completeMultipartUpload, { videoId, parts: PARTS });
      throw Object.assign(new Error("missing"), { name: "NotFound" });
    });
    await (act === "markUploadFailed"
      ? t.action(api.videoActions.markUploadFailed, { videoId })
      : expect(
          t.action(api.videoActions.initiateVideoUpload, {
            videoId,
            fileSize: FILE_SIZE + 1,
            filename: "cut.mp4",
            contentType: "video/mp4",
          }),
        ).rejects.toThrow(ConvexError));
    expect(await read()).toMatchObject({ status: "uploading", s3Key: "videos/cut.mp4" });
  }
});

test("the original cannot be downloaded before the server has accepted it", async () => {
  storedBytes = 50 * FILE_SIZE;
  storageLimit = 10 * FILE_SIZE;
  const { t, videoId } = await seedUpload("failed");
  const download = () => t.action(api.videoActions.getOriginalPlaybackUrl, { videoId });
  duringStorageCall("HeadObjectCommand", async () => {
    await expect(download()).rejects.toThrow();
  });
  await expect(t.action(api.videoActions.markUploadComplete, { videoId })).rejects.toThrow(
    "Storage limit reached.",
  );

  storageLimit = Infinity;
  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect((await download()).url).toBeTruthy();
});

test("a file smaller than declared is checked at its real size", async () => {
  storedBytes = FILE_SIZE / 2;
  storageLimit = FILE_SIZE - 1;
  const { t, videoId, read } = await seedUpload();
  await t.action(api.videoActions.markUploadComplete, { videoId });
  expect(await read()).toMatchObject({ status: "processing", fileSize: storedBytes });
});
