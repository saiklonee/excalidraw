/**
 * Reads and writes one account's folders, drawings and images in Firestore.
 *
 *     users/{uid}                         display name
 *     users/{uid}/folders/{id}
 *     users/{uid}/drawings/{id}           name, revision, …
 *     users/{uid}/drawings/{id}/chunks/n  the drawing itself
 *     users/{uid}/images/{id}             type
 *     users/{uid}/images/{id}/chunks/n    the image itself
 *
 * All writes are transactions, even those that read nothing: a plain write
 * made offline would never settle, while a transaction fails.
 */
import {
  Bytes,
  collection,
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

import { joinBytes, packScene, splitBytes, unpackScene } from "./chunks";

import type {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Transaction,
} from "firebase/firestore";

import type { Drawing, Folder, ParentId } from "./types";

const MAX_SCENE_CHUNKS = 6;
const MAX_IMAGE_CHUNKS = 5;
const MAX_WRITES_PER_TRANSACTION = 400;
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
  };
};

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

  const chunkRef = (parent: DocumentReference, index: number) =>
    doc(parent, "chunks", String(index));

  const setChunks = (
    transaction: Transaction,
    parent: DocumentReference,
    chunks: readonly Uint8Array[],
    revision: number,
  ) => {
    chunks.forEach((chunk, index) => {
      transaction.set(chunkRef(parent, index), {
        data: Bytes.fromUint8Array(chunk),
        revision,
      });
    });
  };

  const getDrawingRefs = (id: string) => {
    const ref = doc(drawingsRef, id);
    return [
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

  const readChunks = async (parent: DocumentReference) => {
    const snapshot = await getDocsFromServer(collection(parent, "chunks"));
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
        ...deleted.flatMap(({ id }) => getDrawingRefs(id)),
        ...[...folderIds].map((id) => doc(foldersRef, id)),
      ]);

      const deletedImageIds = new Set(deleted.flatMap((item) => item.imageIds));
      if (!deletedImageIds.size) {
        return;
      }
      const usedImageIds = new Set(
        drawings
          .filter((drawing) => !isDeleted(drawing))
          .flatMap((item) => item.imageIds),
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
      const [drawings, images, folders] = await Promise.all([
        getDocsFromServer(drawingsRef),
        getDocsFromServer(imagesRef),
        getDocsFromServer(foldersRef),
      ]);
      await deleteRefs([
        ...drawings.docs.flatMap((item) => getDrawingRefs(item.id)),
        ...images.docs.flatMap((item) =>
          getImageRefs(item.id, item.data().chunkCount),
        ),
        ...folders.docs.map((item) => item.ref),
        userRef,
      ]);
    },
  };
};
