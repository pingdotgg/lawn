import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  // TanStack Start keeps framework-dependent packages like
  // @clerk/tanstack-react-start out of dep pre-bundling, so on a cold cache
  // their imports reach the browser raw. @clerk/shared/react pulls in swr,
  // which imports the CommonJS-only use-sync-external-store shim and breaks
  // every page until a hard reload. Pre-bundling it up front avoids that.
  optimizeDeps: {
    include: ["@clerk/tanstack-react-start > @clerk/shared/react"],
  },
  // pragmatic-drag-and-drop ships ESM subpath dirs that Node's SSR resolver
  // can't import (ERR_UNSUPPORTED_DIR_IMPORT); bundle it into the SSR build.
  ssr: {
    noExternal: ["@atlaskit/pragmatic-drag-and-drop"],
  },
  plugins: [
    tsconfigPaths({
      projects: ["./tsconfig.json"],
    }),
    tanstackStart({
      srcDirectory: "app",
      spa: {
        enabled: true,
        maskPath: "/spa-shell",
        prerender: {
          outputPath: "/_shell",
          crawlLinks: false,
        },
      },
      prerender: {
        enabled: true,
        autoStaticPathsDiscovery: false,
        crawlLinks: false,
      },
      pages: [
        { path: "/" },
        { path: "/compare/frameio" },
        { path: "/compare/wipster" },
        { path: "/for/video-editors" },
        { path: "/for/agencies" },
        { path: "/pricing" },
      ],
    }),
    viteReact(),
  ],
});
