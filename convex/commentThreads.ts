export function toThreadedComments<
  T extends { _id: string; parentId?: string; timestampSeconds: number; _creationTime: number },
>(comments: T[]) {
  const topLevel: T[] = [];
  const repliesByParent = new Map<string, T[]>();

  for (const comment of comments) {
    if (!comment.parentId) {
      topLevel.push(comment);
      continue;
    }

    const replies = repliesByParent.get(comment.parentId);
    if (replies) {
      replies.push(comment);
    } else {
      repliesByParent.set(comment.parentId, [comment]);
    }
  }

  topLevel.sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  for (const replies of repliesByParent.values()) {
    replies.sort((a, b) => a._creationTime - b._creationTime);
  }

  return topLevel.map((comment) => ({
    ...comment,
    replies: repliesByParent.get(comment._id) ?? [],
  }));
}
