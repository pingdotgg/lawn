import { buildMuxPlaybackUrl, buildMuxThumbnailUrl } from "../../convex/muxUrls";

export type MuxPlaybackRecovery = {
  scopeKey: string;
  playbackId: string;
  url: string;
  posterUrl: string;
  revision: number;
};

export function selectMuxPlaybackSource({
  scopeKey,
  playbackId,
  recovery,
}: {
  scopeKey: string;
  playbackId: string | null | undefined;
  recovery: MuxPlaybackRecovery | null;
}) {
  if (!playbackId) return null;

  if (recovery?.scopeKey === scopeKey && recovery.playbackId === playbackId) {
    return {
      url: recovery.url,
      posterUrl: recovery.posterUrl,
      revision: recovery.revision,
    };
  }

  return {
    url: buildMuxPlaybackUrl(playbackId),
    posterUrl: buildMuxThumbnailUrl(playbackId),
    revision: 0,
  };
}

const prefetchedPlaybackIds = new Set<string>();
let hlsRuntimePromise: Promise<typeof import("hls.js")> | null = null;

export function prefetchMuxPlaybackManifest(playbackId: string) {
  if (prefetchedPlaybackIds.has(playbackId)) return;
  prefetchedPlaybackIds.add(playbackId);

  const url = buildMuxPlaybackUrl(playbackId);
  fetch(url, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    cache: "force-cache",
  }).catch(() => {
    prefetchedPlaybackIds.delete(playbackId);
    // Best effort only; route transitions should not depend on this.
  });
}

export function loadHlsRuntime() {
  if (hlsRuntimePromise) return hlsRuntimePromise;

  hlsRuntimePromise = import("hls.js").catch((error) => {
    hlsRuntimePromise = null;
    throw error;
  });
  return hlsRuntimePromise;
}

export function prefetchHlsRuntime() {
  loadHlsRuntime().catch(() => {
    // Best effort only; if this fails, the player will lazy-load on demand.
  });
}
