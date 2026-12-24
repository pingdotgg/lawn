/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

test("a folder can move to a sibling but not into its own subfolder", async () => {
  const t = convexTest(schema, modules).withIdentity({ subject: "owner" });
  const { root, child, grandchild, sibling } = await t.run(async (ctx) => {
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
    const root = await ctx.db.insert("projects", { teamId, name: "Root" });
    const child = await ctx.db.insert("projects", { teamId, name: "Child", parentId: root });
    const grandchild = await ctx.db.insert("projects", {
      teamId,
      name: "Grandchild",
      parentId: child,
    });
    const sibling = await ctx.db.insert("projects", { teamId, name: "Sibling" });
    return { root, child, grandchild, sibling };
  });

  for (const newParentId of [child, grandchild]) {
    await expect(t.mutation(api.projects.move, { projectId: root, newParentId })).rejects.toThrow(
      "Can't move a folder into its own subfolder",
    );
  }

  await t.mutation(api.projects.move, { projectId: root, newParentId: sibling });
  expect(await t.run((ctx) => ctx.db.get(root))).toMatchObject({ parentId: sibling });
});
