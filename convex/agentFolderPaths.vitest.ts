/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import type { Id } from "./_generated/dataModel";
import { resolveFolder, type Agent } from "./agentCommands";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

// Two teams with a folder of the same name. `agent` is in both, `solo` in one.
async function seed() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const team = async (slug: string, members: string[]) => {
      const teamId = await ctx.db.insert("teams", {
        name: slug,
        slug,
        ownerClerkId: "owner",
        plan: "basic",
      });
      for (const userClerkId of members) {
        await ctx.db.insert("teamMembers", {
          teamId,
          userClerkId,
          userEmail: `${userClerkId}@example.com`,
          userName: userClerkId,
          role: "member",
        });
      }
      return teamId;
    };
    const garden = await team("garden", ["both", "solo"]);
    const orchard = await team("orchard", ["both"]);
    const folder = (teamId: Id<"teams">, name: string, parentId?: Id<"projects">) =>
      ctx.db.insert("projects", { teamId, name, parentId });

    const campaigns = await folder(garden, "Campaigns");
    const connect = (userId: string) =>
      ctx.db.insert("agentConnections", {
        name: "test",
        userId,
        userName: userId,
        userEmail: `${userId}@example.com`,
        access: "full",
        accessHash: userId,
        accessExpiresAt: Date.now() + 60_000,
        expiresAt: Date.now() + 60_000,
      });
    return {
      campaigns,
      spring: await folder(garden, "Spring", campaigns),
      slashed: await folder(garden, "Audio/Video", campaigns),
      twins: [await folder(garden, "Twin"), await folder(garden, "Twin")],
      orchardCampaigns: await folder(orchard, "Campaigns"),
      both: await connect("both"),
      solo: await connect("solo"),
    };
  });

  const resolve = (who: "both" | "solo", folder: string, team?: string) => {
    const agent: Agent = { connectionId: ids[who], access: "full", source: "cli" };
    return t.action((ctx) => resolveFolder(ctx, agent, folder, team));
  };
  return { ...ids, resolve };
}

test("a folder path resolves however it is spaced, including names with a slash", async () => {
  const { resolve, campaigns, spring, slashed } = await seed();
  expect(await resolve("solo", "Campaigns")).toBe(campaigns);
  expect(await resolve("solo", "Campaigns/Spring")).toBe(spring);
  expect(await resolve("solo", "/Campaigns / Spring/")).toBe(spring);
  expect(await resolve("solo", "Campaigns/Audio/Video")).toBe(slashed);
});

test("an id or dashboard URL resolves without naming a team", async () => {
  const { resolve, spring } = await seed();
  expect(await resolve("both", spring)).toBe(spring);
  expect(await resolve("both", `https://lawn.video/dashboard/garden/${spring}`)).toBe(spring);
});

test("a path never guesses between folders or teams", async () => {
  const { resolve, campaigns, orchardCampaigns, twins } = await seed();
  await expect(resolve("both", "Campaigns")).rejects.toThrow("several teams");
  expect(await resolve("both", "Campaigns", "garden")).toBe(campaigns);
  expect(await resolve("both", "Campaigns", "orchard")).toBe(orchardCampaigns);
  await expect(resolve("solo", "Twin")).rejects.toThrow(twins.join(", "));
  await expect(resolve("both", campaigns, "orchard")).rejects.toThrow("another team: garden");
});

test("a missing, partial or foreign folder is refused", async () => {
  const { resolve, orchardCampaigns } = await seed();
  await expect(resolve("solo", "Spring")).rejects.toThrow('No folder "Spring" in team garden');
  await expect(resolve("solo", "campaigns/spring")).rejects.toThrow("match names exactly");
  await expect(resolve("solo", " / ")).rejects.toThrow("Name a folder");
  await expect(resolve("solo", orchardCampaigns)).rejects.toThrow("No folder");
  // Shaped like a real id, so it is never tried as a path.
  await expect(resolve("both", "jx7000000000000000000000000000zz")).rejects.toThrow(
    "Folder not found",
  );
  await expect(resolve("solo", "Campaigns", "orchard")).rejects.toThrow("No team by that name");
});
