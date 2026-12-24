import { expect, test } from "vitest";
import { api } from "./_generated/api";
import { createTest, OWNER, seedTeam } from "./test.setup";

test("team owners can invite new members and identify existing members", async () => {
  const t = createTest();
  const { teamId } = await t.run((ctx) => seedTeam(ctx, "owner"));
  const owner = t.withIdentity(OWNER);

  const token = await owner.mutation(api.teams.inviteMember, {
    teamId,
    email: "invitee@example.com",
    role: "member",
  });

  expect(token).toMatch(/^[A-Za-z0-9]{32}$/);
  expect(await owner.query(api.teams.getInvites, { teamId })).toMatchObject([
    {
      email: "invitee@example.com",
      invitedByName: "Owner",
      role: "member",
      token,
    },
  ]);

  await expect(
    owner.mutation(api.teams.inviteMember, {
      teamId,
      email: " OWNER@example.com ",
      role: "member",
    }),
  ).rejects.toMatchObject({
    data: "This person is already a member of this team.",
  });
});
