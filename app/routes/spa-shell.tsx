import { createFileRoute, notFound } from "@tanstack/react-router";

// Not a page. The build renders _shell.html, the fallback for every URL that isn't
// prerendered, through this route (spa.maskPath in vite.config.ts). Give it no head() or
// component: they would be loaded on every share, watch and dashboard link.
export const Route = createFileRoute("/spa-shell")({
  beforeLoad: () => {
    throw notFound();
  },
});
