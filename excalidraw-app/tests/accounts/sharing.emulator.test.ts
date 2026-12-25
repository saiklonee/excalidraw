/**
 * Who can do what with a shared drawing. Runs against the emulators, with the
 * real security rules: see firebase-accounts/README.md.
 */
import { get, ref, remove, set } from "firebase/database";
import {
  Bytes,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";

import type { FileId } from "@excalidraw/element/types";

import { createStore } from "../../accounts/store";

import {
  connectDatabase,
  connectFirestore,
  createImage,
  DATABASE_EMULATOR,
  FIRESTORE_EMULATOR,
  newUid,
} from "./emulator";

import type { Share } from "../../accounts/types";

const denied = { code: "permission-denied" };

vi.setConfig({ testTimeout: 30_000 });

const save = (baseRevision: number, json: string, imageIds: string[] = []) => ({
  json,
  imageIds,
  baseRevision,
  saveId: Math.random().toString(36),
  previousSaveIds: [],
});

(FIRESTORE_EMULATOR ? describe : describe.skip)("shared drawings", () => {
  const setup = async (share: Share | null) => {
    const uid = newUid();
    const db = connectFirestore(uid);
    const store = createStore(db, uid);
    await store.saveImage(createImage("img", 2_000_000));
    await store.saveImage(createImage("secret"));
    const id = await store.createDrawing("Plan", "folder", {
      json: "mine",
      imageIds: ["img"],
    });
    if (share) {
      await store.setShare(id, share);
    }
    const guestDb = connectFirestore(null);
    return {
      uid,
      id,
      db,
      store,
      guestDb,
      guest: createStore(guestDb, uid),
      someone: createStore(connectFirestore(newUid()), uid),
    };
  };

  it("should let whoever has the link view, and no more", async () => {
    const { uid, id, store, guest, someone, guestDb } = await setup("view");
    for (const other of [guest, someone]) {
      const { drawing, json } = await other.loadScene(id);
      expect(json).toBe("mine");
      expect(drawing).toMatchObject({ name: "Plan", share: "view" });
      expect(
        (await other.loadSharedImage("img" as FileId, id))!.dataURL,
      ).toEqual(createImage("img", 2_000_000).dataURL);

      await expect(
        other.saveScene(id, save(1, "theirs")),
      ).rejects.toMatchObject(denied);
      await expect(
        other.saveImage(createImage("new"), id),
      ).rejects.toMatchObject(denied);
      // nothing else of the account
      await expect(other.listDrawings()).rejects.toMatchObject(denied);
      await expect(other.listFolders()).rejects.toMatchObject(denied);
      await expect(other.getDisplayName()).rejects.toMatchObject(denied);
      await expect(other.loadImage("img" as FileId)).rejects.toMatchObject(
        denied,
      );
      await expect(other.rename("drawing", id, "x")).rejects.toMatchObject(
        denied,
      );
    }
    // the chunks as well, without the drawing
    const chunk = doc(guestDb, `users/${uid}/drawings/${id}/chunks/0`);
    await expect(deleteDoc(chunk)).rejects.toMatchObject(denied);
    await expect(
      setDoc(chunk, {
        data: Bytes.fromUint8Array(new Uint8Array(3)),
        revision: 1,
      }),
    ).rejects.toMatchObject(denied);
    expect((await store.loadScene(id)).json).toBe("mine");
  });

  it("should let whoever has the link save when they can edit", async () => {
    const { uid, id, store, guest, someone, guestDb } = await setup("edit");
    await guest.saveImage(createImage("new"), id);
    expect(await guest.saveScene(id, save(1, "theirs", ["img", "new"]))).toBe(
      2,
    );
    expect(await someone.saveScene(id, save(2, "someone's", ["new"]))).toBe(3);
    const { drawing, json } = await store.loadScene(id);
    expect(json).toBe("someone's");
    expect(drawing).toMatchObject({ name: "Plan", parentId: "folder" });
    expect((await store.loadImage("new" as FileId, id))!.dataURL).toEqual(
      createImage("new").dataURL,
    );

    const ref = doc(guestDb, `users/${uid}/drawings/${id}`);
    for (const change of [
      { name: "x" },
      { parentId: null },
      { share: "view" },
      { revision: 9, updatedAt: serverTimestamp() },
      { revision: 4, updatedAt: serverTimestamp(), name: "x" },
      { revision: 4, updatedAt: serverTimestamp(), beforeSharing: null },
    ]) {
      await expect(updateDoc(ref, change)).rejects.toMatchObject(denied);
    }
    await expect(deleteDoc(ref)).rejects.toMatchObject(denied);
    await expect(deleteDoc(doc(ref, "images/img"))).rejects.toMatchObject(
      denied,
    );
    await expect(
      setDoc(doc(ref, "images/img/chunks/0"), {
        data: Bytes.fromUint8Array(new Uint8Array(3)),
        revision: 1,
      }),
    ).rejects.toMatchObject(denied);
    for (const path of ["backup", "beforeSharing"]) {
      await expect(getDocs(collection(ref, path))).rejects.toMatchObject(
        denied,
      );
      await expect(deleteDoc(doc(ref, path, "0"))).rejects.toMatchObject(
        denied,
      );
    }
    await expect(guest.setShare(id, "edit")).rejects.toMatchObject(denied);
  });

  it("should shut others out once sharing is off", async () => {
    const { id, store, guest } = await setup("edit");
    const drawings: unknown[] = [];
    const error = new Promise((resolve) =>
      guest.watchDrawing(id, (drawing) => drawings.push(drawing), resolve),
    );
    await vi.waitFor(() => expect(drawings).toHaveLength(1));
    await store.setShare(id, null);
    // also those who have it open
    expect(await error).toMatchObject(denied);
    await expect(guest.loadScene(id)).rejects.toMatchObject(denied);
    await expect(guest.saveScene(id, save(1, "x"))).rejects.toMatchObject(
      denied,
    );
    await expect(
      guest.loadSharedImage("img" as FileId, id),
    ).rejects.toMatchObject(denied);
    expect((await store.loadScene(id)).drawing.share).toBe(null);
  });

  it("should keep the version from before editing was turned on", async () => {
    const { id, store, guest } = await setup("view");
    expect((await store.loadScene(id)).drawing.beforeSharing).toBe(null);
    await store.setShare(id, "edit");
    await guest.saveScene(id, save(1, "spoiled"));
    // it's on already
    await store.setShare(id, "edit");
    const { beforeSharing } = (await store.loadScene(id)).drawing;
    expect(beforeSharing).toMatchObject({ revision: 1, imageIds: ["img"] });
    expect(await store.loadBeforeSharing(id, 1)).toBe("mine");
    // still there afterwards
    await store.setShare(id, null);
    expect(await store.loadBeforeSharing(id, 1)).toBe("mine");
  });

  it("should finish an image upload that was cut short", async () => {
    const { uid, id, guest, guestDb } = await setup("edit");
    await setDoc(doc(guestDb, `users/${uid}/drawings/${id}/images/part`), {
      mimeType: "image/png",
      chunkCount: 1,
      createdAt: serverTimestamp(),
    });
    expect(await guest.loadSharedImage("part" as FileId, id)).toBe(null);
    await guest.saveImage(createImage("part"), id);
    expect(await guest.loadSharedImage("part" as FileId, id)).not.toBe(null);
  });

  it("should leave nothing behind when deleted", async () => {
    const { uid, id, db, store } = await setup("edit");
    const kept = await store.createDrawing("Other", null, {
      json: "{}",
      imageIds: [],
    });
    await store.trash("drawing", id);
    await store.deleteTrashed(new Set([id]));
    const drawing = `users/${uid}/drawings/${id}`;
    for (const path of [
      "chunks",
      "beforeSharing",
      "images",
      "images/img/chunks",
    ]) {
      expect((await getDocs(collection(db, `${drawing}/${path}`))).size).toBe(
        0,
      );
    }
    await store.setShare(kept, "edit");
    await store.saveImage(createImage("x"), kept);
    await store.deleteEverything();
    const other = `users/${uid}/drawings/${kept}`;
    expect((await getDoc(doc(db, other))).exists()).toBe(false);
    expect((await getDocs(collection(db, `${other}/images`))).size).toBe(0);
  });
});

(DATABASE_EMULATOR ? describe : describe.skip)("live updates", () => {
  const setup = async (access: Share | null) => {
    const uid = newUid();
    const path = `live/${uid}/drawing`;
    const owner = connectDatabase(uid);
    if (access) {
      await set(ref(owner, `${path}/access`), access);
    }
    return {
      uid,
      path,
      owner,
      guest: connectDatabase(null),
      someone: connectDatabase(newUid()),
    };
  };
  const refused = /permission.denied/i;
  const element = (version: number, nonce = 1) => ({
    version,
    nonce,
    json: "{}",
  });
  const member = { name: "Bob", canEdit: false, joinedAt: 1 };

  it("should be closed to others unless shared", async () => {
    const { uid, path, guest, someone } = await setup(null);
    for (const db of [guest, someone]) {
      for (const place of ["/", "live", `live/${uid}`, path]) {
        await expect(get(ref(db, place))).rejects.toThrow(refused);
      }
      await expect(set(ref(db, `${path}/access`), "edit")).rejects.toThrow(
        refused,
      );
      await expect(set(ref(db, `${path}/members/b`), member)).rejects.toThrow(
        refused,
      );
      await expect(
        set(ref(db, `${path}/elements/a`), element(1)),
      ).rejects.toThrow(refused);
    }
  });

  it("should let viewers see and be seen, and no more", async () => {
    const { uid, path, owner, guest } = await setup("view");
    await set(ref(owner, `${path}/elements/a`), element(1));
    expect((await get(ref(guest, path))).child("elements/a/json").val()).toBe(
      "{}",
    );
    await set(ref(guest, `${path}/members/b`), member);
    for (const [place, value] of [
      ["access", "edit"],
      ["elements/a", element(2)],
      ["elements/a", null],
      ["pointers/b", "{}"],
      ["members/b", { ...member, canEdit: true }],
      ["members/b", { ...member, isOwner: true }],
      ["members/b", { ...member, name: "x".repeat(51) }],
      ["members/b", { ...member, joinedAt: Date.now() + 1e9 }],
      ["other", 1],
      ["", null],
    ] as const) {
      await expect(set(ref(guest, `${path}/${place}`), value)).rejects.toThrow(
        refused,
      );
    }
    await expect(get(ref(guest, `live/${uid}`))).rejects.toThrow(refused);
    await expect(get(ref(guest, `live/${uid}/other`))).rejects.toThrow(refused);
  });

  it("should not let an older version replace a newer one", async () => {
    const { path, owner, guest } = await setup("edit");
    const a = `${path}/elements/a`;
    await set(ref(guest, `${path}/members/b`), { ...member, canEdit: true });
    await set(ref(guest, a), element(3, 5));
    await expect(set(ref(owner, a), element(2, 1))).rejects.toThrow(refused);
    await expect(set(ref(owner, a), element(3, 6))).rejects.toThrow(refused);
    await set(ref(owner, a), element(3, 4));
    await set(ref(guest, a), element(4, 9));
    await expect(
      set(ref(guest, a), { ...element(5), extra: 1 }),
    ).rejects.toThrow(refused);
    await remove(ref(guest, a));
  });

  it("should shut others out once the owner removes it", async () => {
    const { uid, path, owner, guest } = await setup("edit");
    await set(ref(guest, `${path}/elements/a`), element(1));
    await remove(ref(owner, path));
    await expect(get(ref(guest, path))).rejects.toThrow(refused);
    await expect(
      set(ref(guest, `${path}/elements/a`), element(2)),
    ).rejects.toThrow(refused);
    // when deleting the account
    await remove(ref(owner, `live/${uid}`));
  });
});
