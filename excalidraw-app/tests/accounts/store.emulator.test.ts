/**
 * Runs against the Firestore emulator, with the real security rules. Skipped
 * without it: see firebase-accounts/README.md.
 */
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

import {
  createStore,
  DrawingMissingError,
  ImageTooLargeError,
  RevisionConflictError,
} from "../../accounts/store";

import {
  connectFirestore as connect,
  createImage as image,
  FIRESTORE_EMULATOR,
  newUid,
} from "./emulator";

import type { Drawing, Folder } from "../../accounts/types";

const first = <T>(
  watch: (onItems: (items: T[]) => void, onError: (e: Error) => void) => any,
) =>
  new Promise<T[]>((resolve, reject) => {
    const stop = watch((items) => {
      setTimeout(() => stop());
      resolve(items);
    }, reject);
  });

const save = (
  baseRevision: number,
  json = "{}",
  other: Partial<
    Parameters<ReturnType<typeof createStore>["saveScene"]>[1]
  > = {},
) => ({
  json,
  imageIds: [],
  baseRevision,
  saveId: Math.random().toString(36),
  previousSaveIds: [],
  ...other,
});

vi.setConfig({ testTimeout: 30_000 });

(FIRESTORE_EMULATOR ? describe : describe.skip)("account store", () => {
  const setup = () => {
    const uid = newUid();
    const db = connect(uid);
    return { uid, db, store: createStore(db, uid) };
  };

  describe("rules", () => {
    it("should keep others out of an account", async () => {
      const { uid, store } = setup();
      const id = await store.createDrawing("Secret", null, {
        json: "{}",
        imageIds: [],
      });
      await store.saveImage(image("img"));
      await store.setDisplayName("Alice");

      for (const db of [connect(newUid()), connect(null)]) {
        const denied = { code: "permission-denied" };
        const user = doc(db, "users", uid);
        const drawing = doc(user, "drawings", id);
        await expect(getDoc(user)).rejects.toMatchObject(denied);
        await expect(getDoc(drawing)).rejects.toMatchObject(denied);
        await expect(
          getDocs(collection(user, "drawings")),
        ).rejects.toMatchObject(denied);
        await expect(
          getDocs(collection(drawing, "chunks")),
        ).rejects.toMatchObject(denied);
        await expect(getDoc(doc(user, "images/img"))).rejects.toMatchObject(
          denied,
        );
        await expect(
          updateDoc(drawing, { name: "Mine" }),
        ).rejects.toMatchObject(denied);
        await expect(deleteDoc(drawing)).rejects.toMatchObject(denied);
        await expect(
          setDoc(doc(user, "folders/new"), {
            name: "x",
            parentId: null,
            updatedAt: serverTimestamp(),
          }),
        ).rejects.toMatchObject(denied);
        await expect(getDocs(collection(db, "users"))).rejects.toMatchObject(
          denied,
        );
        await expect(
          setDoc(doc(db, "elsewhere/x"), { a: 1 }),
        ).rejects.toMatchObject(denied);
      }
    });

    it("should refuse documents that aren't what the app writes", async () => {
      const { uid, db, store } = setup();
      const denied = { code: "permission-denied" };
      const user = doc(db, "users", uid);
      const id = await store.createDrawing("A", null, {
        json: "{}",
        imageIds: [],
      });
      const folder = {
        name: "x",
        parentId: null,
        updatedAt: serverTimestamp(),
      };
      // shows that it's the changes below that are refused
      await setDoc(doc(user, "folders/f"), folder);
      for (const change of [
        { name: "" },
        { name: "x".repeat(201) },
        { name: 5 },
        { parentId: 5 },
        { extra: true },
        { updatedAt: "yesterday" },
      ]) {
        await expect(
          setDoc(doc(user, "folders/g"), { ...folder, ...change }),
        ).rejects.toMatchObject(denied);
      }
      const chunk = (bytes: number) => ({
        data: Bytes.fromUint8Array(new Uint8Array(bytes)),
        revision: 1,
      });
      const chunks = `drawings/${id}/chunks`;
      await setDoc(doc(user, `${chunks}/0`), chunk(900_000));
      await expect(
        setDoc(doc(user, `${chunks}/0`), chunk(900_001)),
      ).rejects.toMatchObject(denied);
      await expect(
        setDoc(doc(user, `${chunks}/6`), chunk(1)),
      ).rejects.toMatchObject(denied);
      await expect(
        updateDoc(doc(user, `drawings/${id}`), { revision: 9 }),
      ).rejects.toMatchObject(denied);
      await expect(
        setDoc(doc(user, "other/x"), { a: 1 }),
      ).rejects.toMatchObject(denied);
    });
  });

  it("should create, rename, move and list", async () => {
    const { store } = setup();
    const folderId = await store.createFolder("Work", null);
    const id = await store.createDrawing("Plan", null, {
      json: "{}",
      imageIds: [],
    });
    await store.rename("drawing", id, "Plan B");
    await store.rename("folder", folderId, "Work 2");
    await store.move("drawing", id, folderId);
    expect(await first<Folder>(store.watchFolders)).toMatchObject([
      { id: folderId, name: "Work 2", parentId: null },
    ]);
    expect(await first<Drawing>(store.watchDrawings)).toMatchObject([
      { id, name: "Plan B", parentId: folderId, revision: 1 },
    ]);
  });

  it("should report an account that has nothing yet as empty", async () => {
    expect(await first<Drawing>(setup().store.watchDrawings)).toEqual([]);
  });

  it("should save and load drawings of changing size", async () => {
    const { store } = setup();
    const large = Array.from({ length: 200_000 }, () =>
      Math.random().toString(36),
    ).join();
    const id = await store.createDrawing("A", null, {
      json: "first",
      imageIds: [],
    });
    expect(await store.saveScene(id, save(1, large))).toBe(2);
    expect((await store.loadScene(id)).json === large).toBe(true);
    expect(await store.saveScene(id, save(2, "small"))).toBe(3);
    expect(await store.loadScene(id)).toMatchObject({
      json: "small",
      drawing: { revision: 3 },
    });
  });

  it("should refuse a save based on an older revision", async () => {
    const { store } = setup();
    const id = await store.createDrawing("A", null, {
      json: "first",
      imageIds: [],
    });
    await store.saveScene(id, save(1, "from the other tab"));
    await expect(store.saveScene(id, save(1, "from here"))).rejects.toThrow(
      RevisionConflictError,
    );
    expect((await store.loadScene(id)).json).toBe("from the other tab");
  });

  it("should let only one of two simultaneous saves through", async () => {
    const { uid, store } = setup();
    const id = await store.createDrawing("A", null, {
      json: "first",
      imageIds: [],
    });
    const results = await Promise.allSettled([
      store.saveScene(id, save(1, "one")),
      createStore(connect(uid), uid).saveScene(id, save(1, "two")),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
  });

  it("should not take its own unconfirmed save for a conflict", async () => {
    const { store } = setup();
    const id = await store.createDrawing("A", null, {
      json: "first",
      imageIds: [],
    });
    await store.saveScene(id, save(1, "answer got lost", { saveId: "lost" }));
    expect(
      await store.saveScene(id, save(1, "next", { previousSaveIds: ["lost"] })),
    ).toBe(3);
  });

  it("should tell when a drawing is gone", async () => {
    const { store } = setup();
    await expect(store.loadScene("nope")).rejects.toThrow(DrawingMissingError);
    await expect(store.saveScene("nope", save(1))).rejects.toThrow(
      DrawingMissingError,
    );
  });

  it("should give images back as they were, up to 4 MB", async () => {
    const { store } = setup();
    const large = image("large", 4 * 1024 * 1024);
    await store.saveImage(large);
    const loaded = await store.loadImage(large.id);
    expect(loaded?.mimeType).toBe("image/png");
    expect(loaded?.dataURL === large.dataURL).toBe(true);
    expect(await store.loadImage("nope" as FileId)).toBe(null);
    await expect(store.saveImage(image("x", 5_000_000))).rejects.toThrow(
      ImageTooLargeError,
    );
  });

  it("should delete a folder with its files, and images nothing uses", async () => {
    const { store } = setup();
    const parent = await store.createFolder("Parent", null);
    const child = await store.createFolder("Child", parent);
    const other = await store.createFolder("Other", null);
    for (const id of ["shared", "only", "fresh"]) {
      await store.saveImage(image(id));
    }
    const deleted = await store.createDrawing("In child", child, {
      json: "{}",
      imageIds: ["shared", "only"],
    });
    const kept = await store.createDrawing("Kept", other, {
      json: "{}",
      imageIds: ["shared"],
    });
    await store.trash("folder", parent);
    await store.deleteTrashed(new Set([parent]));
    expect(
      (await first<Folder>(store.watchFolders)).map(({ id }) => id),
    ).toEqual([other]);
    await expect(store.loadScene(deleted)).rejects.toThrow(DrawingMissingError);
    expect((await store.loadScene(kept)).json).toBe("{}");
    expect(await store.loadImage("only" as FileId)).toBe(null);
    expect(await store.loadImage("shared" as FileId)).not.toBe(null);
    // may belong to a drawing that's about to be saved
    expect(await store.loadImage("fresh" as FileId)).not.toBe(null);
  });

  describe("trash", () => {
    const EMPTY = { json: "{}", imageIds: [] };
    const denied = { code: "permission-denied" };

    it("should shut others out, and give things back", async () => {
      const { uid, store } = setup();
      const folder = await store.createFolder("Folder", null);
      const below = await store.createFolder("Below", folder);
      const alone = await store.createDrawing("Alone", null, EMPTY);
      const inside = await store.createDrawing("Inside", below, EMPTY);
      await store.setShare(alone, "view");
      await store.setShare(inside, "edit");
      const guest = createStore(connect(null), uid);
      await guest.loadScene(alone);
      await guest.loadScene(inside);

      await store.trash("drawing", alone);
      await store.trash("folder", folder);
      for (const id of [alone, inside]) {
        await expect(guest.loadScene(id)).rejects.toMatchObject(denied);
        expect(await store.isInTrash(await store.loadDrawing(id))).toBe(true);
      }
      // the mark is the server's time
      const { trashedAt } = await store.loadDrawing(alone);
      expect(Math.abs(Date.now() - trashedAt!)).toBeLessThan(60_000);

      expect(await store.restore("drawing", alone)).toBe(null);
      expect(await store.restore("folder", folder)).toBe(null);
      for (const id of [alone, inside]) {
        const drawing = await store.loadDrawing(id);
        expect(await store.isInTrash(drawing)).toBe(false);
        expect(drawing).toMatchObject({ share: null, trashedAt: null });
      }
      expect((await store.loadDrawing(inside)).parentId).toBe(below);
    });

    it("should put things at the top level if their folder isn't there", async () => {
      const { store } = setup();
      const gone = await store.createFolder("Gone", null);
      const trashed = await store.createFolder("Trashed", null);
      const inTrashed = await store.createFolder("In trashed", trashed);
      const ids = [
        await store.createDrawing("A", gone, EMPTY),
        await store.createDrawing("B", inTrashed, EMPTY),
      ];
      for (const id of ids) {
        await store.trash("drawing", id);
      }
      await store.trash("folder", gone);
      await store.trash("folder", trashed);
      // what was trashed on its own isn't deleted with the folder
      await store.deleteTrashed(new Set([gone]));
      for (const id of ids) {
        expect(await store.restore("drawing", id)).toBe(null);
        expect((await store.loadScene(id)).drawing.parentId).toBe(null);
      }
      await expect(store.restore("folder", gone)).rejects.toThrow(
        DrawingMissingError,
      );
    });

    it("should not delete what was restored meanwhile", async () => {
      const { store } = setup();
      const restored = await store.createDrawing("A", null, EMPTY);
      const folder = await store.createFolder("F", null);
      const inside = await store.createDrawing("B", folder, EMPTY);
      const other = await store.createDrawing("C", null, EMPTY);
      for (const id of [restored, other]) {
        await store.trash("drawing", id);
      }
      await store.trash("folder", folder);
      await store.restore("drawing", restored);
      await store.restore("folder", folder);

      const deleted: string[] = [];
      await store.deleteTrashed(
        new Set([restored, folder, other]),
        async (drawings) => {
          deleted.push(...drawings.map(({ id }) => id));
        },
      );
      expect(deleted).toEqual([other]);
      await store.loadScene(restored);
      await store.loadScene(inside);
      await expect(store.loadScene(other)).rejects.toThrow(DrawingMissingError);
    });

    it("should refuse what the app wouldn't write", async () => {
      const { uid, db, store } = setup();
      const id = await store.createDrawing("A", null, EMPTY);
      const drawing = doc(db, "users", uid, "drawings", id);
      const past = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
      for (const change of [
        { trashedAt: past },
        { trashedAt: true },
        { trashedAt: serverTimestamp(), share: "view" },
      ]) {
        await expect(updateDoc(drawing, change)).rejects.toMatchObject(denied);
      }
      await store.trash("drawing", id);
      await expect(store.setShare(id, "view")).rejects.toMatchObject(denied);
      // an editor that's still open can save
      await store.saveScene(id, save(1));
      expect((await store.loadDrawing(id)).trashedAt).not.toBe(null);
    });
  });

  describe("library", () => {
    const denied = { code: "permission-denied" };

    it("should be saved and loaded, whatever its size", async () => {
      const { store } = setup();
      expect(await store.loadLibrary()).toBe(null);
      const large = JSON.stringify(
        Array.from({ length: 150_000 }, () => Math.random()),
      );
      let revision = 0;
      for (const json of [large, "[]"]) {
        revision = await store.saveLibrary(json, revision);
        expect(await store.loadLibrary()).toEqual({ revision, json });
      }
    });

    it("should refuse a save based on an older revision", async () => {
      const { store } = setup();
      await store.saveLibrary("[1]", 0);
      for (const revision of [0, 2]) {
        await expect(store.saveLibrary("[2]", revision)).rejects.toThrow(
          RevisionConflictError,
        );
      }
      expect((await store.loadLibrary())!.json).toBe("[1]");
    });

    it("should be the account's own", async () => {
      const { uid, store } = setup();
      await store.saveLibrary("[]", 0);
      for (const db of [connect(newUid()), connect(null)]) {
        const stranger = createStore(db, uid);
        await expect(stranger.loadLibrary()).rejects.toMatchObject(denied);
        await expect(stranger.saveLibrary("[]", 1)).rejects.toMatchObject(
          denied,
        );
        await expect(
          getDocs(collection(db, "users", uid, "library/main/chunks")),
        ).rejects.toMatchObject(denied);
      }
    });
  });

  describe("changes by AI apps", () => {
    const scene = (json: string, imageIds: string[] = []) => ({
      json,
      imageIds,
    });
    const asApp = (json: string, baseRevision: number) => ({
      ...scene(json),
      baseRevision,
      appName: "Claude",
    });

    it("should keep the version from before the first of them", async () => {
      const { store } = setup();
      const big = JSON.stringify(
        Array.from({ length: 120_000 }, () => Math.random()),
      );
      const id = await store.createDrawing("A", null, scene(big));
      await store.saveSceneAsApp(id, asApp("one", 1));
      await store.saveSceneAsApp(id, asApp("two", 2));

      const { drawing, json } = await store.loadScene(id);
      expect(json).toBe("two");
      expect(drawing.revision).toBe(3);
      expect(drawing.backup).toMatchObject({
        revision: 1,
        appRevision: 3,
        appName: "Claude",
      });
      expect(drawing.backup!.chunkCount).toBeGreaterThan(1);
      expect(await store.loadBackup(id, 1)).toBe(big);

      // the owner goes on from there, so that's what's kept next
      await store.saveScene(id, save(3, "mine"));
      expect((await store.loadScene(id)).drawing.backup!.revision).toBe(1);
      await store.saveSceneAsApp(id, asApp("three", 4));
      expect(await store.loadBackup(id, 4)).toBe("mine");
      await expect(store.loadBackup(id, 1)).rejects.toThrow();
    });

    it("should refuse one based on an older revision", async () => {
      const { store } = setup();
      const id = await store.createDrawing("A", null, scene("{}"));
      await store.saveScene(id, save(1, "mine"));
      await expect(store.saveSceneAsApp(id, asApp("x", 1))).rejects.toThrow(
        RevisionConflictError,
      );
      const { json, drawing } = await store.loadScene(id);
      expect([json, drawing.backup]).toEqual(["mine", null]);
    });

    it("should forget the kept version when told to", async () => {
      const { uid, db, store } = setup();
      const id = await store.createDrawing("A", null, scene("old"));
      await store.saveSceneAsApp(id, asApp("new", 1));
      // of a version that isn't the one kept
      await store.clearBackup(id, 7);
      expect(await store.loadBackup(id, 1)).toBe("old");
      await store.clearBackup(id, 1);
      expect((await store.loadScene(id)).drawing.backup).toBe(null);
      expect(
        (await getDocs(collection(db, `users/${uid}/drawings/${id}/backup`)))
          .size,
      ).toBe(0);
    });

    it("should not delete images only the kept version uses", async () => {
      const { store } = setup();
      await store.saveImage(image("a"));
      const kept = await store.createDrawing("A", null, scene("{}", ["a"]));
      await store.saveSceneAsApp(kept, asApp("{}", 1));
      const other = await store.createDrawing("B", null, scene("{}", ["a"]));
      await store.trash("drawing", other);
      await store.deleteTrashed(new Set([other]));
      expect(await store.loadImage("a" as FileId)).not.toBe(null);
      await store.trash("drawing", kept);
      await store.deleteTrashed(new Set([kept]));
      expect(await store.loadImage("a" as FileId)).toBe(null);
    });

    it("should tell an open editor about them", async () => {
      const { store } = setup();
      const id = await store.createDrawing("A", null, scene("{}"));
      const revisions: (number | undefined)[] = [];
      const stop = store.watchDrawing(
        id,
        (drawing) => revisions.push(drawing?.revision),
        () => {},
      );
      await vi.waitFor(() => expect(revisions).toContain(1));
      await store.saveSceneAsApp(id, asApp("{}", 1));
      await vi.waitFor(() => expect(revisions).toContain(2));
      stop();
    });
  });

  describe("connections", () => {
    it("should end when deleted", async () => {
      const { store } = setup();
      const id = await store.createConnection("Claude", "claude.ai");
      expect(await store.useConnection(id)).toEqual({ teamIds: [] });
      expect(await first(store.watchConnections)).toMatchObject([
        { id, name: "Claude", host: "claude.ai" },
      ]);
      await store.deleteConnection(id);
      expect(await store.useConnection(id)).toBeNull();
      expect(await store.renewConnection(id, 0)).toBe(null);
    });

    it("should take each token once, and the latest once more", async () => {
      const { store } = setup();
      const id = await store.createConnection("Claude", "claude.ai");
      expect(await store.renewConnection(id, 0)).toEqual({
        generation: 1,
        name: "Claude",
      });
      expect(await store.renewConnection(id, 1)).toEqual({
        generation: 2,
        name: "Claude",
      });
      // its answer got lost
      expect(await store.renewConnection(id, 1)).toEqual({
        generation: 2,
        name: "Claude",
      });
      expect(await store.renewConnection(id, 2)).toEqual({
        generation: 3,
        name: "Claude",
      });
      // copied by someone else
      expect(await store.renewConnection(id, 1)).toBe(null);
      expect(await store.useConnection(id)).toBeNull();
    });

    it("should end if its code is used twice", async () => {
      const { store } = setup();
      const id = await store.createConnection("Claude", "claude.ai");
      expect(await store.renewConnection(id, 0)).toEqual({
        generation: 1,
        name: "Claude",
      });
      expect(await store.renewConnection(id, 0)).toBe(null);
      expect(await store.useConnection(id)).toBeNull();
    });

    it("should be the account's own", async () => {
      const { uid, store } = setup();
      const id = await store.createConnection("Claude", "claude.ai");
      const stranger = createStore(connect(newUid()), uid);
      const denied = { code: "permission-denied" };
      await expect(stranger.useConnection(id)).rejects.toMatchObject(denied);
      await expect(stranger.deleteConnection(id)).rejects.toMatchObject(denied);
      await expect(
        stranger.createConnection("Mine", "evil.example"),
      ).rejects.toMatchObject(denied);
    });
  });

  it("should leave nothing behind when the account is deleted", async () => {
    const { uid, db, store } = setup();
    await store.setDisplayName("Alice");
    expect(await store.getDisplayName()).toBe("Alice");
    const folderId = await store.createFolder("F", null);
    await store.saveImage(image("img"));
    const id = await store.createDrawing("A", folderId, {
      json: "{}",
      imageIds: ["img"],
    });
    await store.saveSceneAsApp(id, {
      json: "{}",
      imageIds: [],
      baseRevision: 1,
      appName: "Claude",
    });
    await store.createConnection("Claude", "claude.ai");
    await store.saveLibrary("{}", 0);
    await store.deleteEverything();
    const user = doc(db, "users", uid);
    expect((await getDoc(user)).exists()).toBe(false);
    expect((await getDoc(doc(user, "library/main"))).exists()).toBe(false);
    for (const path of [
      "folders",
      "drawings",
      "images",
      "connections",
      `drawings/${id}/chunks`,
      `drawings/${id}/backup`,
      "images/img/chunks",
      "library/main/chunks",
    ]) {
      expect((await getDocs(collection(user, path))).size).toBe(0);
    }
  });
});
