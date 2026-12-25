import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex/_generated/api";
import { formatRelativeTime, formatTimestamp } from "@/lib/utils";
import { CommentText } from "./CommentText";

/** Read-only threads for the share and watch pages. */
export function PublicCommentThreads({
  comments,
  onSeek,
}: {
  comments: FunctionReturnType<typeof api.comments.getThreadedForPublic> | undefined;
  onSeek: (seconds: number) => void;
}) {
  return comments === undefined ? (
    <p className="text-sm text-[#888]">Loading comments...</p>
  ) : comments.length === 0 ? (
    <p className="text-sm text-[#888]">No comments yet.</p>
  ) : (
    <div className="space-y-3">
      {comments.map((comment) => (
        <article key={comment._id} className="border-2 border-[#1a1a1a] bg-[#f0f0e8] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-bold text-[#1a1a1a]">{comment.userName}</div>
            <button
              type="button"
              className="font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a]"
              onClick={() => onSeek(comment.timestampSeconds)}
            >
              {formatTimestamp(comment.timestampSeconds)}
            </button>
          </div>
          <p className="mt-1 text-sm break-words whitespace-pre-wrap text-[#1a1a1a]">
            <CommentText text={comment.text} />
          </p>
          <p className="mt-1 text-[11px] text-[#888]">
            {formatRelativeTime(comment._creationTime)}
          </p>

          {comment.replies.length > 0 ? (
            <div className="mt-3 ml-4 space-y-2 border-l-2 border-[#1a1a1a] pl-3">
              {comment.replies.map((reply) => (
                <div key={reply._id} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#1a1a1a]">{reply.userName}</span>
                    <button
                      type="button"
                      className="font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a]"
                      onClick={() => onSeek(reply.timestampSeconds)}
                    >
                      {formatTimestamp(reply.timestampSeconds)}
                    </button>
                  </div>
                  <p className="break-words whitespace-pre-wrap text-[#1a1a1a]">
                    <CommentText text={reply.text} />
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}
