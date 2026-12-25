/**
 * Reads and writes one account's folders, drawings and images in Firestore.
 *
 *     users/{uid}                         display name
 *     users/{uid}/folders/{id}
 *     users/{uid}/drawings/{id}           name, revision, …
 *     users/{uid}/drawings/{id}/chunks/n  the drawing itself
 *     users/{uid}/drawings/{id}/backup/n  how it was before an AI app changed it
 *     users/{uid}/images/{id}             type
 *     users/{uid}/images/{id}/chunks/n    the image itself
 *     users/{uid}/connections/{id}        an AI app that has access
 *
 * All writes are transactions, even those that read nothing: a plain write
 * made offline would never settle, while a transaction fails.
 */
import {
  Bytes,
  collection,
  deleteField,
  doc,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";

import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import {
  joinBytes,
  packScene,
  SceneTooLargeError,
  splitBytes,
  unpackScene,
} from "./chunks";

import type {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Transaction,
} from "firebase/firestore";

import type { Connection, Drawing, Folder, ParentId } from "./types";

const MAX_SCENE_CHUNKS = 6;
const MAX_IMAGE_CHUNKS = 5;
const MAX_WRITES_PER_TRANSACTION = 400;
/** both versions go in one request, which can't be over 10 MB (as base64) */
const MAX_BYTES_WITH_BACKUP = 7_000_000;
const LAST_USED_PRECISION_MS = 60 * 60 * 1000;
/** an image may be uploaded a while before the drawing that uses it is saved */
const UNUSED_IMAGE_GRACE_MS = 24 * 60 * 60 * 1000;

/** Someone saved a newer version from another tab or device. */
export class RevisionConflictError extends Error {
  constructor() {
    super("The drawing was changed on another device");
    this.name = "RevisionConflictError";
  }
}

export class DrawingMissingError extends Error {
  constructor() {
    super("The drawing doesn't exist");
    this.name = "DrawingMissingError";
  }
}

export class ImageTooLargeError extends Error {
  constructor() {
    super("An image in this drawing is over 4 MB, so it can't be saved");
    this.name = "ImageTooLargeError";
  }
}

export type SaveSceneOptions = {
  json: string;
  imageIds: string[];
  /** the revision this version of the drawing is based on */
  baseRevision: number;
  saveId: string;
  /**
   * Ids of earlier tries whose outcome isn't known, because the connection
   * dropped before the answer. If one of them did go through, the newer
   * revision is our own, and not a conflict.
   */
  previousSaveIds: readonly string[];
};

const toMillis = (value: unknown) =>
  value instanceof Timestamp ? value.toMillis() : Date.now();

const toFolder = (snapshot: DocumentSnapshot): Folder => {
  const data = snapshot.data()!;
  return {
    id: snapshot.id,
    name: data.name,
    parentId: data.parentId,
    updatedAt: toMillis(data.updatedAt),
  };
};

const toDrawing = (snapshot: DocumentSnapshot): Drawing => {
  const data = snapshot.data()!;
  return {
    id: snapshot.id,
    name: data.name,
    parentId: data.parentId,
    revision: data.revision,
    updatedAt: toMillis(data.updatedAt),
    imageIds: data.imageIds,
    backup: data.backup
      ? { ...data.backup, createdAt: toMillis(data.backup.createdAt) }
      : null,
  };
};

const toConnection = (snapshot: DocumentSnapshot): Connection => {
  const data = snapshot.data()!;
  return {
    id: snapshot.id,
    name: data.name,
    host: data.host,
    createdAt: toMillis(data.createdAt),
    lastUsedAt: toMillis(data.lastUsedAt),
  };
};

const getAllImageIds = ({ imageIds, backup }: Drawing) => [
  ...imageIds,
  ...(backup?.imageIds ?? []),
];

const dataURLToBytes = (dataURL: DataURL) =>
  Uint8Array.from(atob(dataURL.slice(dataURL.indexOf(",") + 1)), (char) =>
    char.charCodeAt(0),
  );

const bytesToDataURL = (bytes: Uint8Array, mimeType: string) =>
  `data:${mimeType};base64,${Bytes.fromUint8Array(
    bytes,
  ).toBase64()}` as DataURL;

export type AccountStore = ReturnType<typeof createStore>;

export const createStore = (db: Firestore, uid: string) => {
  const userRef = doc(db, "users", uid);
  const foldersRef = collection(userRef, "folders");
  const drawingsRef = collection(userRef, "drawings");
  const imagesRef = collection(userRef, "images");
  const connectionsRef = collection(userRef, "connections");

  const write = (update: (transaction: Transaction) => void) =>
    runTransaction(db, async (transaction) => update(transaction));

  const deleteRefs = async (refs: DocumentReference[]) => {
    for (let i = 0; i < refs.length; i += MAX_WRITES_PER_TRANSACTION) {
      await write((transaction) => {
        for (const ref of refs.slice(i, i + MAX_WRITES_PER_TRANSACTION)) {
          transaction.delete(ref);
        }
      });
    }
  };

  const chunkRef = (
    parent: DocumentReference,
    index: number,
    name: "chunks" | "backup" = "chunks",
  ) => doc(parent, name, String(index));

  const setChunks = (
    transaction: Transaction,
    parent: DocumentReference,
    chunks: readonly Uint8Array[],
    revision: number,
    name?: "chunks" | "backup",
  ) => {
    chunks.forEach((chunk, index) => {
      transaction.set(chunkRef(parent, index, name), {
        data: Bytes.fromUint8Array(chunk),
        revision,
      });
    });
  };

  const getDrawingRefs = ({ id, backup }: Drawing) => {
    const ref = doc(drawingsRef, id);
    return [
      ...Array.from({ length: backup?.chunkCount ?? 0 }, (_, index) =>
        chunkRef(ref, index, "backup"),
      ),
      ...Array.from({ length: MAX_SCENE_CHUNKS }, (_, index) =>
        chunkRef(ref, index),
      ),
      ref,
    ];
  };

  const getImageRefs = (id: string, chunkCount: number) => {
    const ref = doc(imagesRef, id);
    return [
      ...Array.from({ length: chunkCount }, (_, index) => chunkRef(ref, index)),
      ref,
    ];
  };

  const watch = <T>(
    ref: typeof foldersRef,
    convert: (snapshot: DocumentSnapshot) => T,
    onItems: (items: T[]) => void,
    onError: (error: Error) => void,
  ) => {
    let isConnected = false;
    return onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (snapshot) => {
        // until the server has answered, what's in the cache is incomplete
        isConnected ||= !snapshot.metadata.fromCache;
        if (isConnected) {
          onItems(snapshot.docs.map(convert));
        }
      },
      onError,
    );
  };

  const readChunks = async (
    parent: DocumentReference,
    name: "chunks" | "backup" = "chunks",
  ) => {
    const snapshot = await getDocsFromServer(collection(parent, name));
    return snapshot.docs
      .map((chunk) => {
        const data = chunk.data();
        return {
          index: Number(chunk.id),
          revision: data.revision as number,
          bytes: (data.data as Bytes).toUint8Array(),
        };
      })
      .sort((a, b) => a.index - b.index);
  };

  return {
    uid,

    async getDisplayName(): Promise<string | null> {
      const snapshot = await getDocFromServer(userRef);
      return snapshot.data()?.displayName ?? null;
    },

    setDisplayName: (displayName: string) =>
      runTransaction(db, async (transaction) => {
        const data: DocumentData | undefined = (
          await transaction.get(userRef)
        ).data();
        transaction.set(userRef, {
          displayName,
          createdAt: data?.createdAt ?? serverTimestamp(),
        });
      }),

    watchFolders: (
      onFolders: (folders: Folder[]) => void,
      onError: (error: Error) => void,
    ) => watch(foldersRef, toFolder, onFolders, onError),

    watchDrawings: (
      onDrawings: (drawings: Drawing[]) => void,
      onError: (error: Error) => void,
    ) => watch(drawingsRef, toDrawing, onDrawings, onError),

    watchDrawing: (
      id: string,
      onDrawing: (drawing: Drawing | null) => void,
      onError: (error: Error) => void,
    ) =>
      onSnapshot(
        doc(drawingsRef, id),
        { includeMetadataChanges: true },
        (snapshot) => {
          // what's in the cache can be older than what's open
          if (!snapshot.metadata.fromCache) {
            onDrawing(snapshot.exists() ? toDrawing(snapshot) : null);
          }
        },
        onError,
      ),

    watchConnections: (
      onConnections: (connections: Connection[]) => void,
      onError: (error: Error) => void,
    ) => watch(connectionsRef, toConnection, onConnections, onError),

    listFolders: async () =>
      (await getDocsFromServer(foldersRef)).docs.map(toFolder),

    listDrawings: async () =>
      (await getDocsFromServer(drawingsRef)).docs.map(toDrawing),

    async createFolder(name: string, parentId: ParentId) {
      const ref = doc(foldersRef);
      await write((transaction) => {
        transaction.set(ref, { name, parentId, updatedAt: serverTimestamp() });
      });
      return ref.id;
    },

    async createDrawing(
      name: string,
      parentId: ParentId,
      scene: { json: string; imageIds: string[] },
    ) {
      const ref = doc(drawingsRef);
      const chunks = await packScene(scene.json);
      await write((transaction) => {
        transaction.set(ref, {
          name,
          parentId,
          revision: 1,
          saveId: "",
          chunkCount: chunks.length,
          imageIds: scene.imageIds,
          updatedAt: serverTimestamp(),
        });
        setChunks(transaction, ref, chunks, 1);
      });
      return ref.id;
    },

    rename: (type: "folder" | "drawing", id: string, name: string) =>
      write((transaction) => {
        transaction.update(
          doc(type === "folder" ? foldersRef : drawingsRef, id),
          { name },
        );
      }),

    move: (type: "folder" | "drawing", id: string, parentId: ParentId) =>
      write((transaction) => {
        transaction.update(
          doc(type === "folder" ? foldersRef : drawingsRef, id),
          { parentId },
        );
      }),

    /**
     * Deletes folders with the drawings in them, and single drawings. Folders
     * below have to be in `folderIds` as well.
     */
    async deleteItems({
      folderIds = new Set(),
      drawingId,
    }: {
      folderIds?: ReadonlySet<string>;
      drawingId?: string;
    }) {
      // asked for, as the caller's list may lack the latest from other devices
      const drawings = (await getDocsFromServer(drawingsRef)).docs.map(
        toDrawing,
      );
      const isDeleted = ({ id, parentId }: Drawing) =>
        id === drawingId || (parentId !== null && folderIds.has(parentId));
      const deleted = drawings.filter(isDeleted);

      await deleteRefs([
        ...deleted.flatMap(getDrawingRefs),
        ...[...folderIds].map((id) => doc(foldersRef, id)),
      ]);

      const deletedImageIds = new Set(deleted.flatMap(getAllImageIds));
      if (!deletedImageIds.size) {
        return;
      }
      const usedImageIds = new Set(
        drawings
          .filter((drawing) => !isDeleted(drawing))
          .flatMap(getAllImageIds),
      );
      const images = await getDocsFromServer(imagesRef);
      await deleteRefs(
        images.docs
          .filter(
            (image) =>
              !usedImageIds.has(image.id) &&
              (deletedImageIds.has(image.id) ||
                Date.now() - toMillis(image.data().createdAt) >
                  UNUSED_IMAGE_GRACE_MS),
          )
          .flatMap((image) => getImageRefs(image.id, image.data().chunkCount)),
      );
    },

    async loadScene(id: string): Promise<{ drawing: Drawing; json: string }> {
      const ref = doc(drawingsRef, id);
      for (let attempt = 0; attempt < 3; attempt++) {
        const snapshot = await getDocFromServer(ref);
        if (!snapshot.exists()) {
          throw new DrawingMissingError();
        }
        const drawing = toDrawing(snapshot);
        const chunks = await readChunks(ref);
        // else it was saved between the two reads
        if (
          chunks.length === snapshot.data().chunkCount &&
          chunks.every((chunk) => chunk.revision === drawing.revision)
        ) {
          return {
            drawing,
            json: await unpackScene(chunks.map((chunk) => chunk.bytes)),
          };
        }
      }
      throw new Error("The drawing kept changing while it was being opened");
    },

    /** Returns the new revision. */
    async saveScene(id: string, options: SaveSceneOptions): Promise<number> {
      const ref = doc(drawingsRef, id);
      const chunks = await packScene(options.json);
      return runTransaction(db, async (transaction) => {
        const data = (await transaction.get(ref)).data();
        if (!data) {
          throw new DrawingMissingError();
        }
        if (
          data.revision !== options.baseRevision &&
          !options.previousSaveIds.includes(data.saveId)
        ) {
          throw new RevisionConflictError();
        }
        const revision = data.revision + 1;
        transaction.update(ref, {
          revision,
          saveId: options.saveId,
          chunkCount: chunks.length,
          imageIds: options.imageIds,
          updatedAt: serverTimestamp(),
        });
        setChunks(transaction, ref, chunks, revision);
        for (let index = chunks.length; index < data.chunkCount; index++) {
          transaction.delete(chunkRef(ref, index));
        }
        return revision;
      });
    },

    /**
     * Saves an AI app's change. Unless the latest version is an app's as well,
     * it's kept as the backup, for `loadBackup`.
     */
    async saveSceneAsApp(
      id: string,
      options: {
        json: string;
        imageIds: string[];
        baseRevision: number;
        appName: string;
      },
    ): Promise<void> {
      const ref = doc(drawingsRef, id);
      const chunks = await packScene(options.json);
      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(ref);
        const data = snapshot.data();
        if (!data) {
          throw new DrawingMissingError();
        }
        if (data.revision !== options.baseRevision) {
          throw new RevisionConflictError();
        }
        const revision = data.revision + 1;
        const isBackedUp = data.backup?.appRevision === data.revision;
        const backupChunks = isBackedUp
          ? []
          : await Promise.all(
              Array.from({ length: data.chunkCount }, async (_, index) => {
                const chunk = await transaction.get(chunkRef(ref, index));
                return (chunk.data()!.data as Bytes).toUint8Array();
              }),
            );
        const bytes = [...chunks, ...backupChunks].reduce(
          (total, chunk) => total + chunk.length,
          0,
        );
        if (bytes > MAX_BYTES_WITH_BACKUP) {
          throw new SceneTooLargeError();
        }

        transaction.update(ref, {
          revision,
          saveId: "",
          chunkCount: chunks.length,
          imageIds: options.imageIds,
          updatedAt: serverTimestamp(),
          backup: isBackedUp
            ? {
                ...data.backup,
                appRevision: revision,
                appName: options.appName,
              }
            : {
                revision: data.revision,
                chunkCount: data.chunkCount,
                imageIds: data.imageIds,
                appName: options.appName,
                appRevision: revision,
                createdAt: serverTimestamp(),
              },
        });
        setChunks(transaction, ref, chunks, revision);
        for (let index = chunks.length; index < data.chunkCount; index++) {
          transaction.delete(chunkRef(ref, index));
        }
        if (!isBackedUp) {
          setChunks(transaction, ref, backupChunks, data.revision, "backup");
          const previousCount = data.backup?.chunkCount ?? 0;
          for (let index = data.chunkCount; index < previousCount; index++) {
            transaction.delete(chunkRef(ref, index, "backup"));
          }
        }
      });
    },

    /** The version from before AI apps changed it. */
    async loadBackup(id: string, revision: number): Promise<string> {
      const chunks = await readChunks(doc(drawingsRef, id), "backup");
      if (
        !chunks.length ||
        chunks.some((chunk) => chunk.revision !== revision)
      ) {
        throw new Error("The earlier version isn't there anymore");
      }
      return unpackScene(chunks.map((chunk) => chunk.bytes));
    },

    /** Forgets that version, unless it's been replaced by a newer one. */
    clearBackup: (id: string, revision: number) =>
      runTransaction(db, async (transaction) => {
        const ref = doc(drawingsRef, id);
        const backup = (await transaction.get(ref)).data()?.backup;
        if (backup?.revision !== revision) {
          return;
        }
        transaction.update(ref, { backup: deleteField() });
        for (let index = 0; index < backup.chunkCount; index++) {
          transaction.delete(chunkRef(ref, index, "backup"));
        }
      }),

    async createConnection(name: string, host: string) {
      const ref = doc(connectionsRef);
      await write((transaction) => {
        transaction.set(ref, {
          name,
          host,
          generation: 0,
          createdAt: serverTimestamp(),
          lastUsedAt: serverTimestamp(),
        });
      });
      return ref.id;
    },

    /** Whether the app still has access. */
    async useConnection(id: string): Promise<boolean> {
      const ref = doc(connectionsRef, id);
      const data = (await getDocFromServer(ref)).data();
      if (!data) {
        return false;
      }
      if (Date.now() - toMillis(data.lastUsedAt) > LAST_USED_PRECISION_MS) {
        await write((transaction) => {
          transaction.update(ref, { lastUsedAt: serverTimestamp() });
        });
      }
      return true;
    },

    /**
     * Exchanges the code (generation 0) or refresh token of a generation for
     * the next one, which it returns with the app's name. `null` if the app has no access, or the
     * token was exchanged before; an app whose answer got lost may use its
     * latest refresh token once more.
     */
    renewConnection: (id: string, generation: number) =>
      runTransaction(
        db,
        async (
          transaction,
        ): Promise<{
          generation: number;
          name: string;
        } | null> => {
          const ref = doc(connectionsRef, id);
          const data = (await transaction.get(ref)).data();
          if (!data) {
            return null;
          }
          if (data.generation === generation) {
            transaction.update(ref, {
              generation: generation + 1,
              lastUsedAt: serverTimestamp(),
            });
            return { generation: generation + 1, name: data.name };
          }
          if (generation > 0 && data.generation === generation + 1) {
            return { generation: data.generation, name: data.name };
          }
          // someone else has a copy of it
          transaction.delete(ref);
          return null;
        },
      ),

    deleteConnection: (id: string) =>
      write((transaction) => {
        transaction.delete(doc(connectionsRef, id));
      }),

    async saveImage(image: BinaryFileData) {
      const ref = doc(imagesRef, image.id);
      const chunks = splitBytes(dataURLToBytes(image.dataURL));
      if (chunks.length > MAX_IMAGE_CHUNKS) {
        throw new ImageTooLargeError();
      }
      // In parts, as the whole could be too large for one request. First what
      // lists them, so that an upload cut short can still be cleaned up. Until
      // all of them are there, `loadImage` treats the image as missing.
      await write((transaction) => {
        transaction.set(ref, {
          mimeType: image.mimeType,
          chunkCount: chunks.length,
          createdAt: serverTimestamp(),
        });
      });
      for (const [index, chunk] of chunks.entries()) {
        await write((transaction) => {
          transaction.set(chunkRef(ref, index), {
            data: Bytes.fromUint8Array(chunk),
            revision: 1,
          });
        });
      }
    },

    async loadImage(id: FileId): Promise<BinaryFileData | null> {
      const ref = doc(imagesRef, id);
      const [snapshot, chunks] = await Promise.all([
        getDocFromServer(ref),
        readChunks(ref),
      ]);
      const data = snapshot.data();
      if (!data || chunks.length !== data.chunkCount) {
        return null;
      }
      return {
        id,
        mimeType: data.mimeType,
        dataURL: bytesToDataURL(
          joinBytes(chunks.map((chunk) => chunk.bytes)),
          data.mimeType,
        ),
        created: toMillis(data.createdAt),
        lastRetrieved: Date.now(),
      };
    },

    async deleteEverything() {
      const [drawings, images, folders, connections] = await Promise.all([
        getDocsFromServer(drawingsRef),
        getDocsFromServer(imagesRef),
        getDocsFromServer(foldersRef),
        getDocsFromServer(connectionsRef),
      ]);
      await deleteRefs([
        // first, so that no app adds anything meanwhile
        ...connections.docs.map((item) => item.ref),
        ...drawings.docs.flatMap((item) => getDrawingRefs(toDrawing(item))),
        ...images.docs.flatMap((item) =>
          getImageRefs(item.id, item.data().chunkCount),
        ),
        ...folders.docs.map((item) => item.ref),
        userRef,
      ]);
    },
  };
};
