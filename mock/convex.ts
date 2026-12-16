import { getFunctionName, type FunctionReference } from "convex/server";
import { useMemo, useSyncExternalStore } from "react";
import { sampleUrl } from "./media";

const team = { _id: "studio", slug: "studio", name: "Demo Studio", role: "viewer" };
const project = {
  _id: "samples",
  teamId: team._id,
  name: "Sample project",
  role: team.role,
  videoCount: 1,
  subfolderCount: 0,
};
const video = {
  _id: "test-pattern",
  _creationTime: Date.UTC(2026, 0, 1),
  projectId: project._id,
  title: "Color test",
  uploaderName: "Alex Lee",
  role: team.role,
  status: "ready",
  visibility: "private",
  workflowStatus: "review",
  versionNumber: 1,
  isLatestVersion: true,
  muxPlaybackId: "sample",
  duration: 20,
};
const recent = [
  {
    kind: "video",
    videoId: video._id,
    projectId: project._id,
    title: video.title,
    path: project.name,
  },
];

type CommentInput = { text: string; timestampSeconds: number; parentId?: string };
type Comment = CommentInput & {
  _id: string;
  _creationTime: number;
  videoId: string;
  userName: string;
  resolved: boolean;
};

let comments: Comment[] = [
  {
    _id: "first",
    _creationTime: video._creationTime + 60000,
    videoId: video._id,
    userName: video.uploaderName,
    text: "How do the colors look here?",
    timestampSeconds: 4,
    resolved: false,
  },
];
let nextId = 1;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const snapshot = () => comments;

type QueryArgs = { teamSlug?: string; projectId?: string; videoId?: string; query?: string };

function read(name: string, args: QueryArgs = {}) {
  switch (name) {
    case "teams:list":
      return [team];
    case "workspace:resolveContext":
      if (args.teamSlug !== team.slug) return null;
      if (args.projectId && args.projectId !== project._id) return null;
      if (args.videoId && args.videoId !== video._id) return null;
      return {
        team,
        project: args.projectId ? project : null,
        video: args.videoId ? video : null,
        isCanonical: true,
        canonicalPath: `/dashboard/${team.slug}`,
      };
    case "billing:getTeamBilling":
      return { hasActiveSubscription: true, subscriptionStatus: "active", plan: "basic" };
    case "projects:list":
    case "projects:breadcrumb":
      return [project];
    case "projects:get":
      return project;
    case "videos:get":
      return video;
    case "videos:listVersions":
      return [video];
    case "videos:list":
      return [{ ...video, commentCount: comments.length }];
    case "comments:list":
      return comments;
    case "search:recent":
      return recent;
    case "search:search":
      return recent.filter((item) => item.title.toLowerCase().includes(args.query.toLowerCase()));
    case "projects:listChildren":
    case "projects:listUploadTargets":
    case "projects:listForMove":
    case "teams:getMembers":
    case "teams:getInvites":
    case "shareLinks:list":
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

function unsupported(): never {
  const message =
    "This action needs a live workspace. The local demo only saves comments until reload.";
  window.alert(message);
  throw new Error(message);
}

async function createComment(input: CommentInput) {
  const id = `comment-${nextId++}`;
  comments = [
    ...comments,
    {
      ...input,
      _id: id,
      _creationTime: Date.now(),
      videoId: video._id,
      userName: "Demo Reviewer",
      resolved: false,
    },
  ];
  listeners.forEach((notify) => notify());
  return id;
}

async function removeComment({ commentId }: { commentId: string }) {
  comments = comments.filter((c) => c._id !== commentId && c.parentId !== commentId);
  listeners.forEach((notify) => notify());
}

const unavailable = async () => unsupported();
const unsupportedMutation = Object.assign(unavailable, { withOptimisticUpdate: () => unavailable });

export function useMutation(ref: FunctionReference<"mutation">) {
  switch (getFunctionName(ref)) {
    case "comments:create":
      return createComment;
    case "comments:remove":
      return removeComment;
    default:
      return unsupportedMutation;
  }
}

const download = async () => ({ url: sampleUrl, filename: "sample.mp4" });
export function useAction(ref: FunctionReference<"action">) {
  return getFunctionName(ref) === "videoActions:getDownloadUrl" ? download : unavailable;
}
