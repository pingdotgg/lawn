import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { components } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";

export type TeamPlan = "basic" | "pro";

const GIBIBYTE = 1024 ** 3;

export const TEAM_PLAN_MONTHLY_PRICE_USD: Record<TeamPlan, number> = {
  basic: 5,
  pro: 25,
};

export const TEAM_PLAN_STORAGE_LIMIT_BYTES: Record<TeamPlan, number> = {
  basic: 100 * GIBIBYTE,
  pro: 1024 * GIBIBYTE,
};

function hasText(value: string | undefined | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function resolvePlanFromStripePriceId(
  stripePriceId: string | undefined | null,
): TeamPlan | null {
  if (!hasText(stripePriceId)) return null;

  const basicPriceId = process.env.STRIPE_PRICE_BASIC_MONTHLY;
  const proPriceId = process.env.STRIPE_PRICE_PRO_MONTHLY;

  if (hasText(basicPriceId) && stripePriceId === basicPriceId) return "basic";
  if (hasText(proPriceId) && stripePriceId === proPriceId) return "pro";
  return null;
}

export function getStripePriceIdForPlan(plan: TeamPlan): string {
  const variableName = plan === "basic" ? "STRIPE_PRICE_BASIC_MONTHLY" : "STRIPE_PRICE_PRO_MONTHLY";
  const value = process.env[variableName];
  if (!hasText(value)) {
    throw new Error(`${variableName} is not configured`);
  }
  return value;
}

export function hasActiveTeamSubscriptionStatus(status: string | undefined | null): boolean {
  return status === "active" || status === "trialing" || status === "past_due";
}

export const DELETE_WITH_SUBSCRIPTION_MESSAGE =
  "Cannot delete a team with a live subscription. Cancel billing first in team settings.";

/**
 * True for any Stripe subscription that is not finished: it is billing now
 * (active, past_due, unpaid), will bill later (trialing, paused), or can still
 * become active (incomplete). A team must never have more than one of these.
 */
export function isLiveStripeSubscriptionStatus(status: string | undefined | null): boolean {
  return typeof status === "string" && status !== "canceled" && status !== "incomplete_expired";
}

type BillingCtx = QueryCtx | MutationCtx;

type StripeSubscriptionRecord = NonNullable<
  FunctionReturnType<typeof components.stripe.public.getSubscription>
>;

/**
 * Picks the subscription that governs a team's access from all of its Stripe
 * component records. A team can accumulate several (for example a canceled
 * subscription followed by a new one), so an active record always wins, with
 * the subscription linked on the team row breaking ties, then the newest.
 * `subscriptions` must be in creation order, as Convex returns them.
 */
export function selectTeamSubscription<
  T extends Pick<StripeSubscriptionRecord, "stripeSubscriptionId" | "status">,
>(subscriptions: readonly T[], linkedStripeSubscriptionId: string | undefined): T | null {
  const newestFirst = [...subscriptions].reverse();
  const isLinked = (subscription: T) =>
    subscription.stripeSubscriptionId === linkedStripeSubscriptionId;
  const isActive = (subscription: T) => hasActiveTeamSubscriptionStatus(subscription.status);

  return (
    newestFirst.find((subscription) => isActive(subscription) && isLinked(subscription)) ??
    newestFirst.find(isActive) ??
    newestFirst.find(isLinked) ??
    newestFirst[0] ??
    null
  );
}

/** Loads the Stripe subscription that governs a team's access, from any Convex function. */
export async function getTeamSubscription(
  ctx: Pick<QueryCtx | ActionCtx, "runQuery">,
  team: { _id: Id<"teams">; stripeSubscriptionId?: string },
) {
  const subscriptions = await ctx.runQuery(components.stripe.public.listSubscriptionsByOrgId, {
    orgId: team._id,
  });
  return selectTeamSubscription(subscriptions, team.stripeSubscriptionId);
}

export async function getTeamSubscriptionState(ctx: BillingCtx, teamId: Id<"teams">) {
  const team = await ctx.db.get(teamId);
  if (!team) {
    throw new Error("Team not found");
  }
  const subscriptions = await ctx.runQuery(components.stripe.public.listSubscriptionsByOrgId, {
    orgId: team._id,
  });
  const subscription = selectTeamSubscription(subscriptions, team.stripeSubscriptionId);

  const subscriptionPlan = resolvePlanFromStripePriceId(subscription?.priceId);
  const plan = subscriptionPlan ?? team.plan;
  const hasActiveSubscription = hasActiveTeamSubscriptionStatus(subscription?.status);
  // More than one means the team is being double billed and needs cleanup.
  const liveSubscriptionCount = subscriptions.filter((candidate) =>
    isLiveStripeSubscriptionStatus(candidate.status),
  ).length;

  return { team, subscription, plan, hasActiveSubscription, liveSubscriptionCount };
}

/** What a video counts towards its team's storage. A failed video counts while its file is kept. */
export function getVideoStorageBytes(video: Doc<"videos">) {
  if (video.status === "failed" && !video.s3Key) return 0;
  if (typeof video.fileSize !== "number" || !Number.isFinite(video.fileSize)) return 0;
  return Math.max(0, video.fileSize);
}

export async function getTeamStorageUsedBytes(ctx: BillingCtx, teamId: Id<"teams">) {
  const projects = await ctx.db
    .query("projects")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect();

  const videosByProject = await Promise.all(
    projects.map((project) =>
      ctx.db
        .query("videos")
        .withIndex("by_project", (q) => q.eq("projectId", project._id))
        .collect(),
    ),
  );

  let total = 0;
  for (const videos of videosByProject) {
    for (const video of videos) {
      total += getVideoStorageBytes(video);
    }
  }

  return total;
}

export async function assertTeamHasActiveSubscription(ctx: BillingCtx, teamId: Id<"teams">) {
  const state = await getTeamSubscriptionState(ctx, teamId);
  if (!state.hasActiveSubscription) {
    throw new ConvexError("An active Basic or Pro subscription is required.");
  }
  return state;
}

export async function assertTeamCanStoreBytes(
  ctx: BillingCtx,
  teamId: Id<"teams">,
  incomingBytes: number,
) {
  const [state, storageUsedBytes] = await Promise.all([
    assertTeamHasActiveSubscription(ctx, teamId),
    getTeamStorageUsedBytes(ctx, teamId),
  ]);
  const storageLimitBytes = TEAM_PLAN_STORAGE_LIMIT_BYTES[state.plan];
  const requestedBytes = Number.isFinite(incomingBytes) ? Math.max(0, incomingBytes) : 0;

  if (storageUsedBytes + requestedBytes > storageLimitBytes) {
    throw new ConvexError(
      state.plan === "pro"
        ? "Storage limit reached for the pro plan. Delete old videos or versions to free up space."
        : "Storage limit reached for the basic plan. Upgrade to continue uploading.",
    );
  }

  return {
    ...state,
    storageUsedBytes,
    storageLimitBytes,
  };
}
