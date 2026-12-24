/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const MINUTE = 60 * 1000;
const DAY_MINUTES = 24 * 60;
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
  send.mockReset().mockResolvedValue({});
  deleteMuxAsset.mockReset().mockResolvedValue(undefined);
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
    sweep: () => t.action(internal.videoActions.sweepMediaDeletions, {}),
    queued: () => t.run((ctx) => ctx.db.query("mediaDeletions").collect()),
    ...ids,
  };
}

const deletedKeys = () => send.mock.calls.map(([command]) => command.input.Key);

test("deleting a video deletes its file and its Mux asset", async () => {
  const { t, sweep, queued, videoId } = await seedVideo();
  await t.mutation(api.videos.remove, { videoId });
  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(deleteMuxAsset.mock.calls).toEqual([["asset"]]);
  expect(await queued()).toEqual([]);
});

test("deleting a folder deletes the media of the videos inside", async () => {
  vi.useFakeTimers();
  const { t, sweep, projectId } = await seedVideo();
  await t.mutation(api.projects.remove, { projectId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(deleteMuxAsset.mock.calls).toEqual([["asset"]]);
});

test("media that fails to delete is tried again, less and less often", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  deleteMuxAsset.mockRejectedValue(new Error("Mux is down"));
  const { t, sweep, queued, videoId } = await seedVideo();
  await t.mutation(api.videos.remove, { videoId });

  // One sweep a minute for two days.
  for (let minute = 0; minute < 2 * DAY_MINUTES; minute++) {
    await sweep();
    vi.setSystemTime(Date.now() + MINUTE);
  }
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(deleteMuxAsset.mock.calls.length).toBeGreaterThan(5);
  expect(deleteMuxAsset.mock.calls.length).toBeLessThan(15);

  deleteMuxAsset.mockResolvedValue(undefined);
  vi.setSystemTime(Date.now() + DAY_MINUTES * MINUTE);
  await sweep();
  expect(await queued()).toEqual([]);
  log.mockRestore();
  vi.useRealTimers();
});

test("a file that lands after its video was deleted is deleted a day later", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { t, sweep, queued, videoId } = await seedVideo();
  await t.run((ctx) => ctx.db.patch(videoId, { status: "uploading", muxAssetId: undefined }));
  await t.mutation(api.videos.remove, { videoId });
  await sweep();
  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);

  vi.setSystemTime(Date.now() + DAY_MINUTES * MINUTE);
  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4", "videos/cut.mp4"]);
  expect(await queued()).toEqual([]);
  vi.useRealTimers();
});
