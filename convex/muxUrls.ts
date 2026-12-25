export function buildMuxPlaybackUrl(playbackId: string): string {
  const url = new URL(`https://stream.mux.com/${playbackId}.m3u8`);
  // Cap delivery cost at 720p while preserving lower adaptive renditions.
  url.searchParams.set("max_resolution", "720p");
  return url.toString();
}

export function buildMuxThumbnailUrl(playbackId: string): string {
  return `https://image.mux.com/${playbackId}/thumbnail.jpg?time=0`;
}
