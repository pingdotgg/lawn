import { getFunctionName, type FunctionReference } from "convex/server";
import { useMemo, useSyncExternalStore } from "react";
import { matchRank, queryWords } from "../convex/searchText";
import {
  createComment,
  project,
  removeComment,
  reviewer,
  shareLink,
  snapshot,
  subscribe,
  team,
  uploader,
  video,
  type CommentInput,
} from "./demo";
import { sampleUrl } from "./media";

const recent = {
  kind: "video",
  id: video._id,
  videoId: video._id,
  projectId: project._id,
  title: video.title,
  path: project.name,
};
const folder = {
  kind: "folder",
  id: project._id,
  projectId: project._id,
  title: project.name,
  path: "",
};
const grantToken = "sample-review-grant";

type QueryArgs = {
  teamId?: string;
  teamSlug?: string;
  projectId?: string;
  videoId?: string;
  publicId?: string;
  token?: string;
  grantToken?: string;
  query?: string;
};

function threadedComments() {
  const comments = snapshot();
  const replies = new Map<string, typeof comments>();
  for (const comment of comments) {
    if (!comment.parentId) continue;
    const thread = replies.get(comment.parentId);
    if (thread) thread.push(comment);
    else replies.set(comment.parentId, [comment]);
  }
  return comments
    .filter((c) => !c.parentId)
    .sort((a, b) => a.timestampSeconds - b.timestampSeconds)
    .map((c) => ({ ...c, replies: replies.get(c._id) ?? [] }));
}

function read(name: string, args: QueryArgs = {}) {
  const hasVideo = args.videoId === video._id;
  const hasPublicId = args.publicId === video.publicId;
  const hasGrant = args.grantToken === grantToken;
  switch (name) {
    case "teams:list":
      return [team];
    case "teams:getMembers":
      return args.teamId === team._id ? [uploader, reviewer] : [];
    case "workspace:resolveContext":
      if (args.teamSlug !== team.slug) return null;
      if (args.projectId && args.projectId !== project._id) return null;
      if (args.videoId && !hasVideo) return null;
      return {
        team,
        project: args.projectId ? project : null,
        video: hasVideo ? video : null,
        isCanonical: true,
        canonicalPath: ["/dashboard", team.slug, args.projectId, args.videoId]
          .filter(Boolean)
          .join("/"),
      };
    case "billing:getTeamBilling":
      return { hasActiveSubscription: true, subscriptionStatus: "active", plan: "basic" };
    case "projects:list":
      return args.teamId === team._id ? [project] : [];
    case "projects:breadcrumb":
      return args.projectId === project._id ? [project] : [];
    case "projects:get":
      return args.projectId === project._id ? project : null;
    case "videos:get":
      return hasVideo ? video : null;
    case "videos:listVersions":
      return hasVideo ? [video] : [];
    case "videos:list":
      return args.projectId === project._id ? [{ ...video, commentCount: snapshot().length }] : [];
    case "videos:getPublicIdByVideoId":
      return hasVideo ? video.publicId : null;
    case "videos:getByPublicId":
      return hasPublicId ? { video, processing: false, title: video.title } : null;
    case "videos:listPublicVersions":
      return hasPublicId
        ? [{ publicId: video.publicId, versionNumber: video.versionNumber, isLatest: true }]
        : [];
    case "shareLinks:list":
      return hasVideo ? [shareLink] : [];
    case "shareLinks:getByToken":
      return { status: args.token === shareLink.token ? "ok" : "missing" };
    case "videos:getByShareGrant":
      return hasGrant ? { video } : null;
    case "comments:list":
      return hasVideo ? snapshot() : [];
    case "comments:getThreaded":
      return hasVideo ? threadedComments() : [];
    case "comments:getThreadedForPublic":
      return hasPublicId ? threadedComments() : [];
    case "comments:getThreadedForShareGrant":
      return hasGrant ? threadedComments() : [];
    case "search:recent":
      return args.teamSlug === team.slug ? [recent] : [];
    case "search:search": {
      if (args.teamSlug !== team.slug) return [];
      const words = queryWords(args.query ?? "");
      return [recent, folder].filter((item) => matchRank(item.title, words) < 4);
    }
    case "videoPresence:listProjectOnlineCounts":
      return { counts: {} };
    case "projects:listChildren":
    case "projects:listUploadTargets":
    case "projects:listForMove":
    case "teams:getInvites":
      return [];
    default:
      return null;
  }
}

const client = {
  prewarmQuery() {},
  async query(ref: FunctionReference<"query">, args: QueryArgs) {
    return read(getFunctionName(ref), args);
  },
};
export const useConvex = () => client;
export const useConvexAuth = () => ({ isLoading: false, isAuthenticated: true });

export function useQuery(ref: FunctionReference<"query">, args: QueryArgs | "skip" = {}) {
  const name = getFunctionName(ref);
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  // The dashboard holds settled results by identity across renders.
  const key = JSON.stringify(args);
  return useMemo(() => (args === "skip" ? undefined : read(name, args)), [name, key, current]);
}

export function usePaginatedQuery(ref: FunctionReference<"query">, args: QueryArgs | "skip") {
  const results = useQuery(ref, args);
  return { results: results ?? [], status: "Exhausted", loadMore() {} };
}

const unavailable = async () => {
  throw new Error("This action needs a live workspace.");
};
const unsupportedMutation = Object.assign(unavailable, { withOptimisticUpdate: () => unavailable });

async function issueAccessGrant({ token }: QueryArgs) {
  const ok = token === shareLink.token;
  return { ok, grantToken: ok ? grantToken : null };
}

function sampleActions(key: "videoId" | "publicId" | "grantToken", value: string) {
  function requireSample(args: QueryArgs) {
    if (args[key] !== value) throw new Error("Video unavailable");
  }
  return {
    async comment(args: QueryArgs & CommentInput) {
      requireSample(args);
      return createComment(args);
    },
    async media(args: QueryArgs) {
      requireSample(args);
      return { url: sampleUrl, filename: "sample.mp4" };
    },
  };
}

const dashboard = sampleActions("videoId", video._id);
const watch = sampleActions("publicId", video.publicId);
const share = sampleActions("grantToken", grantToken);

export function useMutation(ref: FunctionReference<"mutation">) {
  switch (getFunctionName(ref)) {
    case "shareLinks:issueAccessGrant":
      return issueAccessGrant;
    case "comments:create":
      return dashboard.comment;
    case "comments:createForPublic":
      return watch.comment;
    case "comments:createForShareGrant":
      return share.comment;
    case "comments:remove":
      return removeComment;
    default:
      return unsupportedMutation;
  }
}

export function useAction(ref: FunctionReference<"action">) {
  switch (getFunctionName(ref)) {
    case "videoActions:getPlaybackSession":
    case "videoActions:getOriginalPlaybackUrl":
    case "videoActions:getDownloadUrl":
      return dashboard.media;
    case "videoActions:getPublicPlaybackSession":
    case "videoActions:getPublicDownloadUrl":
      return watch.media;
    case "videoActions:getSharedPlaybackSession":
    case "videoActions:getSharedDownloadUrl":
      return share.media;
    default:
      return unavailable;
  }
}
