import { StripeSubscriptions } from "@convex-dev/stripe";
import { v } from "convex/values";
import Stripe from "stripe";
import { api, components, internal } from "./_generated/api";
import { action, query } from "./_generated/server";
import { internalMutation } from "./functions";
import { getIdentity, requireTeamAccess } from "./auth";
import {
  DELETE_WITH_SUBSCRIPTION_MESSAGE,
  getStripePriceIdForPlan,
  getTeamStorageUsedBytes,
  getTeamSubscription,
  getTeamSubscriptionState,
  hasActiveTeamSubscriptionStatus,
  isLiveStripeSubscriptionStatus,
  normalizeStoredTeamPlan,
  resolvePlanFromStripePriceId,
  selectTeamSubscription,
  TEAM_PLAN_MONTHLY_PRICE_USD,
  TEAM_PLAN_STORAGE_LIMIT_BYTES,
  type TeamPlan,
} from "./billingHelpers";

const stripeClient = new StripeSubscriptions(components.stripe, {});
const stripe = new Stripe(stripeClient.apiKey);
const TEAM_TRIAL_DAYS = 7;
const PLAN_RANK = {
  basic: 0,
  pro: 1,
} as const satisfies Record<TeamPlan, number>;

const teamPlanValidator = v.union(v.literal("basic"), v.literal("pro"));
const teamRoleValidator = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("member"),
  v.literal("viewer"),
);

function getSubscriptionSyncData(
  subscription: Stripe.Subscription,
  fallback?: {
    currentPeriodEnd: number;
    priceId: string;
  },
) {
  const item = subscription.items.data[0];
  const stripeCustomerId =
    typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;

  if (!item && !fallback) {
    throw new Error("Subscription has no items.");
  }

  return {
    stripeSubscriptionId: subscription.id,
    stripeCustomerId,
    status: subscription.status,
    currentPeriodEnd: item?.current_period_end ?? fallback!.currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancel_at_period_end ?? false,
    cancelAt: subscription.cancel_at ?? undefined,
    quantity: item?.quantity ?? 1,
    priceId: item?.price.id ?? fallback!.priceId,
    metadata: subscription.metadata ?? {},
  };
}

/** Every subscription on a Stripe customer, newest first, across all pages. */
async function listStripeCustomerSubscriptions(stripeCustomerId: string) {
  const subscriptions: Stripe.Subscription[] = [];
  for await (const subscription of stripe.subscriptions.list({
    customer: stripeCustomerId,
    status: "all",
    limit: 100,
  })) {
    subscriptions.push(subscription);
  }
  return subscriptions;
}

/**
 * Guards actions that require a team to have no billing (starting checkout,
 * deleting the team). First expires the customer's open checkout sessions so
 * an older checkout tab cannot complete into a second subscription. Then asks
 * Stripe directly, because the webhook-synced copy in Convex can lag, and
 * throws `liveSubscriptionMessage` if any subscription is still live. Returns
 * every subscription the customer has ever had.
 */
async function assertNoLiveStripeBilling(
  stripeCustomerId: string,
  liveSubscriptionMessage: string,
) {
  // Read every page before expiring, so expiring cannot shift the pagination.
  const openSessionIds: string[] = [];
  for await (const session of stripe.checkout.sessions.list({
    customer: stripeCustomerId,
    status: "open",
    limit: 100,
  })) {
    openSessionIds.push(session.id);
  }
  // Expiring fails if a session completed after the list, which correctly
  // aborts instead of creating a second subscription.
  await Promise.all(openSessionIds.map((id) => stripe.checkout.sessions.expire(id)));

  // Listed only after expiring, so a session that completed before the expire
  // shows up here as a live subscription.
  const subscriptions = await listStripeCustomerSubscriptions(stripeCustomerId);

  if (subscriptions.some((subscription) => isLiveStripeSubscriptionStatus(subscription.status))) {
    throw new Error(liveSubscriptionMessage);
  }

  return subscriptions;
}

export const createSubscriptionCheckout = action({
  args: {
    teamId: v.id("teams"),
    plan: teamPlanValidator,
    successUrl: v.string(),
    cancelUrl: v.string(),
  },
  returns: v.object({
    sessionId: v.string(),
    url: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args): Promise<{ sessionId: string; url: string | null }> => {
    const identity = await getIdentity(ctx);
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });

    if (!team) {
      throw new Error("Team not found");
    }

    if (team.role !== "owner") {
      throw new Error("Only team owners can manage billing.");
    }

    const existingSubscription = await getTeamSubscription(ctx, team);

    if (existingSubscription && hasActiveTeamSubscriptionStatus(existingSubscription.status)) {
      throw new Error(
        "This team already has an active subscription. Use the billing portal to manage it.",
      );
    }

    let stripeCustomerId: string | undefined =
      team.stripeCustomerId ?? existingSubscription?.stripeCustomerId;

    if (!stripeCustomerId) {
      const userEmail =
        typeof identity.email === "string" && identity.email.length > 0
          ? identity.email
          : undefined;
      const customer = await stripeClient.createCustomer(ctx, {
        email: userEmail,
        name: team.name,
        metadata: {
          orgId: team._id,
          userId: identity.subject,
          teamSlug: team.slug,
        },
        idempotencyKey: team._id,
      });
      stripeCustomerId = customer.customerId;

      await ctx.runMutation(internal.teams.linkStripeCustomer, {
        teamId: team._id,
        stripeCustomerId,
      });
    }

    const stripePriceId = getStripePriceIdForPlan(args.plan);

    const pastSubscriptions = await assertNoLiveStripeBilling(
      stripeCustomerId,
      "This team already has a subscription. Use Manage subscription to change or cancel it.",
    );

    const shouldStartTrial =
      pastSubscriptions.length === 0 && !existingSubscription && !team.stripeSubscriptionId;

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: "subscription",
      customer: stripeCustomerId,
      line_items: [{ price: stripePriceId, quantity: 1 }],
      success_url: args.successUrl,
      cancel_url: args.cancelUrl,
      metadata: {
        orgId: team._id,
        plan: args.plan,
      },
      subscription_data: {
        metadata: {
          orgId: team._id,
          userId: identity.subject,
          plan: args.plan,
          teamSlug: team.slug,
        },
        ...(shouldStartTrial ? { trial_period_days: TEAM_TRIAL_DAYS } : {}),
      },
    };

    const session = await stripe.checkout.sessions.create(sessionParams);
    return {
      sessionId: session.id,
      url: session.url,
    };
  },
});

/**
 * Deletes a team and everything in it. Checks Stripe first, since deleting the
 * team removes the only in-app way to cancel its billing, and expires any open
 * checkout so it cannot start a subscription for a team that no longer exists.
 */
export const deleteTeam = action({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });
    if (!team) throw new Error("Team not found");
    if (team.role !== "owner") throw new Error("Only team owners can delete a team.");

    if (team.stripeCustomerId) {
      await assertNoLiveStripeBilling(team.stripeCustomerId, DELETE_WITH_SUBSCRIPTION_MESSAGE);
    }

    await ctx.runMutation(internal.teams.deleteTeamData, { teamId: args.teamId });
    return null;
  },
});

export const reconcileTeamSubscription = action({
  args: {
    teamId: v.id("teams"),
  },
  returns: v.object({
    status: v.union(v.literal("synced"), v.literal("no_customer"), v.literal("not_found")),
  }),
  handler: async (ctx, args) => {
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });

    if (!team) {
      throw new Error("Team not found");
    }

    if (team.role !== "owner") {
      throw new Error("Only team owners can manage billing.");
    }

    if (!team.stripeCustomerId) {
      return { status: "no_customer" as const };
    }

    const teamSubscriptions = (await listStripeCustomerSubscriptions(team.stripeCustomerId))
      .filter((subscription) => subscription.metadata.orgId === team._id)
      .sort((a, b) => a.created - b.created);
    const subscription = selectTeamSubscription(
      teamSubscriptions.map((candidate) => ({
        stripeSubscriptionId: candidate.id,
        status: candidate.status,
        subscription: candidate,
      })),
      team.stripeSubscriptionId,
    )?.subscription;

    if (!subscription) {
      return { status: "not_found" as const };
    }

    // Sync every subscription, not just the governing one, so a duplicate
    // that missed its webhook still shows up in the billing warning.
    for (const candidate of teamSubscriptions) {
      const syncData = getSubscriptionSyncData(candidate);
      const existingSubscription = await ctx.runQuery(components.stripe.public.getSubscription, {
        stripeSubscriptionId: candidate.id,
      });

      if (existingSubscription) {
        await ctx.runMutation(components.stripe.private.handleSubscriptionUpdated, {
          stripeSubscriptionId: syncData.stripeSubscriptionId,
          status: syncData.status,
          currentPeriodEnd: syncData.currentPeriodEnd,
          cancelAtPeriodEnd: syncData.cancelAtPeriodEnd,
          cancelAt: syncData.cancelAt,
          quantity: syncData.quantity,
          priceId: syncData.priceId,
          metadata: syncData.metadata,
        });
      } else {
        await ctx.runMutation(components.stripe.private.handleSubscriptionCreated, syncData);
      }
    }

    const syncData = getSubscriptionSyncData(subscription);
    await ctx.runMutation(internal.billing.syncTeamSubscriptionFromWebhook, {
      orgId: team._id,
      stripeCustomerId: syncData.stripeCustomerId,
      stripeSubscriptionId: syncData.stripeSubscriptionId,
      stripePriceId: syncData.priceId,
      status: syncData.status,
    });

    return { status: "synced" as const };
  },
});

export const createCustomerPortalSession = action({
  args: {
    teamId: v.id("teams"),
    returnUrl: v.string(),
  },
  returns: v.object({
    url: v.string(),
  }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });

    if (!team) {
      throw new Error("Team not found");
    }

    if (team.role !== "owner") {
      throw new Error("Only team owners can manage billing.");
    }

    const existingSubscription = await getTeamSubscription(ctx, team);

    const stripeCustomerId = team.stripeCustomerId ?? existingSubscription?.stripeCustomerId;

    if (!stripeCustomerId) {
      throw new Error("No Stripe customer found for this team yet.");
    }

    return await stripeClient.createCustomerPortalSession(ctx, {
      customerId: stripeCustomerId,
      returnUrl: args.returnUrl,
    });
  },
});

export const updateTeamSubscriptionPlan = action({
  args: {
    teamId: v.id("teams"),
    plan: teamPlanValidator,
  },
  returns: v.object({
    plan: teamPlanValidator,
    subscriptionStatus: v.string(),
  }),
  handler: async (ctx, args): Promise<{ plan: TeamPlan; subscriptionStatus: string }> => {
    const team = await ctx.runQuery(api.teams.get, { teamId: args.teamId });

    if (!team) {
      throw new Error("Team not found");
    }

    if (team.role !== "owner") {
      throw new Error("Only team owners can manage billing.");
    }

    const existingSubscription = await getTeamSubscription(ctx, team);

    const stripeSubscriptionId =
      existingSubscription?.stripeSubscriptionId ?? team.stripeSubscriptionId;

    if (!stripeSubscriptionId) {
      throw new Error("No active subscription found for this team.");
    }

    const stripePriceId = getStripePriceIdForPlan(args.plan);
    const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId);

    if (!hasActiveTeamSubscriptionStatus(subscription.status)) {
      throw new Error("Only active subscriptions can be upgraded.");
    }

    const currentItem = subscription.items.data[0];

    if (!currentItem) {
      throw new Error("Subscription has no items.");
    }

    const currentPlan =
      resolvePlanFromStripePriceId(currentItem.price.id) ??
      resolvePlanFromStripePriceId(existingSubscription?.priceId) ??
      normalizeStoredTeamPlan(team.plan);

    if (args.plan === currentPlan) {
      throw new Error(`This team is already on ${args.plan}.`);
    }

    if (PLAN_RANK[args.plan] <= PLAN_RANK[currentPlan]) {
      throw new Error("Use the billing portal to downgrade this subscription.");
    }

    const updatedSubscription = await stripe.subscriptions.update(stripeSubscriptionId, {
      items: [
        {
          id: currentItem.id,
          price: stripePriceId,
          quantity: currentItem.quantity ?? 1,
        },
      ],
      metadata: {
        ...subscription.metadata,
        orgId: team._id,
        plan: args.plan,
        teamSlug: team.slug,
      },
      proration_behavior: "create_prorations",
    });

    const syncData = getSubscriptionSyncData(updatedSubscription, {
      currentPeriodEnd: 0,
      priceId: stripePriceId,
    });

    await ctx.runMutation(components.stripe.private.handleSubscriptionUpdated, {
      stripeSubscriptionId: syncData.stripeSubscriptionId,
      status: syncData.status,
      currentPeriodEnd: syncData.currentPeriodEnd,
      cancelAtPeriodEnd: syncData.cancelAtPeriodEnd,
      cancelAt: syncData.cancelAt,
      quantity: syncData.quantity,
      priceId: syncData.priceId,
      metadata: syncData.metadata,
    });

    await ctx.runMutation(internal.billing.syncTeamSubscriptionFromWebhook, {
      orgId: team._id,
      stripeCustomerId: syncData.stripeCustomerId,
      stripeSubscriptionId: syncData.stripeSubscriptionId,
      stripePriceId: syncData.priceId,
      status: syncData.status,
    });

    return {
      plan: args.plan,
      subscriptionStatus: updatedSubscription.status,
    };
  },
});

export const getTeamBilling = query({
  args: {
    teamId: v.id("teams"),
  },
  returns: v.object({
    plan: teamPlanValidator,
    monthlyPriceUsd: v.number(),
    storageLimitBytes: v.number(),
    storageUsedBytes: v.number(),
    hasActiveSubscription: v.boolean(),
    subscriptionStatus: v.union(v.string(), v.null()),
    stripeCustomerId: v.union(v.string(), v.null()),
    stripeSubscriptionId: v.union(v.string(), v.null()),
    stripePriceId: v.union(v.string(), v.null()),
    currentPeriodEnd: v.union(v.number(), v.null()),
    liveSubscriptionCount: v.number(),
    role: teamRoleValidator,
    canManageBilling: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const { membership } = await requireTeamAccess(ctx, args.teamId);
    const subscriptionState = await getTeamSubscriptionState(ctx, args.teamId);
    const storageUsedBytes = await getTeamStorageUsedBytes(ctx, args.teamId);
    const subscription = subscriptionState.subscription;

    return {
      plan: subscriptionState.plan,
      monthlyPriceUsd: TEAM_PLAN_MONTHLY_PRICE_USD[subscriptionState.plan],
      storageLimitBytes: TEAM_PLAN_STORAGE_LIMIT_BYTES[subscriptionState.plan],
      storageUsedBytes,
      hasActiveSubscription: subscriptionState.hasActiveSubscription,
      subscriptionStatus: subscription?.status ?? subscriptionState.team.billingStatus ?? null,
      stripeCustomerId:
        subscriptionState.team.stripeCustomerId ?? subscription?.stripeCustomerId ?? null,
      stripeSubscriptionId:
        subscription?.stripeSubscriptionId ?? subscriptionState.team.stripeSubscriptionId ?? null,
      stripePriceId: subscription?.priceId ?? subscriptionState.team.stripePriceId ?? null,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      liveSubscriptionCount: subscriptionState.liveSubscriptionCount,
      role: membership.role,
      canManageBilling: membership.role === "owner",
    };
  },
});

export const syncTeamSubscriptionFromWebhook = internalMutation({
  args: {
    orgId: v.optional(v.string()),
    stripeCustomerId: v.optional(v.string()),
    stripeSubscriptionId: v.string(),
    stripePriceId: v.optional(v.string()),
    status: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const normalizedOrgId = args.orgId ? ctx.db.normalizeId("teams", args.orgId) : null;

    let team = normalizedOrgId ? await ctx.db.get(normalizedOrgId) : null;

    if (!team) {
      team = await ctx.db
        .query("teams")
        .withIndex("by_stripe_subscription_id", (q) =>
          q.eq("stripeSubscriptionId", args.stripeSubscriptionId),
        )
        .unique();
    }

    if (!team && args.stripeCustomerId) {
      team = await ctx.db
        .query("teams")
        .withIndex("by_stripe_customer_id", (q) => q.eq("stripeCustomerId", args.stripeCustomerId))
        .unique();
    }

    if (!team) {
      return null;
    }

    const mappedPlan = resolvePlanFromStripePriceId(args.stripePriceId);
    const normalizedStoredPlan = normalizeStoredTeamPlan(team.plan);

    await ctx.db.patch(team._id, {
      plan: mappedPlan ?? normalizedStoredPlan,
      stripeCustomerId: args.stripeCustomerId ?? team.stripeCustomerId,
      stripeSubscriptionId: args.stripeSubscriptionId,
      stripePriceId: args.stripePriceId ?? team.stripePriceId,
      billingStatus: args.status,
    });

    return null;
  },
});
