import test from "node:test";
import assert from "node:assert/strict";
import { isLiveStripeSubscriptionStatus, selectTeamSubscription } from "@convex/billingHelpers";

const sub = (stripeSubscriptionId: string, status: string) => ({ stripeSubscriptionId, status });

test("an active subscription wins over an older canceled one", () => {
  const subscriptions = [sub("sub_old", "canceled"), sub("sub_new", "active")];

  assert.equal(selectTeamSubscription(subscriptions, "sub_new")?.stripeSubscriptionId, "sub_new");
  // The team row can point at a stale subscription when webhooks arrive out of order.
  assert.equal(selectTeamSubscription(subscriptions, "sub_old")?.stripeSubscriptionId, "sub_new");
  assert.equal(selectTeamSubscription(subscriptions, undefined)?.stripeSubscriptionId, "sub_new");
});

test("the linked subscription breaks ties, then the newest wins", () => {
  const active = [sub("sub_a", "active"), sub("sub_b", "trialing")];
  assert.equal(selectTeamSubscription(active, "sub_a")?.stripeSubscriptionId, "sub_a");
  assert.equal(selectTeamSubscription(active, undefined)?.stripeSubscriptionId, "sub_b");

  const inactive = [sub("sub_a", "canceled"), sub("sub_b", "incomplete_expired")];
  assert.equal(selectTeamSubscription(inactive, "sub_a")?.stripeSubscriptionId, "sub_a");
  assert.equal(selectTeamSubscription(inactive, undefined)?.stripeSubscriptionId, "sub_b");
  assert.equal(selectTeamSubscription([], "sub_a"), null);
});

test("only finished subscriptions stop blocking a new checkout", () => {
  // Unpaid and paused subscriptions can still charge, so they count as live.
  for (const status of ["active", "trialing", "past_due", "unpaid", "paused", "incomplete"]) {
    assert.equal(isLiveStripeSubscriptionStatus(status), true, status);
  }
  for (const status of ["canceled", "incomplete_expired", undefined]) {
    assert.equal(isLiveStripeSubscriptionStatus(status), false, String(status));
  }
});
