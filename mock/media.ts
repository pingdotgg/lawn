export { seoHead } from "../src/lib/seo";

// Skip remote preconnects, HLS prefetching and presence heartbeats.
export const convexConnectionLinks = () => [];
export const muxMediaLinks = () => [];
export const prefetchMuxPlaybackManifest = () => {};
export const prefetchHlsRuntime = () => {};
export const loadHlsRuntime = () => null;
export const useVideoPresence = () => ({ watchers: [], isLoading: false });

export const sampleUrl = "/tests/player/sample.mp4";

export function selectMuxPlaybackSource({ playbackId }: { playbackId?: string }) {
  return playbackId ? { url: sampleUrl, revision: 0 } : null;
}
