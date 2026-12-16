import { ConvexError } from "convex/values";
import { deploymentStamp } from "./deploymentStamp";

// What this deployment is and where it is reachable. Everything here comes from
// the build stamp or the deployment's own environment variables, never from a
// request, so a caller cannot talk a preview into behaving like production.

export type DeploymentEnvironment = "production" | "preview" | "development";

export function deploymentEnvironment(): DeploymentEnvironment {
  const { environment } = deploymentStamp;
  return environment === "production" || environment === "preview" ? environment : "development";
}

function origin(value: string | undefined) {
  if (!value || !URL.canParse(value)) return null;
  return new URL(value).origin;
}

/** Null until the deployment knows where its web app lives. */
export function configuredSiteOrigin() {
  return origin(process.env.SITE_URL) ?? origin(deploymentStamp.siteUrl);
}

/** Where the web app is served: approval pages and links back into lawn. */
export function siteOrigin() {
  const site = configuredSiteOrigin();
  if (!site) {
    throw new ConvexError(
      "Agent access is not configured for this deployment. Set SITE_URL to the web app's origin.",
    );
  }
  return site;
}

/**
 * The public origin of the agent endpoints (CLI API, MCP, OAuth). Production is
 * served through the same-origin rewrite in vercel.json; every other deployment
 * is reached at its own Convex site URL.
 */
export function agentApiOrigin() {
  if (deploymentEnvironment() === "production") return siteOrigin();
  const convexSite = origin(process.env.CONVEX_SITE_URL);
  if (!convexSite) throw new ConvexError("CONVEX_SITE_URL is not available.");
  return convexSite;
}

/**
 * Preview deployments refuse destructive agent commands. They share a codebase
 * with production but not its review process, so deletes stay out of reach.
 */
export function destructiveAgentCommandsAllowed() {
  return deploymentEnvironment() !== "preview";
}
