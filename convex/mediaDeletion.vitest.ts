import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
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
  vi.useFakeTimers();
  send.mockReset().mockResolvedValue({});
  deleteMuxAsset.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function seedVideo() {
  const t = createTest();
  const ids = await seed(t, { s3Key: "videos/cut.mp4", muxAssetId: "asset" });
  return {
    t: t.withIdentity(OWNER),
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
