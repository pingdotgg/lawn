export const reviewer = {
  _id: "reviewer",
  userClerkId: "reviewer",
  userName: "Demo Reviewer",
  userEmail: "reviewer@example.com",
  role: "viewer",
};
export const uploader = {
  _id: "alex",
  userClerkId: "alex",
  userName: "Alex Lee",
  userEmail: "alex@example.com",
  role: "owner",
};
export const team = { _id: "studio", slug: "studio", name: "Demo Studio", role: reviewer.role };
export const project = {
  _id: "samples",
  teamId: team._id,
  name: "Sample project",
  role: team.role,
  videoCount: 1,
  subfolderCount: 0,
};
export const video = {
  _id: "test-pattern",
  _creationTime: Date.UTC(2026, 0, 1),
  projectId: project._id,
  title: "Color test",
  description: "A 20-second silent test pattern. Check the colors and motion.",
  uploaderName: uploader.userName,
  role: team.role,
  status: "ready",
  visibility: "public",
  publicId: "test-pattern",
  workflowStatus: "review",
  versionNumber: 1,
  isLatestVersion: true,
  muxPlaybackId: "sample",
  s3Key: "sample.mp4",
  duration: 20,
};
export const shareLink = {
  _id: "sample-link",
  videoId: video._id,
  token: "review",
  allowDownload: true,
  viewCount: 1,
  isExpired: false,
  hasPassword: false,
};

export type CommentInput = { text: string; timestampSeconds: number; parentId?: string };
type Comment = CommentInput & {
  _id: string;
  _creationTime: number;
  videoId: string;
  userClerkId: string;
  userName: string;
  resolved: boolean;
};

const seed: Comment[] = [
  {
    _id: "1",
    _creationTime: video._creationTime + 60000,
    videoId: video._id,
    userClerkId: uploader.userClerkId,
    userName: uploader.userName,
    text: "How do the colors look here?",
    timestampSeconds: 4,
    resolved: false,
  },
  {
    _id: "2",
    parentId: "1",
    _creationTime: video._creationTime + 120000,
    videoId: video._id,
    userClerkId: reviewer.userClerkId,
    userName: reviewer.userName,
    text: "The red and blue bars look distinct on my screen.",
    timestampSeconds: 4,
    resolved: false,
  },
];

const storageKey = "lawn:demo:comments:v1";
const commentIdPattern =
  /^(?:[1-9]\d*|[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})$/;

function isCommentId(id: unknown) {
  return typeof id === "string" && commentIdPattern.test(id);
}

function loadComments(): Comment[] {
  if (typeof window === "undefined") return seed;
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null");
    if (
      Array.isArray(saved) &&
      saved.every(
        (c) =>
          c?.videoId === video._id &&
          isCommentId(c._id) &&
          (c.parentId === undefined || isCommentId(c.parentId)) &&
          typeof c.userClerkId === "string" &&
          typeof c.text === "string" &&
          typeof c.userName === "string" &&
          Number.isFinite(c.timestampSeconds) &&
          Number.isFinite(c._creationTime),
      )
    ) {
      return saved;
    }
  } catch {
    // The demo can run in memory if storage is unavailable or corrupt.
  }
  return seed;
}

let comments = loadComments();
const listeners = new Set<() => void>();
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const snapshot = () => comments;

function save(next: Comment[]) {
  comments = next;
  try {
    if (next === seed) window.sessionStorage.removeItem(storageKey);
    else window.sessionStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // A quota error should not interrupt an in-progress review.
  }
  listeners.forEach((notify) => notify());
}

export function resetComments() {
  save(seed);
}

export function createComment({ text, timestampSeconds, parentId }: CommentInput) {
  if (parentId && !comments.some((c) => c._id === parentId && !c.parentId)) {
    throw new Error("Invalid parent comment");
  }
  const id = crypto.randomUUID();
  save([
    ...comments,
    {
      _id: id,
      _creationTime: Date.now(),
      videoId: video._id,
      userClerkId: reviewer.userClerkId,
      userName: reviewer.userName,
      resolved: false,
      text,
      timestampSeconds,
      parentId,
    },
  ]);
  return id;
}

export async function removeComment({ commentId }: { commentId: string }) {
  if (!comments.some((c) => c._id === commentId)) return;
  const matches = (c: Comment) => c._id === commentId || c.parentId === commentId;
  if (comments.some((c) => matches(c) && c.userClerkId !== reviewer.userClerkId)) {
    window.alert("You can only delete your own comments and replies in this demo.");
    return;
  }
  save(comments.filter((c) => !matches(c)));
}
