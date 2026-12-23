import { useQuery, type ConvexReactClient } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { useMemo } from "react";
import { makeRouteQuerySpec, prewarmSpecs } from "@/lib/convexRouteData";
import { useHeldWhileLoading } from "@/lib/useHeldWhileLoading";

export function getTeamEssentialSpecs(params: { teamSlug: string }) {
  return [
    makeRouteQuerySpec(api.workspace.resolveContext, {
      teamSlug: params.teamSlug,
    }),
  ];
}

export function useTeamData(params: { teamSlug: string }) {
  const context = useQuery(api.workspace.resolveContext, {
    teamSlug: params.teamSlug,
  });
  const teamId = context?.team?._id;
  const projects = useQuery(api.projects.list, teamId ? { teamId } : "skip");
  const billing = useQuery(
    api.billing.getTeamBilling,
    teamId && context.team.role !== "viewer" ? { teamId } : "skip",
  );

  // Switch teams as one unit, holding the previous team briefly so fast switches don't flash.
  const loaded = useMemo(
    () =>
      context === undefined || (teamId && projects === undefined)
        ? undefined
        : { context, projects },
    [context, teamId, projects],
  );
  const { value: held, isHeld } = useHeldWhileLoading(loaded);

  return {
    context: held?.context,
    team: held?.context?.team,
    projects: held?.projects,
    billing: isHeld ? undefined : billing,
    isHeld,
  };
}

export function prewarmTeam(
  convex: ConvexReactClient,
  params: { teamSlug: string; teamId?: Id<"teams"> },
) {
  prewarmSpecs(convex, getTeamEssentialSpecs(params));

  // The team list and breadcrumb already have the authorized ID. Billing also
  // computes storage across every video, so leave that to the mounted page.
  if (params.teamId) {
    prewarmSpecs(convex, [makeRouteQuerySpec(api.projects.list, { teamId: params.teamId })]);
  }
}
