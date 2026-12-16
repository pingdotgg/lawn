import { useUser } from "@clerk/tanstack-react-start";
import { api } from "@convex/_generated/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

type Access = "full" | "read";
type Outcome = { allowed: boolean; redirecting: boolean };

function Shell({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f0f0e8] p-4">
      <div className="w-full max-w-md border-2 border-[#1a1a1a] bg-[#f0f0e8] p-6 sm:p-8">
        <p className="text-xl font-black tracking-tighter text-[#1a1a1a]">lawn.</p>
        <h1 className="mt-6 text-3xl leading-none font-black tracking-tighter text-[#1a1a1a]">
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-[#ccc] py-3">
      <dt className="shrink-0 text-sm text-[#888]">{label}</dt>
      <dd className="min-w-0 truncate font-mono text-sm font-bold text-[#1a1a1a]">{value}</dd>
    </div>
  );
}

export default function AgentAuthorizePage({ code }: { code: string }) {
  const { user, isLoaded } = useUser();
  const { isAuthenticated, isLoading: isConvexAuthLoading } = useConvexAuth();
  const request = useQuery(api.agentAuth.approvalRequest, isAuthenticated ? { code } : "skip");
  const answerApproval = useMutation(api.agentAuth.answerApproval);

  const [access, setAccess] = useState<Access>("full");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const answer = async (allow: boolean) => {
    setPending(true);
    setError(null);
    try {
      const result = await answerApproval({
        code,
        decision: allow ? { allow: true, access } : { allow: false },
      });
      if (!result) {
        setError("This request expired or was already answered. Start again from your agent.");
        return;
      }
      setOutcome({ allowed: allow, redirecting: result.redirect !== null });
      // An MCP client is waiting for the browser to come back to it.
      if (result.redirect) window.location.assign(result.redirect);
    } catch {
      setError("Could not answer this request. Try again.");
    } finally {
      setPending(false);
    }
  };

  // Answering makes the request disappear from the query, so the outcome wins.
  if (outcome) {
    return (
      <Shell title={outcome.allowed ? "Connected" : "Denied"}>
        <p className="mt-4 text-sm text-[#888]">
          {outcome.redirecting
            ? "Sending you back to your app."
            : outcome.allowed
              ? "Go back to your agent. You can close this tab."
              : "Nothing was connected. You can close this tab."}
        </p>
      </Shell>
    );
  }

  if (!isLoaded || (user && (isConvexAuthLoading || request === undefined))) {
    return <Shell title="Connect an agent" />;
  }

  if (!user) {
    const here = `/agents/authorize?code=${encodeURIComponent(code)}`;
    return (
      <Shell title="Connect an agent">
        <a href={`/sign-in?redirect_url=${encodeURIComponent(here)}`} className="mt-6 block">
          <Button className="w-full">Sign in to continue</Button>
        </a>
      </Shell>
    );
  }

  if (!request) {
    return (
      <Shell title="Request expired">
        <p className="mt-4 text-sm text-[#888]">
          This request expired or was already answered. Start again from your agent.
        </p>
      </Shell>
    );
  }

  const readOnlyRequested = request.requestedAccess === "read";
  const chosenAccess = readOnlyRequested ? "read" : access;

  return (
    <Shell title={`Connect ${request.name}?`}>
      <dl className="mt-6 border-t-2 border-[#1a1a1a]">
        <Detail
          label="Account"
          value={user.primaryEmailAddress?.emailAddress ?? user.fullName ?? "You"}
        />
        <Detail label="Type" value={request.source === "mcp" ? "MCP connection" : "CLI login"} />
      </dl>
      {request.redirectOrigin && (
        // Never shortened: the end of a long host name is the part that says
        // who really receives the access.
        <p className="mt-4 text-sm text-[#888]">
          The name above comes from the app and is not verified. After you answer, you are sent to{" "}
          <span className="font-mono font-bold break-all text-[#1a1a1a]">
            {request.redirectOrigin}
          </span>
        </p>
      )}

      <label className="mt-6 block">
        <span className="text-sm font-bold text-[#1a1a1a]">Access</span>
        <select
          value={chosenAccess}
          disabled={readOnlyRequested || pending}
          onChange={(event) => setAccess(event.target.value === "read" ? "read" : "full")}
          className="mt-2 block h-10 w-full border-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 text-sm font-bold text-[#1a1a1a] disabled:opacity-60"
        >
          <option value="full">Full access</option>
          <option value="read">Read-only</option>
        </select>
      </label>
      {/* Fixed height so switching the option never moves the buttons. */}
      <p className="mt-2 h-10 text-sm text-[#888]">
        {chosenAccess === "full"
          ? "Acts as you in every team you belong to, including uploads and deletes."
          : "Can browse, read comments and download in every team you belong to."}
      </p>

      {error && (
        <p className="mt-4 border-2 border-[#dc2626] bg-[#dc2626]/10 p-3 text-sm text-[#dc2626]">
          {error}
        </p>
      )}

      <div className="mt-6 grid grid-cols-2 gap-4">
        <Button variant="outline" onClick={() => answer(false)} disabled={pending}>
          Deny
        </Button>
        <Button variant="primary" onClick={() => answer(true)} disabled={pending}>
          Allow
        </Button>
      </div>
    </Shell>
  );
}
