/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const FILE_SIZE = 1_000;
const send = vi.fn();
const createMuxAsset = vi.fn();

vi.mock("./s3", async (original) => ({
  ...(await original<typeof import("./s3")>()),
  getS3Client: () => ({ send, config: {} }),
}));
vi.mock("./mux", async (original) => ({
  ...(await original<typeof import("./mux")>()),
  createMuxAssetFromInputUrl: createMuxAsset,
}));
vi.mock("./billingHelpers", async (original) => ({
  ...(await original<typeof import("./billingHelpers")>()),
  assertTeamCanStoreBytes: async () => {},
  assertTeamHasActiveSubscription: async () => {},
}));
vi.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: async () => "https://storage.example/file",
}));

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
  createMuxAsset.mockReset().mockResolvedValue({ id: "asset" });
  send.mockReset().mockImplementation(async (command) => {
    if (command.constructor.name !== "HeadObjectCommand") return {};
    if (storedBytes === null) throw Object.assign(new Error("missing"), { name: "NotFound" });
    return { ContentLength: storedBytes, ContentType: "video/mp4" };
  });
});

async function seedUpload(status: "uploading" | "processing" | "ready" = "uploading") {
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
  const { t, videoId, read } = await seedUpload();
  await t.action(api.videoActions.markUploadFailed, { videoId });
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
