import { useEffect, useMemo, useState } from "react";

import { db, identify, watchAuthorId } from "../firebaseAccounts";

import { createCommentStore } from "./commentStore";
import { getDeletion, getDeletionByAuthor, getThreads } from "./threads";

import type { AccountStore } from "../store";
import type { Comment, Pin } from "../types";
import type { Thread } from "./threads";

/** The comments of the open drawing, and what can be done with them. */
export const useComments = ({
  store,
  drawingId,
  isOn,
  authorName,
  commentedAt,
  seenStore,
}: {
  store: AccountStore;
  drawingId: string;
  /** whether they may see and write comments */
  isOn: boolean;
  authorName: string;
  /** when the last one was written */
  commentedAt: number | null;
  /** of the account they're signed in with, which keeps what they've seen */
  seenStore: AccountStore | null;
}) => {
  const commentStore = useMemo(
    () =>
      createCommentStore(db, { type: store.space, id: store.id }, drawingId),
    [store, drawingId],
  );
  /** `null` until they're there */
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [authorId, setAuthorId] = useState<string | null>(null);

  useEffect(() => watchAuthorId(setAuthorId), []);

  useEffect(() => {
    setComments(null);
    if (isOn) {
      return commentStore.watch(setComments, (error) => {
        // e.g. as sharing was changed, which arrives here as well
        console.error(error);
        setComments(null);
      });
    }
  }, [isOn, commentStore]);

  const areShown = comments !== null;
  useEffect(() => {
    if (!areShown || !commentedAt || !seenStore) {
      return;
    }
    const markSeen = () => {
      if (document.visibilityState === "visible") {
        document.removeEventListener("visibilitychange", markSeen);
        // else they're still new in the dashboard, which does no harm
        seenStore.setCommentsSeen(drawingId).catch(console.error);
      }
    };
    document.addEventListener("visibilitychange", markSeen);
    markSeen();
    return () => document.removeEventListener("visibilitychange", markSeen);
  }, [areShown, commentedAt, seenStore, drawingId]);

  const threads = useMemo(() => getThreads(comments ?? []), [comments]);

  const applyDeletion = async ({
    deletedIds,
    clearedIds,
  }: {
    deletedIds: string[];
    clearedIds: string[];
  }) => {
    await Promise.all(clearedIds.map((id) => commentStore.setText(id, "")));
    await commentStore.delete(deletedIds);
  };

  const getAuthor = async () => ({ id: await identify(), name: authorName });

  return {
    isOn,
    threads,
    authorId,
    addThread: async (text: string, pin: Pin) =>
      commentStore.addThread(await getAuthor(), text, pin),
    reply: async (text: string, threadId: string) =>
      commentStore.reply(await getAuthor(), text, threadId),
    edit: commentStore.setText,
    setResolved: async (threadId: string, isResolved: boolean) => {
      await identify();
      await commentStore.setResolved(threadId, isResolved);
    },
    remove: (thread: Thread, id: string) =>
      applyDeletion(getDeletion(thread, id)),
    /** For those who can edit the drawing's place. */
    removeThread: ({ root, replies }: Thread) =>
      commentStore.delete([root, ...replies].map(({ id }) => id)),
    removeAllBy: (authorId: string) =>
      applyDeletion(getDeletionByAuthor(threads, authorId)),
  };
};

export type Comments = ReturnType<typeof useComments>;
