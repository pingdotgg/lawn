import { useUser } from "@clerk/tanstack-react-start";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Link } from "@tanstack/react-router";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { copyTextToClipboard } from "@/lib/clipboard";
import { dashboardHomePath } from "@/lib/routes";

// Holds a line open while its real text loads, so nothing below it moves.
const BLANK = "\u00a0";

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timeout);
  }, [copied]);

  return (
    <Button
      variant="outline"
      size="sm"
      // Fixed width so the label swap never nudges the row.
      className="w-24 shrink-0"
      disabled={!text.trim()}
      onClick={async () => setCopied(await copyTextToClipboard(text))}
    >
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

function CopyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 border-2 border-[#1a1a1a] py-2 pr-2 pl-3">
      <code className="min-w-0 flex-1 font-mono text-sm break-all whitespace-pre-wrap text-[#1a1a1a]">
        {text}
      </code>
      <CopyButton text={text} />
    </div>
  );
}

function agentInstructions(input: { install: string; origin: string | null }) {
  return [
    "Set up the lawn CLI so you can work with my videos. If it is missing, install it with:",
    input.install,
    "Use ~/.local/bin/lawn if it isn't on PATH.",
    input.origin
      ? `This is not production. Run this before every lawn command:\nexport LAWN_URL=${input.origin}`
      : null,
    "Run lawn whoami. If it says to log in, start lawn login, send me the approval URL right away, and keep it running while I approve.",
    "Then run lawn skill and follow it. Never delete anything without my explicit yes.",
  ]
    .filter(Boolean)
    .join("\n");
}

const formatDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

export default function AccountPage() {
  const { user, isLoaded } = useUser();
  const { isAuthenticated } = useConvexAuth();
  const endpoints = useQuery(api.agentAuth.endpoints, isAuthenticated ? {} : "skip");
  const connections = useQuery(api.agentAuth.list, isAuthenticated ? {} : "skip");
  const revoke = useMutation(api.agentAuth.revoke);
  const [revoking, setRevoking] = useState<Id<"agentConnections"> | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  if (isLoaded && !user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
        <a href={`/sign-in?redirect_url=${encodeURIComponent("/account")}`}>
          <Button>Sign in</Button>
        </a>
      </div>
    );
  }

  // Everything below comes from the deployment, so the first paint (before
  // the query answers) shows same-sized placeholders and nothing shifts.
  const install = endpoints ? `curl -fsSL ${endpoints.siteOrigin}/install.sh | sh` : null;
  // Only non-production deployments need the CLI pointed somewhere.
  const cliOrigin = endpoints && !endpoints.isProduction ? endpoints.apiOrigin : null;
  const loginCommand = cliOrigin ? `LAWN_URL=${cliOrigin} lawn login` : "lawn login";

  const handleRevoke = async (connectionId: Id<"agentConnections">) => {
    setRevoking(connectionId);
    setRevokeError(null);
    try {
      await revoke({ connectionId });
    } catch {
      // The row stays, since the connection still works.
      setRevokeError("Could not revoke that connection. Try again.");
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#f0f0e8]">
      <header className="flex min-h-14 items-center border-b-2 border-[#1a1a1a] px-4 sm:px-6">
        <Link
          to={dashboardHomePath()}
          preload="intent"
          className="text-xl font-black tracking-tighter text-[#1a1a1a] hover:text-[#2d5a2d]"
        >
          lawn.
        </Link>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-16">
        <h1 className="text-5xl leading-none font-black tracking-tighter text-[#1a1a1a] sm:text-7xl">
          Account
        </h1>
        <p className="mt-3 font-mono text-sm text-[#888]">
          {user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? BLANK}
        </p>

        <section className="mt-12 border-t-2 border-[#1a1a1a] pt-6">
          <h2 className="text-2xl font-black tracking-tighter text-[#1a1a1a]">Agents</h2>

          {endpoints === null ? (
            <p className="mt-4 text-sm text-[#888]">
              Agent access is not set up on this deployment yet.
            </p>
          ) : (
            <div className="mt-6 space-y-8">
              <div>
                <h3 className="text-sm font-bold text-[#1a1a1a]">Coding agents</h3>
                <div className="mt-3 flex flex-wrap items-center gap-4">
                  <CopyButton
                    text={install ? agentInstructions({ install, origin: cliOrigin }) : ""}
                  />
                  <span className="text-sm text-[#888]">Setup instructions for your agent</span>
                  <a
                    href="/skill.md"
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm text-[#1a1a1a] underline underline-offset-4 hover:text-[#2d5a2d]"
                  >
                    Read the skill
                  </a>
                </div>
                <div className="mt-3 space-y-2">
                  <CopyLine text={install ?? BLANK} />
                  <CopyLine text={endpoints ? loginCommand : BLANK} />
                </div>
              </div>

              <div>
                <h3 className="text-sm font-bold text-[#1a1a1a]">Chat apps (MCP)</h3>
                <div className="mt-3">
                  {/* Same box either way, so the list below never jumps. */}
                  <CopyLine text={endpoints?.mcpUrl ?? BLANK} />
                </div>
              </div>
            </div>
          )}

          <h3 className="mt-10 text-sm font-bold text-[#1a1a1a]">Connections</h3>
          {revokeError && (
            <p className="mt-3 border-2 border-[#dc2626] bg-[#dc2626]/10 p-3 text-sm text-[#dc2626]">
              {revokeError}
            </p>
          )}
          <div className="mt-3 min-h-24 border-t-2 border-[#1a1a1a]">
            {connections?.length === 0 && (
              <p className="py-4 text-sm text-[#888]">Nothing connected.</p>
            )}
            {connections?.map((connection) => (
              <div
                key={connection._id}
                className="flex items-center justify-between gap-4 border-b border-[#ccc] py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-[#1a1a1a]">{connection.name}</p>
                  <p className="truncate font-mono text-xs text-[#888]">
                    {connection.source === "mcp" ? "MCP" : "CLI"}
                    {" · "}
                    {connection.access === "full" ? "Full access" : "Read-only"}
                    {" · "}
                    {connection.lastUsedAt
                      ? `Last used ${formatDate(connection.lastUsedAt)}`
                      : `Added ${formatDate(connection.createdAt)}`}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  disabled={revoking === connection._id}
                  onClick={() => handleRevoke(connection._id)}
                >
                  Revoke
                </Button>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
