import { createFileRoute } from "@tanstack/react-router";
import { ThemeProvider } from "@/components/theme/ThemeToggle";
import { ClerkConvexProvider } from "@/lib/convex";
import { convexConnectionLinks, seoHead } from "@/lib/seo";
import AccountPage from "./-account";

export const Route = createFileRoute("/account")({
  head: () =>
    seoHead({
      title: "Account",
      description: "Manage the agents connected to your lawn account.",
      path: "/account",
      noIndex: true,
      links: convexConnectionLinks(),
    }),
  component: AccountRoute,
});

function AccountRoute() {
  return (
    <ClerkConvexProvider>
      <ThemeProvider>
        <AccountPage />
      </ThemeProvider>
    </ClerkConvexProvider>
  );
}
