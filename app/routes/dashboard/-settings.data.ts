import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";

export function useSettingsData(params: { teamSlug: string }) {
  const context = useQuery(api.workspace.resolveContext, {
    teamSlug: params.teamSlug,
  });
  const team = context?.team;
  const members = useQuery(api.teams.getMembers, team ? { teamId: team._id } : "skip");
  const billing = useQuery(api.billing.getTeamBilling, team ? { teamId: team._id } : "skip");

  return { context, team, members, billing };
}
