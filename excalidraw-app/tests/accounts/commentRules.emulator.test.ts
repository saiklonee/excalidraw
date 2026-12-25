/**
 * Who can do what with comments, as in firebase-accounts/firestore.rules. Runs
 * against the emulator: see firebase-accounts/README.md.
 */
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from "firebase/firestore";

import { createStore } from "../../accounts/store";

import {
  connectFirestore,
  FIRESTORE_EMULATOR,
  newAnonymousUid,
  newUid,
} from "./emulator";

const denied = { code: "permission-denied" };

vi.setConfig({ testTimeout: 30_000 });

(FIRESTORE_EMULATOR ? describe : describe.skip)("the rules of comments", () => {
  const setup = async (share: string | null) => {
    const uid = newUid();
    const db = connectFirestore(uid);
    const id = await createStore(db, uid).createDrawing("Plan", null, {
      json: "{}",
      imageIds: [],
    });
    const path = `users/${uid}/drawings/${id}`;
    if (share) {
      await updateDoc(doc(db, path), { share });
    }
    const guestUid = newAnonymousUid();
    const otherUid = newUid();
    return {
      path,
      owner: { uid, db },
      guest: { uid: guestUid, db: connectFirestore(guestUid) },
      other: { uid: otherUid, db: connectFirestore(otherUid) },
      nobody: { uid: "nobody", db: connectFirestore(null) },
    };
  };

  const pin = (authorId: string) => ({
    threadId: null,
    authorId,
    authorName: "Ann",
    text: "Hello",
    createdAt: serverTimestamp(),
    isResolved: false,
    x: 1,
    y: 2.5,
  });
  const reply = (authorId: string, threadId: string) => ({
    threadId,
    authorId,
    authorName: "Ann",
    text: "Hello",
    createdAt: serverTimestamp(),
  });

  it("should let nobody but the owner see them unless they may comment", async () => {
    for (const share of [null, "view"]) {
      const { path, owner, ...others } = await setup(share);
      await setDoc(doc(owner.db, `${path}/comments/a`), pin(owner.uid));
      await setDoc(doc(owner.db, `${path}/comments/b`), reply(owner.uid, "a"));
      expect(
        (await getDocs(collection(owner.db, `${path}/comments`))).size,
      ).toBe(2);
      for (const { uid, db } of Object.values(others)) {
        await expect(
          getDocs(collection(db, `${path}/comments`)),
        ).rejects.toMatchObject(denied);
        await expect(
          getDoc(doc(db, `${path}/comments/a`)),
        ).rejects.toMatchObject(denied);
        await expect(
          setDoc(doc(db, `${path}/comments/c`), pin(uid)),
        ).rejects.toMatchObject(denied);
        await expect(
          updateDoc(doc(db, `${path}/comments/a`), { isResolved: true }),
        ).rejects.toMatchObject(denied);
        await expect(
          deleteDoc(doc(db, `${path}/comments/a`)),
        ).rejects.toMatchObject(denied);
        await expect(
          updateDoc(doc(db, path), { commentedAt: serverTimestamp() }),
        ).rejects.toMatchObject(denied);
      }
    }
  });

  it("should let whoever has the link comment, and not change the drawing", async () => {
    const { path, owner, guest, other, nobody } = await setup("comment");
    for (const { uid, db } of [guest, other]) {
      const batch = writeBatch(db);
      batch.set(doc(db, `${path}/comments/${uid.slice(-5)}`), {
        ...pin(uid),
        element: { id: "shape", x: 0.5, y: 1 },
      });
      batch.update(doc(db, path), { commentedAt: serverTimestamp() });
      await batch.commit();
      for (const change of [
        { name: "x" },
        { share: "edit" },
        { callURL: "https://example.com" },
        { commentedAt: Timestamp.fromMillis(1) },
        { commentedAt: deleteField() },
        { commentedAt: serverTimestamp(), name: "x" },
        { revision: 2, updatedAt: serverTimestamp() },
      ]) {
        await expect(updateDoc(doc(db, path), change)).rejects.toMatchObject(
          denied,
        );
      }
      await expect(
        deleteDoc(doc(db, `${path}/chunks/0`)),
      ).rejects.toMatchObject(denied);
    }
    expect((await getDoc(doc(owner.db, path))).data()).toHaveProperty(
      "commentedAt",
    );
    // reading takes no identity, but writing does
    const comments = await getDocs(collection(nobody.db, `${path}/comments`));
    expect(comments.size).toBe(2);
    await expect(
      setDoc(doc(nobody.db, `${path}/comments/x`), pin("nobody")),
    ).rejects.toMatchObject(denied);
    await expect(
      updateDoc(doc(nobody.db, path), { commentedAt: serverTimestamp() }),
    ).rejects.toMatchObject(denied);
  });

  it("should refuse comments that aren't as they should be", async () => {
    const { path, guest, other } = await setup("edit");
    const { uid, db } = guest;
    const ref = doc(db, `${path}/comments/new`);
    await setDoc(doc(db, `${path}/comments/pin`), pin(uid));
    await setDoc(doc(db, `${path}/comments/reply`), reply(uid, "pin"));
    for (const comment of [
      pin(other.uid),
      { ...pin(uid), text: "" },
      { ...pin(uid), text: "x".repeat(2001) },
      { ...pin(uid), text: 1 },
      { ...pin(uid), authorName: "" },
      { ...pin(uid), authorName: "x".repeat(51) },
      { ...pin(uid), createdAt: Timestamp.fromMillis(1) },
      { ...pin(uid), isResolved: true },
      { ...pin(uid), x: "1" },
      { ...pin(uid), extra: 1 },
      { ...pin(uid), editedAt: serverTimestamp() },
      { ...pin(uid), element: { id: "a", x: 0, y: 0, z: 0 } },
      { ...pin(uid), element: { id: "x".repeat(101), x: 0, y: 0 } },
      { ...reply(uid, "pin"), isResolved: false },
      { ...reply(uid, "pin"), x: 1, y: 1 },
      reply(uid, "missing"),
      reply(uid, "reply"),
      reply(uid, "../../.."),
    ]) {
      await expect(setDoc(ref, comment)).rejects.toMatchObject(denied);
    }
    await setDoc(ref, { ...pin(uid), text: "x".repeat(2000) });
  });

  it("should let people change and delete their own only", async () => {
    const { path, owner, guest, other } = await setup("comment");
    const comments = `${path}/comments`;
    await setDoc(doc(guest.db, `${comments}/a`), pin(guest.uid));
    await setDoc(doc(owner.db, `${comments}/b`), reply(owner.uid, "a"));
    const edit = (text: string) => ({ text, editedAt: serverTimestamp() });

    await updateDoc(doc(guest.db, `${comments}/a`), edit("Changed"));
    for (const change of [
      edit("x".repeat(2001)),
      { text: "Secretly" },
      { ...edit("x"), authorName: "Owner" },
      { ...edit("x"), createdAt: serverTimestamp() },
      { x: 5 },
      { isResolved: "yes" },
      { authorId: other.uid },
    ]) {
      await expect(
        updateDoc(doc(guest.db, `${comments}/a`), change),
      ).rejects.toMatchObject(denied);
    }
    for (const { db } of [guest, other]) {
      await expect(
        updateDoc(doc(db, `${comments}/b`), edit("x")),
      ).rejects.toMatchObject(denied);
      await expect(
        updateDoc(doc(db, `${comments}/b`), edit("")),
      ).rejects.toMatchObject(denied);
      await expect(deleteDoc(doc(db, `${comments}/b`))).rejects.toMatchObject(
        denied,
      );
    }
    await expect(
      deleteDoc(doc(other.db, `${comments}/a`)),
    ).rejects.toMatchObject(denied);

    // everyone who can comment
    await updateDoc(doc(other.db, `${comments}/a`), { isResolved: true });
    await updateDoc(doc(guest.db, `${comments}/a`), { isResolved: false });
    await expect(
      updateDoc(doc(owner.db, `${comments}/b`), { isResolved: true }),
    ).rejects.toMatchObject(denied);

    // the owner can remove what's said, but not say something in their name
    await expect(
      updateDoc(doc(owner.db, `${comments}/a`), edit("I agree")),
    ).rejects.toMatchObject(denied);
    await updateDoc(doc(owner.db, `${comments}/a`), edit(""));
    await deleteDoc(doc(owner.db, `${comments}/a`));
  });

  it("should end with sharing", async () => {
    const { path, owner, guest } = await setup("comment");
    const ref = doc(guest.db, `${path}/comments/a`);
    await setDoc(ref, pin(guest.uid));
    await updateDoc(doc(owner.db, path), { share: "view" });
    await expect(getDoc(ref)).rejects.toMatchObject(denied);
    await expect(
      updateDoc(ref, { text: "x", editedAt: serverTimestamp() }),
    ).rejects.toMatchObject(denied);
    await expect(deleteDoc(ref)).rejects.toMatchObject(denied);
  });

  it("should take only safe call links", async () => {
    const { path, owner } = await setup("view");
    const ref = doc(owner.db, path);
    await updateDoc(ref, { callURL: "https://meet.google.com/abc" });
    for (const callURL of [
      "http://example.com",
      ["java", "script:alert(1)//https://"].join(""),
      " https://example.com",
      `https://${"x".repeat(500)}`,
      1,
      "",
    ]) {
      await expect(updateDoc(ref, { callURL })).rejects.toMatchObject(denied);
    }
    await updateDoc(ref, { callURL: deleteField() });
  });

  it("should keep to oneself what one has seen", async () => {
    const { owner, guest, other } = await setup("comment");
    const path = `users/${owner.uid}/seenComments/a`;
    await setDoc(doc(owner.db, path), { seenAt: serverTimestamp() });
    await expect(
      setDoc(doc(owner.db, path), { seenAt: Timestamp.fromMillis(1) }),
    ).rejects.toMatchObject(denied);
    for (const { db } of [guest, other]) {
      await expect(getDoc(doc(db, path))).rejects.toMatchObject(denied);
      await expect(deleteDoc(doc(db, path))).rejects.toMatchObject(denied);
    }
  });

  it("should give those without an account nothing of their own", async () => {
    const uid = newAnonymousUid();
    const db = connectFirestore(uid);
    const store = createStore(db, uid);
    await expect(store.createFolder("x", null)).rejects.toMatchObject(denied);
    await expect(store.setDisplayName("x")).rejects.toMatchObject(denied);
    await expect(
      store.createDrawing("x", null, { json: "{}", imageIds: [] }),
    ).rejects.toMatchObject(denied);
    await expect(
      setDoc(doc(db, `users/${uid}/seenComments/a`), {
        seenAt: serverTimestamp(),
      }),
    ).rejects.toMatchObject(denied);
  });
});
