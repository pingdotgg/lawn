/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const send = vi.fn();
const deleteMuxAsset = vi.fn();

vi.mock("./s3", async (original) => ({
  ...(await original<typeof import("./s3")>()),
  getS3Client: () => ({ send }),
}));
vi.mock("./mux", async (original) => ({
  ...(await original<typeof import("./mux")>()),
  deleteMuxAsset,
}));

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset().mockResolvedValue({});
  deleteMuxAsset.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedVideo() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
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
    const videoId = await ctx.db.insert("videos", {
      projectId,
      uploadedByClerkId: "owner",
      uploaderName: "Owner",
      title: "Cut",
      visibility: "public",
      publicId: "public",
      status: "ready",
      workflowStatus: "review",
      s3Key: "videos/cut.mp4",
      muxAssetId: "asset",
    });
    return { projectId, videoId };
  });
  const owner = { subject: "owner", email: "owner@example.com", name: "Owner" };
  return {
    t: t.withIdentity(owner),
    finish: () => t.finishAllScheduledFunctions(vi.runAllTimers),
    ...ids,
  };
}

const deletedKeys = () => send.mock.calls.map(([command]) => command.input.Key);

test("deleting a video deletes its file and its Mux asset", async () => {
  const { t, finish, videoId } = await seedVideo();
  await t.mutation(api.videos.remove, { videoId });
  await finish();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(deleteMuxAsset.mock.calls).toEqual([["asset"]]);
});

test("deleting a folder deletes the media of the videos inside", async () => {
  const { t, finish, projectId } = await seedVideo();
  await t.mutation(api.projects.remove, { projectId });
  await finish();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(deleteMuxAsset.mock.calls).toEqual([["asset"]]);
});

test("a failed media deletion is retried", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  deleteMuxAsset.mockRejectedValueOnce(new Error("Mux is down"));
  const { t, finish, videoId } = await seedVideo();
  await t.mutation(api.videos.remove, { videoId });
  await finish();
  expect(deleteMuxAsset).toHaveBeenCalledTimes(2);
});
