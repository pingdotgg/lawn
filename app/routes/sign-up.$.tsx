import { createFileRoute } from "@tanstack/react-router";

// Matches Clerk's sub-paths. The parent route has no Outlet, so it renders the page.
export const Route = createFileRoute("/sign-up/$")({});
