import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { z } from "zod";
import { components, internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { runAgentCommand, type Agent } from "./agentCommands";
import { configuredSiteOrigin } from "./deployment";
import { generateSecret, hashSecret, SECRET_PATTERN } from "./security";

// The CLI's front door: POST /api/agents/v1/<command>, plus the login and poll
// endpoints that mint its connection. Routes are wired in convex/http.ts.
//
// Every request is authenticated here, once, from its bearer token. From then
// on only the verified connection id travels, and each function that acts on
// it re-reads the connection from the database.

const MAX_BODY_BYTES = 1024 * 1024;
const LOGIN_POLL_INTERVAL_SECONDS = 3;
const LOGIN_EXPIRES_IN_SECONDS = 600;

// These endpoints are anonymous by nature. Each is capped per caller and as a
// whole. The caller key is the proxy-reported address: good enough to stop one
// noisy client, and the overall cap holds when someone lies about it.
export const agentRateLimiter = new RateLimiter(components.rateLimiter, {
  agentLogin: { kind: "fixed window", rate: 600, period: MINUTE },
  agentLoginByCaller: { kind: "fixed window", rate: 20, period: MINUTE },
  agentPoll: { kind: "fixed window", rate: 12_000, period: MINUTE, shards: 8 },
  agentPollByCaller: { kind: "fixed window", rate: 240, period: MINUTE },
  oauthRegister: { kind: "fixed window", rate: 300, period: MINUTE },
  oauthRegisterByCaller: { kind: "fixed window", rate: 10, period: MINUTE },
  oauthAuthorize: { kind: "fixed window", rate: 1200, period: MINUTE },
  oauthAuthorizeByCaller: { kind: "fixed window", rate: 40, period: MINUTE },
});

type AnonymousEndpoint = "agentLogin" | "agentPoll" | "oauthRegister" | "oauthAuthorize";

/** False when this caller, or the endpoint as a whole, is over its limit. */
export async function withinRateLimit(ctx: ActionCtx, request: Request, name: AnonymousEndpoint) {
  const caller = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
  const byCaller = await agentRateLimiter.limit(ctx, `${name}ByCaller`, { key: caller });
  if (!byCaller.ok) return false;
  return (await agentRateLimiter.limit(ctx, name)).ok;
}

const NOT_CONFIGURED = "Agent access is not set up on this deployment yet.";

export const noStore = { "cache-control": "no-store" };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...noStore, ...headers } });
}

export const errorResponse = (status: number, message: string) => json({ error: message }, status);

export function tooManyRequests() {
  return json({ error: "Too many requests. Wait a minute and try again." }, 429, {
    "retry-after": "60",
  });
}

/** Parses a small JSON body. Null when it is missing, too large or not JSON. */
export async function readJson(request: Request): Promise<unknown> {
  const text = await readText(request);
  if (text === null) return null;
  if (text === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

// Convex puts no cap on a request body, and an HTTP action has 64 MiB of
// memory. So the body is read as a stream and dropped as soon as it passes the
// limit, whether or not the caller declared its length.
export async function readText(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The entry-point check: resolves the bearer token to a live connection.
 * Null for a missing, malformed, expired or revoked token.
 */
export async function authenticateAgent(ctx: ActionCtx, request: Request): Promise<Agent | null> {
  const token = request.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
  if (!token) return null;
  return await ctx.runMutation(internal.agentAuth.authenticate, {
    accessHash: await hashSecret(token),
  });
}

const loginInput = z.strictObject({
  name: z.string().trim().max(80).optional(),
  access: z.enum(["full", "read"]).optional(),
});

/** Starts a CLI login. The approval URL goes to the person; the device code stays with the CLI. */
export const login = httpAction(async (ctx, request) => {
  if (!(await withinRateLimit(ctx, request, "agentLogin"))) return tooManyRequests();
  // Without a site URL there is no approval page to send the person to.
  const site = configuredSiteOrigin();
  if (!site) return errorResponse(503, NOT_CONFIGURED);

  const input = loginInput.safeParse(await readJson(request));
  if (!input.success) return errorResponse(400, "Invalid login request.");

  const code = generateSecret();
  const deviceCode = generateSecret();
  await ctx.runMutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    exchangeHash: await hashSecret(deviceCode),
    name: input.data.name || "lawn CLI",
    requestedAccess: input.data.access,
  });

  return json({
    url: `${site}/agents/authorize?code=${code}`,
    deviceCode,
    interval: LOGIN_POLL_INTERVAL_SECONDS,
    expiresIn: LOGIN_EXPIRES_IN_SECONDS,
  });
});

const pollInput = z.strictObject({ deviceCode: z.string().regex(SECRET_PATTERN) });

/** The first poll after approval consumes the request and returns the token, once. */
export const poll = httpAction(async (ctx, request) => {
  if (!(await withinRateLimit(ctx, request, "agentPoll"))) return tooManyRequests();

  const input = pollInput.safeParse(await readJson(request));
  if (!input.success) return errorResponse(400, "Invalid poll request.");

  const token = generateSecret();
  const result = await ctx.runMutation(internal.agentAuth.exchange, {
    exchangeHash: await hashSecret(input.data.deviceCode),
    accessHash: await hashSecret(token),
  });
  return json(
    result.status === "approved"
      ? { status: result.status, token, access: result.access }
      : { status: result.status },
  );
});

const COMMAND_PREFIX = "/api/agents/v1/";

export const command = httpAction(async (ctx, request) => {
  const agent = await authenticateAgent(ctx, request);
  // MCP tokens are for /mcp only, so one leaked credential opens one door.
  if (!agent || agent.source !== "cli") return errorResponse(401, "Run lawn login first.");

  const name = new URL(request.url).pathname.slice(COMMAND_PREFIX.length);
  if (name === "logout") {
    await ctx.runMutation(internal.agentAuth.revokeConnection, {
      connectionId: agent.connectionId,
    });
    return json({ connected: false });
  }

  const input = await readJson(request);
  if (input === null) return errorResponse(400, "Expected a JSON object of arguments.");

  const result = await runAgentCommand(ctx, agent, name, input);
  if (result.ok === false) return errorResponse(result.status, result.message);
  return json(result.value);
});
