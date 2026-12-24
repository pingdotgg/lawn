import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { createTest, seedTeam } from "./test.setup";

test("a folder can move to a sibling but not into its own subfolder", async () => {
  const t = createTest().withIdentity({ subject: "owner" });
  const { root, child, grandchild, sibling } = await t.run(async (ctx) => {
    const { teamId, projectId: root } = await seedTeam(ctx);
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
