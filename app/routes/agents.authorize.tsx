import { createFileRoute } from "@tanstack/react-router";
import { ThemeProvider } from "@/components/theme/ThemeToggle";
import { ClerkConvexProvider } from "@/lib/convex";
import { convexConnectionLinks, seoHead } from "@/lib/seo";
import AgentAuthorizePage from "./-agents-authorize";

export const Route = createFileRoute("/agents/authorize")({
  head: () => {
    const head = seoHead({
      title: "Connect an agent",
      description: "Approve an agent's access to your lawn account.",
      path: "/agents/authorize",
      noIndex: true,
    });

    return { ...head, links: [...head.links, ...convexConnectionLinks()] };
  },
  validateSearch: (search: Record<string, unknown>) => ({
    code: typeof search.code === "string" ? search.code : "",
  }),
  component: AgentAuthorizeRoute,
});

function AgentAuthorizeRoute() {
  const { code } = Route.useSearch();
  return (
    <ClerkConvexProvider>
      <ThemeProvider>
        <AgentAuthorizePage code={code} />
      </ThemeProvider>
    </ClerkConvexProvider>
  );
}
