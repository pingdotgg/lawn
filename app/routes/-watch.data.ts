import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";

export function useWatchData(params: { publicId: string }) {
  const videoData = useQuery(api.videos.getByPublicId, {
    publicId: params.publicId,
  });

  const versions = useQuery(api.videos.listPublicVersions, {
    publicId: params.publicId,
  });

  const comments = useQuery(api.comments.getThreadedForPublic, {
    publicId: params.publicId,
  });

  return { videoData, versions, comments };
}
