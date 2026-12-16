import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const PRODUCTION_ORIGIN = "https://lawn.video";

export type Json = Record<string, unknown>;

export function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Unexpected response from lawn. Try lawn self-update.");
  }
  return { ...value };
}

export function text(value: unknown): string {
  if (typeof value !== "string" || !value) {
    throw new Error("Missing field in lawn's response. Try lawn self-update.");
  }
  return value;
}

export function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Missing field in lawn's response. Try lawn self-update.");
  }
  return value;
}

/** An error that carries extra fields for the JSON printed on stderr. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly details: Json,
  ) {
    super(message);
  }
}

export const message = (error: unknown) =>
  error instanceof Error ? error.message : "lawn request failed.";

/** Where the CLI talks to. Production unless LAWN_URL names another deployment. */
export function serviceOrigin() {
  const input = process.env.LAWN_URL || PRODUCTION_ORIGIN;
  if (!URL.canParse(input)) throw new Error("Invalid LAWN_URL. Use an HTTPS origin.");
  const url = new URL(input);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("LAWN_URL must be an HTTPS origin (HTTP is allowed on loopback).");
  }
  return url.origin;
}

// One stored connection per origin, so a preview login never replaces the
// production one.
function tokenPath() {
  const profile = createHash("sha256").update(serviceOrigin()).digest("hex").slice(0, 24);
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(config, "lawn", profile, "connection");
}

const REQUEST_TIMEOUT_MS = 5 * 60_000;

export async function request(command: string, body: Json, token?: string): Promise<Json> {
  const origin = serviceOrigin();
  const response = await fetch(`${origin}/api/agents/v1/${command}`, {
    method: "POST",
    // Never follow a redirect with the bearer token attached.
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error(`Could not reach ${origin}. Check your connection and LAWN_URL.`);
  });

  const result = object(
    await response.json().catch(() => ({ error: `Unexpected response from ${origin}.` })),
  );
  // An expired or revoked login is already signed out on the server.
  if (command === "logout" && response.status === 401) return {};
  if (!response.ok || typeof result.error === "string") {
    const reason =
      typeof result.error === "string" ? result.error : `lawn returned ${response.status}.`;
    throw new Error(reason);
  }
  return result;
}

export async function readToken() {
  try {
    return text((await readFile(tokenPath(), "utf8")).trim());
  } catch {
    throw new Error(
      `Not logged in to ${serviceOrigin()}. Run lawn login and send the approval URL to the user.`,
    );
  }
}

export async function login(readOnly: boolean) {
  const path = tokenPath();
  const origin = serviceOrigin();
  const start = await request("login", {
    name: `lawn CLI · ${hostname()}`.slice(0, 80),
    ...(readOnly ? { access: "read" } : {}),
  });
  const approvalUrl = text(start.url);
  const deviceCode = text(start.deviceCode);
  const interval = Math.max(1, number(start.interval));
  const deadline = Date.now() + number(start.expiresIn) * 1000;

  // stderr, so stdout stays a single JSON result.
  console.error(
    JSON.stringify({
      url: approvalUrl,
      expiresIn: start.expiresIn,
      message: "Send this approval URL to the user. Keep this process running until they approve.",
    }),
  );

  while (Date.now() < deadline) {
    await delay(interval * 1000);
    const result = await request("poll", { deviceCode });
    if (result.status === "pending") continue;
    if (result.status === "expired") break;
    if (result.status !== "approved") {
      throw new Error("The login was denied. Run lawn login to try again.");
    }

    // Written privately and atomically: never a half-written or readable token.
    const temporary = `${path}.${randomUUID()}`;
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(temporary, text(result.token), { flag: "wx", mode: 0o600 });
    await rename(temporary, path).catch(async (error: unknown) => {
      await rm(temporary, { force: true });
      throw error;
    });
    return { connected: true, origin, access: result.access, next: "lawn whoami" };
  }
  throw new Error("The approval link expired. Run lawn login for a new one.");
}

export async function logout(token: string) {
  await request("logout", {}, token);
  await rm(tokenPath(), { force: true });
  return { connected: false, origin: serviceOrigin() };
}
