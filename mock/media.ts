export { seoHead } from "../src/lib/seo";

// Skip remote preconnects, HLS prefetching and presence heartbeats.
export const convexConnectionLinks = () => [];
export const muxMediaLinks = () => [];
export const prefetchMuxPlaybackManifest = () => {};
export const prefetchHlsRuntime = () => {};
export const loadHlsRuntime = () => null;
export const useVideoPresence = () => ({ watchers: [], isLoading: false });

export const sampleUrl = "/tests/player/sample.mp4";

export function selectMuxPlaybackSource({
  scopeKey,
  playbackId,
  recovery,
}: {
  scopeKey: string;
  playbackId?: string;
  recovery?: { scopeKey: string; playbackId: string; revision: number };
}) {
  if (!playbackId) return null;
  const retry = recovery?.scopeKey === scopeKey && recovery.playbackId === playbackId;
  // The dashboard compares URLs to distinguish 720p from Original.
  return { url: `${sampleUrl}?quality=720p`, revision: retry ? recovery.revision : 0 };
}
