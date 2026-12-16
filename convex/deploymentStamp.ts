// Rewritten by scripts/vercel-build.sh before every Vercel deploy, so the
// functions know which kind of deployment they are part of. The committed
// values describe local development. Do not read this directly; use
// convex/deployment.ts.
export const deploymentStamp: { environment: string; siteUrl: string } = {
  environment: "development",
  siteUrl: "",
};
