import { z } from "zod";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { httpAction, type ActionCtx } from "./_generated/server";
import type { AgentAccess } from "./auth";
import { noStore, readJson, readText, withinRateLimit } from "./agentHttp";
import { agentApiOrigin, configuredSiteOrigin } from "./deployment";
import { generateSecret, hashSecret } from "./security";

// OAuth 2.1 for the hosted MCP server: dynamic client registration, the
// authorization code flow with S256 PKCE, and rotating refresh tokens. lawn is
// its own authorization server. Consent happens on the web app's approval
// page, as the signed-in person. Routes are wired in convex/http.ts.

const ACCESS_TOKEN_LIFETIME_SECONDS = 3600;

const READ_SCOPE = "lawn:read";
const WRITE_SCOPE = "lawn:write";
const SCOPES = [READ_SCOPE, WRITE_SCOPE, "offline_access"];
const AUTH_METHODS = ["none", "client_secret_basic", "client_secret_post"] as const;
const GRANT_TYPES = ["authorization_code", "refresh_token"] as const;

export const grantedScope = (access: AgentAccess) =>
  access === "full" ? `${READ_SCOPE} ${WRITE_SCOPE}` : READ_SCOPE;

// Metadata and token endpoints are called by browsers and servers alike. They
// carry no cookies, so any origin may read them.
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { ...cors, ...noStore, pragma: "no-cache" } });
const oauthError = (error: string, status = 400) => reply({ error }, status);

// With the same headers as every other response here, so a browser client
// sees the 429 itself and not an opaque cross-origin failure.
const tooManyRequests = () =>
  Response.json(
    { error: "temporarily_unavailable" },
    {
      status: 429,
      headers: {
        ...cors,
        ...noStore,
        "retry-after": "60",
        "access-control-expose-headers": "Retry-After",
      },
    },
  );

export const preflight = httpAction(async () => new Response(null, { status: 204, headers: cors }));

const resourceUrl = () => `${agentApiOrigin()}/mcp`;

/** The `WWW-Authenticate` value that tells an MCP client where to sign in. */
export const bearerChallenge = () =>
  `Bearer resource_metadata="${agentApiOrigin()}/.well-known/oauth-protected-resource/mcp", scope="${READ_SCOPE} ${WRITE_SCOPE}"`;

export const protectedResourceMetadata = httpAction(async () =>
  reply({
    resource: resourceUrl(),
    resource_name: "lawn",
    authorization_servers: [agentApiOrigin()],
    scopes_supported: [READ_SCOPE, WRITE_SCOPE],
    bearer_methods_supported: ["header"],
  }),
);

export const authorizationServerMetadata = httpAction(async () => {
  const issuer = agentApiOrigin();
  return reply({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: GRANT_TYPES,
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: AUTH_METHODS,
    revocation_endpoint_auth_methods_supported: AUTH_METHODS,
    scopes_supported: SCOPES,
    authorization_response_iss_parameter_supported: true,
  });
});

const LOOPBACK_HOSTS = ["127.0.0.1", "[::1]", "localhost"];

// HTTPS anywhere, or plain HTTP on loopback for desktop clients. Nothing that
// could smuggle an authorization response parameter of its own.
function validRedirectUri(value: string) {
  if (value.length > 2048 || value.includes("#") || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password) return false;
  if (["code", "state", "error", "iss"].some((key) => url.searchParams.has(key))) return false;
  return (
    url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname))
  );
}

// Exact match, except that a loopback redirect may use any port: desktop
// clients pick a free one each time they sign in (RFC 8252 section 7.3).
function registeredRedirect(registered: string[], requested: string) {
  if (registered.includes(requested)) return true;
  if (!validRedirectUri(requested)) return false;
  const wanted = new URL(requested);
  if (wanted.protocol !== "http:" || !LOOPBACK_HOSTS.includes(wanted.hostname)) return false;
  return registered.some((candidate) => {
    const allowed = new URL(candidate);
    allowed.port = wanted.port;
    return allowed.href === wanted.href;
  });
}

const registration = z.object({
  client_name: z.string().max(120).optional(),
  redirect_uris: z.array(z.string()).min(1).max(12),
  token_endpoint_auth_method: z.enum(AUTH_METHODS).optional(),
  grant_types: z.array(z.enum(GRANT_TYPES)).optional(),
  response_types: z.array(z.literal("code")).optional(),
});

export const register = httpAction(async (ctx, request) => {
  if (!(await withinRateLimit(ctx, "oauthRegister"))) return tooManyRequests();

  const input = registration.safeParse(await readJson(request));
  if (!input.success) return oauthError("invalid_client_metadata");
  const { client_name, redirect_uris, token_endpoint_auth_method } = input.data;
  if (!redirect_uris.every(validRedirectUri)) return oauthError("invalid_redirect_uri");

  // Names are supplied by clients and unverified. The approval page shows the
  // return origin next to them for that reason.
  const name = client_name?.trim() || new URL(redirect_uris[0]).hostname;
  const method = token_endpoint_auth_method ?? "client_secret_basic";
  const secret = method === "none" ? null : generateSecret();
  const clientId = await ctx.runMutation(internal.agentAuth.registerClient, {
    name,
    method,
    redirectUris: redirect_uris,
    ...(secret ? { secretHash: await hashSecret(secret) } : {}),
  });

  return reply(
    {
      client_id: clientId,
      client_name: name,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      redirect_uris,
      token_endpoint_auth_method: method,
      response_types: ["code"],
      grant_types: GRANT_TYPES,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    },
    201,
  );
});

function invalidParams(params: URLSearchParams) {
  if (new Set(params.keys()).size !== [...params.keys()].length) return "invalid_request";
  if (params.has("resource") && params.get("resource") !== resourceUrl()) return "invalid_target";
  const scopes = params.get("scope")?.split(" ").filter(Boolean) ?? [];
  if (scopes.some((scope) => !SCOPES.includes(scope))) return "invalid_scope";
  return null;
}

function redirectTo(location: string) {
  return new Response(null, {
    status: 303,
    headers: { location, "referrer-policy": "no-referrer", ...noStore },
  });
}

function callbackUrl(redirectUri: string, state: string, error: string) {
  const destination = new URL(redirectUri);
  if (state) destination.searchParams.set("state", state);
  destination.searchParams.set("iss", agentApiOrigin());
  destination.searchParams.set("error", error);
  return destination.href;
}

/** Validates the request, parks it as a pending grant, and sends the browser to the approval page. */
export const authorize = httpAction(async (ctx, request) => {
  if (!(await withinRateLimit(ctx, "oauthAuthorize"))) return tooManyRequests();
  // Without a site URL there is no approval page to send the person to.
  const site = configuredSiteOrigin();
  if (!site) return oauthError("temporarily_unavailable", 503);

  const params = new URL(request.url).searchParams;
  if (["client_id", "redirect_uri", "state"].some((key) => params.getAll(key).length > 1)) {
    return oauthError("invalid_request");
  }

  // Until the client and its exact redirect URI check out, errors are shown
  // here. Redirecting them could hand an attacker's URL a response.
  const client = await ctx.runQuery(internal.agentAuth.client, {
    id: params.get("client_id") ?? "",
  });
  if (!client) return oauthError("invalid_request");
  // A client with a single registered redirect URI may leave it out.
  const redirectUri =
    params.get("redirect_uri") ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : "");
  if (!registeredRedirect(client.redirectUris, redirectUri)) return oauthError("invalid_request");
  const state = params.get("state") ?? "";
  if (state.length > 2048) return oauthError("invalid_request");

  const reject = (error: string) => redirectTo(callbackUrl(redirectUri, state, error));
  const invalid = invalidParams(params);
  if (invalid) return reject(invalid);
  if (params.get("response_type") !== "code") return reject("unsupported_response_type");
  const challenge = params.get("code_challenge") ?? "";
  if (params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return reject("invalid_request");
  }
  if (params.has("response_mode") && params.get("response_mode") !== "query") {
    return reject("invalid_request");
  }

  // A client that asks only to read is never offered more.
  const scopes = params.get("scope")?.split(" ").filter(Boolean) ?? [];
  const readOnly = scopes.includes(READ_SCOPE) && !scopes.includes(WRITE_SCOPE);

  const code = generateSecret();
  await ctx.runMutation(internal.agentAuth.begin, {
    approvalHash: await hashSecret(code),
    name: client.name,
    requestedAccess: readOnly ? "read" : undefined,
    oauth: { clientId: client._id, redirectUri, state, challenge },
  });
  return redirectTo(`${site}/agents/authorize?code=${code}`);
});

function clientCredentials(request: Request, params: URLSearchParams) {
  const id = params.get("client_id") ?? "";
  const header = request.headers.get("authorization");
  if (!header) {
    return {
      id,
      secret: params.get("client_secret"),
      method: params.has("client_secret") ? "client_secret_post" : "none",
    };
  }
  if (!/^Basic /i.test(header) || params.has("client_secret")) return null;
  try {
    const decoded = atob(header.slice(6));
    const split = decoded.indexOf(":");
    if (split < 1) return null;
    const basicId = decodeURIComponent(decoded.slice(0, split));
    if (id && id !== basicId) return null;
    return {
      id: basicId,
      secret: decodeURIComponent(decoded.slice(split + 1)),
      method: "client_secret_basic",
    };
  } catch {
    return null;
  }
}

function equalHashes(a: string, b: string) {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

type FormRequest =
  | { ok: false; response: Response }
  | { ok: true; params: URLSearchParams; client: Doc<"agentClients"> };

/** Shared front half of /oauth/token and /oauth/revoke: a form body from an authenticated client. */
async function authenticatedForm(ctx: ActionCtx, request: Request): Promise<FormRequest> {
  const refuse = (error: string) => ({ ok: false as const, response: oauthError(error) });

  // Token and revocation requests are anonymous until the client is checked.
  if (!(await withinRateLimit(ctx, "oauthToken"))) {
    return { ok: false as const, response: tooManyRequests() };
  }

  const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return refuse("invalid_request");
  const text = await readText(request);
  if (!text) return refuse("invalid_request");
  const params = new URLSearchParams(text);
  const invalid = invalidParams(params);
  if (invalid) return refuse(invalid);

  // A client that tried the Authorization header is told so with a 401 and a
  // matching challenge (RFC 6749 section 5.2). Form credentials get a 400.
  const refuseClient = () => ({
    ok: false as const,
    response: request.headers.has("authorization")
      ? Response.json(
          { error: "invalid_client" },
          {
            status: 401,
            headers: { ...cors, ...noStore, "www-authenticate": 'Basic realm="lawn"' },
          },
        )
      : oauthError("invalid_client"),
  });

  const credentials = clientCredentials(request, params);
  if (!credentials?.id) return refuseClient();
  const client = await ctx.runQuery(internal.agentAuth.client, { id: credentials.id });
  if (!client || client.method !== credentials.method) return refuseClient();
  if (client.method !== "none") {
    const presented = credentials.secret ? await hashSecret(credentials.secret) : null;
    if (!client.secretHash || !presented || !equalHashes(client.secretHash, presented)) {
      return refuseClient();
    }
  }
  return { ok: true, params, client };
}

async function pkceChallenge(verifier: string) {
  // S256: base64url(SHA-256(verifier)), the same encoding as stored hashes.
  return await hashSecret(verifier);
}

export const token = httpAction(async (ctx, request) => {
  const form = await authenticatedForm(ctx, request);
  if (form.ok === false) return form.response;
  const { params, client } = form;

  // A missing parameter is a malformed request. Only a value that is present
  // and wrong is an invalid grant or an unsupported grant type.
  const grantType = params.get("grant_type");
  if (!grantType) return oauthError("invalid_request");
  const required =
    grantType === "authorization_code"
      ? ["code", "code_verifier"]
      : grantType === "refresh_token"
        ? ["refresh_token"]
        : [];
  if (required.some((name) => !params.get(name))) return oauthError("invalid_request");

  const access = generateSecret();
  const refresh = generateSecret();
  const tokens = {
    accessHash: await hashSecret(access),
    refreshHash: await hashSecret(refresh),
    accessExpiresAt: Date.now() + ACCESS_TOKEN_LIFETIME_SECONDS * 1000,
  };

  let granted: AgentAccess;
  let accessExpiresAt = tokens.accessExpiresAt;
  switch (grantType) {
    case "authorization_code": {
      const verifier = params.get("code_verifier") ?? "";
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return oauthError("invalid_grant");
      const result = await ctx.runMutation(internal.agentAuth.exchange, {
        exchangeHash: await hashSecret(params.get("code") ?? ""),
        accessHash: tokens.accessHash,
        oauth: {
          clientId: client._id,
          redirectUri: params.get("redirect_uri") ?? undefined,
          challenge: await pkceChallenge(verifier),
          refreshHash: tokens.refreshHash,
          accessExpiresAt: tokens.accessExpiresAt,
        },
      });
      if (result.status !== "approved") return oauthError("invalid_grant");
      granted = result.access;
      break;
    }
    case "refresh_token": {
      const scopes = params.get("scope")?.split(" ").filter(Boolean) ?? [];
      const result = await ctx.runMutation(internal.agentAuth.refresh, {
        clientId: client._id,
        previous: await hashSecret(params.get("refresh_token") ?? ""),
        wantsWrite: scopes.includes(WRITE_SCOPE),
        ...tokens,
      });
      if (result.status !== "rotated") return oauthError(result.status);
      granted = result.access;
      // The connection may end before the usual hour is up.
      accessExpiresAt = result.accessExpiresAt;
      break;
    }
    default:
      return oauthError("unsupported_grant_type");
  }

  return reply({
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: Math.max(0, Math.floor((accessExpiresAt - Date.now()) / 1000)),
    scope: grantedScope(granted),
  });
});

export const revoke = httpAction(async (ctx, request) => {
  const form = await authenticatedForm(ctx, request);
  if (form.ok === false) return form.response;

  const value = form.params.get("token");
  if (!value) return oauthError("invalid_request");
  await ctx.runMutation(internal.agentAuth.revokeToken, {
    clientId: form.client._id,
    hash: await hashSecret(value),
  });
  return new Response(null, { headers: cors });
});
