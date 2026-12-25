/** Runs against the Firestore emulator, see firebase-accounts/README.md. */
import { collection, getDocs } from "firebase/firestore";

import { createCommentStore } from "../../accounts/comments/commentStore";
import { createStore } from "../../accounts/store";

import {
  connectFirestore,
  FIRESTORE_EMULATOR,
  newAnonymousUid,
  newUid,
} from "./emulator";

import type { Comment, Drawing, Share } from "../../accounts/types";

vi.setConfig({ testTimeout: 30_000 });

const pin = { x: 1, y: 2, element: { id: "shape", x: 0.5, y: 0.5 } };

(FIRESTORE_EMULATOR ? describe : describe.skip)("comments", () => {
  const setup = async (share: Share | null) => {
    const uid = newUid();
    const db = connectFirestore(uid);
    const store = createStore(db, uid);
    const drawingId = await store.createDrawing("Plan", null, {
      json: "{}",
      imageIds: [],
    });
    if (share) {
      await store.setShare(drawingId, share);
    }
    const space = { type: "users" as const, id: uid };
    const guestId = newAnonymousUid();
    return {
      store,
      drawingId,
      owner: { id: uid, name: "Alice" },
      comments: createCommentStore(db, space, drawingId),
      guest: { id: guestId, name: "Bob" },
      guestComments: createCommentStore(
        connectFirestore(guestId),
        space,
        drawingId,
      ),
    };
  };

  const read = (store: ReturnType<typeof createCommentStore>) =>
    new Promise<Comment[]>((resolve, reject) => {
      const stop = store.watch((comments) => {
        setTimeout(() => stop());
        resolve(comments);
      }, reject);
    });

  const readDrawing = (
    store: ReturnType<typeof createStore>,
    drawingId: string,
  ) =>
    new Promise<Drawing>((resolve, reject) => {
      const stop = store.watchDrawings((drawings) => {
        const drawing = drawings.find(({ id }) => id === drawingId);
        if (drawing) {
          setTimeout(() => stop());
          resolve(drawing);
        }
      }, reject);
    });

  it("should keep a conversation, and count what's new", async () => {
    const { comments, guestComments, owner, guest, store, drawingId } =
      await setup("comment");
    expect((await readDrawing(store, drawingId)).commentedAt).toBeNull();
    const threadId = await guestComments.addThread(guest, "Why red?", pin);
    const { commentedAt } = await readDrawing(store, drawingId);
    expect(commentedAt).toBeGreaterThan(0);
    expect(await comments.count(0)).toBe(1);
    await store.setCommentsSeen(drawingId);
    const seenAt = await new Promise<number>((resolve, reject) =>
      store.watchSeenComments((seen) => {
        if (seen.has(drawingId)) {
          resolve(seen.get(drawingId)!);
        }
      }, reject),
    );
    expect(seenAt).toBeGreaterThanOrEqual(commentedAt!);
    expect(await comments.count(seenAt)).toBe(0);

    await comments.reply(owner, "No reason", threadId);
    await guestComments.setText(threadId, "Why blue?");
    await guestComments.setResolved(threadId, true);
    const list = await read(guestComments);
    expect(list).toHaveLength(2);
    expect(list.find(({ id }) => id === threadId)).toMatchObject({
      threadId: null,
      authorName: "Bob",
      text: "Why blue?",
      pin,
      isResolved: true,
      editedAt: expect.any(Number),
    });
    expect(list.find(({ id }) => id !== threadId)).toMatchObject({
      threadId,
      authorName: "Alice",
      pin: null,
      isResolved: false,
      editedAt: null,
    });
  });

  it("should end as the link only lets others look", async () => {
    const { comments, guestComments, owner, guest, store, drawingId } =
      await setup("comment");
    const id = await comments.addThread(owner, "Mine", {
      ...pin,
      element: null,
    });
    await expect(guestComments.setText(id, "Not mine")).rejects.toThrow();
    await store.setShare(drawingId, "view");
    await expect(
      guestComments.reply(guest, "Still here?", id),
    ).rejects.toThrow();
    await expect(read(guestComments)).rejects.toThrow();
    expect(await read(comments)).toHaveLength(1);
  });

  it("should let the owner clear away what others wrote", async () => {
    const { comments, guestComments, guest } = await setup("edit");
    const ids = await Promise.all(
      ["1", "2", "3"].map((text) => guestComments.addThread(guest, text, pin)),
    );
    await comments.setText(ids[0], "");
    await comments.delete(ids.slice(1));
    expect((await read(comments)).map(({ text }) => text)).toEqual([""]);
  });

  it("should delete comments with their drawing", async () => {
    const { comments, owner, store, drawingId } = await setup("comment");
    const id = await comments.addThread(owner, "Bye", pin);
    await comments.reply(owner, "Bye bye", id);
    await store.trash("drawing", drawingId);
    await store.deleteTrashed(new Set([drawingId]));
    // not what `store` still remembers
    const { docs } = await getDocs(
      collection(
        connectFirestore(owner.id),
        `users/${owner.id}/drawings/${drawingId}/comments`,
      ),
    );
    expect(docs).toEqual([]);
  });

  it("should keep the call link until it's removed", async () => {
    const { store, drawingId } = await setup("view");
    await store.setCallURL(drawingId, "https://meet.google.com/abc");
    expect((await readDrawing(store, drawingId)).callURL).toBe(
      "https://meet.google.com/abc",
    );
    await store.setCallURL(drawingId, null);
    expect((await readDrawing(store, drawingId)).callURL).toBeNull();
  });
});
