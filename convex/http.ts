import { registerRoutes } from "@convex-dev/stripe";
import { httpRouter } from "convex/server";
import { httpAction, type ActionCtx } from "./_generated/server";
import type Stripe from "stripe";
import { components, internal } from "./_generated/api";
import * as agentHttp from "./agentHttp";
import { mcp } from "./agentMcp";
import * as agentOAuth from "./agentOAuth";

const http = httpRouter();

async function syncSubscription(
  ctx: Pick<ActionCtx, "runMutation">,
  event: { data: { object: Stripe.Subscription } },
) {
  const subscription = event.data.object;
  await ctx.runMutation(internal.billing.syncTeamSubscriptionFromWebhook, {
    orgId: subscription.metadata.orgId,
    stripeCustomerId: typeof subscription.customer === "string" ? subscription.customer : undefined,
    stripeSubscriptionId: subscription.id,
    stripePriceId: subscription.items.data[0]?.price.id,
    status: subscription.status,
  });
}

registerRoutes(http, components.stripe, {
  webhookPath: "/stripe/webhook",
  events: {
    "customer.subscription.created": syncSubscription,
    "customer.subscription.updated": syncSubscription,
    "customer.subscription.deleted": syncSubscription,
  },
});

http.route({
  path: "/webhooks/mux",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    const signature = request.headers.get("mux-signature") ?? undefined;

    const result = await ctx.runAction(internal.muxActions.processWebhook, {
      rawBody,
      signature,
    });

    return new Response(result.message, { status: result.status });
  }),
});

http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => {
    return new Response("OK", { status: 200 });
  }),
});

// Agents: the lawn CLI. See docs/agents.md.
http.route({ path: "/api/agents/v1/login", method: "POST", handler: agentHttp.login });
http.route({ path: "/api/agents/v1/poll", method: "POST", handler: agentHttp.poll });
http.route({ pathPrefix: "/api/agents/v1/", method: "POST", handler: agentHttp.command });

// Agents: the hosted MCP server and its OAuth endpoints.
for (const method of ["POST", "GET", "DELETE", "OPTIONS"] as const) {
  http.route({ path: "/mcp", method, handler: mcp });
}
for (const [method, path, handler] of [
  ["GET", "/.well-known/oauth-protected-resource", agentOAuth.protectedResourceMetadata],
  ["GET", "/.well-known/oauth-protected-resource/mcp", agentOAuth.protectedResourceMetadata],
  ["GET", "/.well-known/oauth-authorization-server", agentOAuth.authorizationServerMetadata],
  ["POST", "/oauth/register", agentOAuth.register],
  ["POST", "/oauth/token", agentOAuth.token],
  ["POST", "/oauth/revoke", agentOAuth.revoke],
] as const) {
  http.route({ path, method, handler });
  http.route({ path, method: "OPTIONS", handler: agentOAuth.preflight });
}
http.route({ path: "/oauth/authorize", method: "GET", handler: agentOAuth.authorize });

export default http;
