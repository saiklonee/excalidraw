import type { Comment } from "../types";

export type Thread = {
  /** the comment with the pin */
  root: Comment;
  replies: Comment[];
};

const byTime = (a: Comment, b: Comment) => a.createdAt - b.createdAt;

/** Oldest first, without those that have nothing left in them. */
export const getThreads = (comments: readonly Comment[]): Thread[] => {
  const replies = new Map<string, Comment[]>();
  for (const comment of comments) {
    if (comment.threadId !== null) {
      const group = replies.get(comment.threadId) ?? [];
      replies.set(comment.threadId, [...group, comment]);
    }
  }
  return comments
    .filter(({ threadId }) => threadId === null)
    .map((root) => ({
      root,
      replies: (replies.get(root.id) ?? []).sort(byTime),
    }))
    .filter(({ root, replies }) => root.text || replies.length)
    .sort((a, b) => byTime(a.root, b.root));
};

/**
 * What to do to delete a comment. One that others replied to stays, but says
 * nothing anymore; once the last reply is gone, it goes as well.
 */
export const getDeletion = (
  { root, replies }: Thread,
  id: string,
): { deletedIds: string[]; clearedIds: string[] } => {
  if (id !== root.id) {
    const isEmptyAfter =
      !root.text && replies.every((reply) => reply.id === id);
    return { deletedIds: isEmptyAfter ? [id, root.id] : [id], clearedIds: [] };
  }
  return replies.length
    ? { deletedIds: [], clearedIds: [id] }
    : { deletedIds: [id], clearedIds: [] };
};

/** What to do to delete all that someone wrote. */
export const getDeletionByAuthor = (
  threads: readonly Thread[],
  authorId: string,
) => {
  const deletedIds: string[] = [];
  const clearedIds: string[] = [];
  for (const { root, replies } of threads) {
    const kept = replies.filter((reply) => reply.authorId !== authorId);
    deletedIds.push(
      ...replies
        .filter((reply) => reply.authorId === authorId)
        .map(({ id }) => id),
    );
    if (!kept.length && (root.authorId === authorId || !root.text)) {
      deletedIds.push(root.id);
    } else if (root.authorId === authorId && root.text) {
      clearedIds.push(root.id);
    }
  }
  return { deletedIds, clearedIds };
};
