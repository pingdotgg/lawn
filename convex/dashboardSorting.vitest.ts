import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { createTest, insertVideo, seedTeam } from "./test.setup";

async function seedDashboardVideos() {
  const t = createTest();
  const seeded = await t.run(async (ctx) => {
    const team = await seedTeam(ctx);
    const insert = (title: string) => insertVideo(ctx, team.projectId, { title, publicId: title });
    const alphaId = await insert("alpha");
    const retiredId = await insert("aardvark retired version");
    const gammaId = await insert("gamma");
    await ctx.db.patch(retiredId, { supersededByVideoId: gammaId });
    const betaId = await insert("beta");
    const beta = await ctx.db.get(betaId);
    return { ...team, alphaId, gammaId, betaId, newestHeadUploadedAt: beta!._creationTime };
  });
  return { t, ...seeded };
}

test("video dashboard sorting defaults to newest heads only", async () => {
  const { t, projectId, alphaId, gammaId, betaId } = await seedDashboardVideos();
  const result = await t.withIdentity({ subject: "owner" }).query(api.videos.list, {
    projectId,
    paginationOpts: { cursor: null, numItems: 10 },
  });

  expect(result.page.map((video) => video._id)).toEqual([betaId, gammaId, alphaId]);
});

test("alphabetical video sorting stays correct across pages and excludes superseded versions", async () => {
  const { t, projectId } = await seedDashboardVideos();
  const authed = t.withIdentity({ subject: "owner" });
  const first = await authed.query(api.videos.list, {
    projectId,
    sort: "alphabetical",
    paginationOpts: { cursor: null, numItems: 2 },
  });
  const second = await authed.query(api.videos.list, {
    projectId,
    sort: "alphabetical",
    paginationOpts: { cursor: first.continueCursor, numItems: 2 },
  });

  expect(first.isDone).toBe(false);
  expect([...first.page, ...second.page].map((video) => video.title)).toEqual([
    "alpha",
    "beta",
    "gamma",
  ]);
});

test("folder recency uses its newest direct video without stored metadata", async () => {
  const { t, teamId, newestHeadUploadedAt } = await seedDashboardVideos();
  const projects = await t.withIdentity({ subject: "owner" }).query(api.projects.list, { teamId });

  expect(projects).toHaveLength(1);
  expect(projects[0].lastUploadedAt).toBe(newestHeadUploadedAt);
});
