/**
 * Reads and writes the comments of a drawing in Firestore. Who can do what is in
 * firebase-accounts/firestore.rules.
 *
 * As in store.ts all writes are transactions, which fail while offline.
 */
import {
  collection,
  doc,
  getCountFromServer,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
} from "firebase/firestore";

import type { DocumentSnapshot, Firestore } from "firebase/firestore";

import type { Comment, Pin, SpaceType } from "../types";

export const COMMENT_MAX_LENGTH = 2000;
export const AUTHOR_NAME_MAX_LENGTH = 50;

const MAX_WRITES_PER_TRANSACTION = 400;

const toMillis = (value: unknown) =>
  value instanceof Timestamp ? value.toMillis() : Date.now();

const toComment = (snapshot: DocumentSnapshot): Comment => {
  const data = snapshot.data()!;
  return {
    id: snapshot.id,
    threadId: data.threadId,
    authorId: data.authorId,
    authorName: data.authorName,
    text: data.text,
    createdAt: toMillis(data.createdAt),
    editedAt: data.editedAt ? toMillis(data.editedAt) : null,
    pin:
      data.threadId === null
        ? { x: data.x, y: data.y, element: data.element ?? null }
        : null,
    isResolved: data.isResolved ?? false,
  };
};

export type Author = { id: string; name: string };

export type CommentStore = ReturnType<typeof createCommentStore>;

export const createCommentStore = (
  db: Firestore,
  space: { type: SpaceType; id: string },
  drawingId: string,
) => {
  const drawingRef = doc(db, space.type, space.id, "drawings", drawingId);
  const commentsRef = collection(drawingRef, "comments");

  const add = async (author: Author, text: string, data: object) => {
    const ref = doc(commentsRef);
    await runTransaction(db, async (transaction) => {
      transaction.set(ref, {
        ...data,
        authorId: author.id,
        authorName: author.name.slice(0, AUTHOR_NAME_MAX_LENGTH),
        text,
        createdAt: serverTimestamp(),
      });
      transaction.update(drawingRef, { commentedAt: serverTimestamp() });
    });
    return ref.id;
  };

  return {
    watch: (
      onComments: (comments: Comment[]) => void,
      onError: (error: Error) => void,
    ) =>
      onSnapshot(
        commentsRef,
        (snapshot) => onComments(snapshot.docs.map(toComment)),
        onError,
      ),

    count: async (after: number) =>
      (
        await getCountFromServer(
          query(
            commentsRef,
            where("createdAt", ">", Timestamp.fromMillis(after)),
          ),
        )
      ).data().count,

    addThread: (author: Author, text: string, { x, y, element }: Pin) =>
      add(author, text, {
        threadId: null,
        isResolved: false,
        x,
        y,
        ...(element && { element }),
      }),

    reply: (author: Author, text: string, threadId: string) =>
      add(author, text, { threadId }),

    /** Without text it's shown as deleted. */
    setText: (id: string, text: string) =>
      runTransaction(db, async (transaction) => {
        transaction.update(doc(commentsRef, id), {
          text,
          editedAt: serverTimestamp(),
        });
      }),

    setResolved: (threadId: string, isResolved: boolean) =>
      runTransaction(db, async (transaction) => {
        transaction.update(doc(commentsRef, threadId), { isResolved });
      }),

    async delete(ids: readonly string[]) {
      for (let i = 0; i < ids.length; i += MAX_WRITES_PER_TRANSACTION) {
        await runTransaction(db, async (transaction) => {
          for (const id of ids.slice(i, i + MAX_WRITES_PER_TRANSACTION)) {
            transaction.delete(doc(commentsRef, id));
          }
        });
      }
    },
  };
};
