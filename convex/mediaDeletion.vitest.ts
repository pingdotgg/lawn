import { beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { createTest, OWNER, seedVideo as seed } from "./test.setup";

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

beforeEach(() => {
  send.mockReset().mockResolvedValue({});
  deleteMuxAsset.mockReset().mockResolvedValue(undefined);
});

async function seedVideo() {
  const t = createTest();
  const ids = await seed(t, { s3Key: "videos/cut.mp4", muxAssetId: "asset" });
  return {
    t: t.withIdentity(OWNER),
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

test("media that fails to delete stays queued until it succeeds", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  deleteMuxAsset.mockRejectedValueOnce(new Error("Mux is down"));
  const { t, sweep, queued, videoId } = await seedVideo();
  await t.mutation(api.videos.remove, { videoId });

  await sweep();
  expect(deletedKeys()).toEqual(["videos/cut.mp4"]);
  expect(await queued()).toMatchObject([{ s3Key: "videos/cut.mp4", muxAssetId: "asset" }]);
  await sweep();
  expect(await queued()).toEqual([]);
  log.mockRestore();
});
