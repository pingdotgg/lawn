import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

const app: UserConfig = {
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
        maskPath: "/mono",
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
};

export default defineConfig(({ command, mode, isPreview }) => {
  if (command !== "serve" || isPreview || mode !== "mock") return app;

  const mock = (file: string) => fileURLToPath(new URL(`./mock/${file}`, import.meta.url));
  return {
    ...app,
    // The demo replaces Clerk entirely, including its pre-bundled dependencies.
    optimizeDeps: {},
    resolve: {
      alias: {
        "@clerk/tanstack-react-start": mock("auth.tsx"),
        "@/lib/clerk": mock("auth.tsx"),
        "@/lib/convex": mock("auth.tsx"),
        "convex/react": mock("convex.ts"),
        "@/lib/useVideoPresence": mock("media.ts"),
        "@/lib/muxPlayback": mock("media.ts"),
        "@/lib/seo": mock("media.ts"),
      },
    },
  };
});
