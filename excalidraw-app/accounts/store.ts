/**
 * Reads and writes the folders, drawings and images of an account, or of a team,
 * in Firestore. A team's are below `teams/{id}` instead of `users/{uid}`.
 *
 *     users/{uid}                         display name
 *     users/{uid}/folders/{id}
 *     users/{uid}/drawings/{id}           name, revision, …
 *     users/{uid}/drawings/{id}/chunks/n  the drawing itself
 *     users/{uid}/drawings/{id}/backup/n  how it was before an AI app changed it
 *     users/{uid}/drawings/{id}/beforeSharing/n
 *                                         how it was before others could edit it
 *     users/{uid}/drawings/{id}/images    of a shared drawing, like those below
 *     users/{uid}/drawings/{id}/comments/{id}
 *                                         see comments/commentStore.ts
 *     users/{uid}/images/{id}             type
 *     users/{uid}/images/{id}/chunks/n    the image itself
 *     users/{uid}/library/main            the shape library's revision
 *     users/{uid}/library/main/chunks/n   the library itself
 *     users/{uid}/connections/{id}        an AI app that has access
 *     users/{uid}/seenComments/{id}       when a drawing's comments were seen
 *     users/{uid}/teams/{id}              the teams they're in, see teams.ts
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
import { getContents } from "./tree";

import type {
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Firestore,
  Transaction,
} from "firebase/firestore";

import type {
  Connection,
  Drawing,
  Folder,
  ParentId,
  Share,
  SpaceType,
} from "./types";

type ItemType = "folder" | "drawing";
type ChunksName = "chunks" | "backup" | "beforeSharing";

const MAX_SCENE_CHUNKS = 6;
const MAX_IMAGE_CHUNKS = 5;
const MAX_WRITES_PER_TRANSACTION = 400;
/** both versions go in one request, which can't be over 10 MB (as base64) */
const MAX_BYTES_WITH_BACKUP = 7_000_000;
const MAX_IMAGE_COPIES_AT_ONCE = 5;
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
    trashedAt: data.trashedAt ? toMillis(data.trashedAt) : null,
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
    trashedAt: data.trashedAt ? toMillis(data.trashedAt) : null,
    imageIds: data.imageIds,
    saveId: data.saveId,
    share: data.share ?? null,
    backup: data.backup
      ? { ...data.backup, createdAt: toMillis(data.backup.createdAt) }
      : null,
    beforeSharing: data.beforeSharing
      ? {
          ...data.beforeSharing,
          createdAt: toMillis(data.beforeSharing.createdAt),
        }
      : null,
    commentedAt: data.commentedAt ? toMillis(data.commentedAt) : null,
    callURL: data.callURL ?? null,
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
    teamIds: data.teamIds ?? [],
  };
};

const getAllImageIds = ({ imageIds, backup, beforeSharing }: Drawing) => [
  ...imageIds,
  ...(backup?.imageIds ?? []),
  ...(beforeSharing?.imageIds ?? []),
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

/** `id` is the account's or the team's. */
export const createStore = (
  db: Firestore,
  id: string,
  space: SpaceType = "users",
) => {
  const spaceRef = doc(db, space, id);
  const foldersRef = collection(spaceRef, "folders");
  const drawingsRef = collection(spaceRef, "drawings");
  const imagesRef = collection(spaceRef, "images");
  const connectionsRef = collection(spaceRef, "connections");
  const libraryRef = doc(spaceRef, "library", "main");
  const seenCommentsRef = collection(spaceRef, "seenComments");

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

  const deleteFields = async (refs: DocumentReference[], field: string) => {
    for (let i = 0; i < refs.length; i += MAX_WRITES_PER_TRANSACTION) {
      await write((transaction) => {
        for (const ref of refs.slice(i, i + MAX_WRITES_PER_TRANSACTION)) {
          transaction.update(ref, { [field]: deleteField() });
        }
      });
    }
  };

  const getItemRef = (type: ItemType, id: string) =>
    doc(type === "folder" ? foldersRef : drawingsRef, id);

  const listFolders = async () =>
    (await getDocsFromServer(foldersRef)).docs.map(toFolder);

  const listDrawings = async () =>
    (await getDocsFromServer(drawingsRef)).docs.map(toDrawing);

  /** The folder and those it's in, empty if it's gone. */
  const getFolderPath = async (
    id: ParentId,
    below: readonly Folder[] = [],
  ): Promise<Folder[]> => {
    if (id === null || below.some((folder) => folder.id === id)) {
      return [...below];
    }
    const snapshot = await getDocFromServer(doc(foldersRef, id));
    if (!snapshot.exists()) {
      return [...below];
    }
    const folder = toFolder(snapshot);
    return getFolderPath(folder.parentId, [...below, folder]);
  };

  const chunkRef = (
    parent: DocumentReference,
    index: number,
    name: ChunksName = "chunks",
  ) => doc(parent, name, String(index));

  const setChunks = (
    transaction: Transaction,
    parent: DocumentReference,
    chunks: readonly Uint8Array[],
    revision: number,
    name?: ChunksName,
  ) => {
    chunks.forEach((chunk, index) => {
      transaction.set(chunkRef(parent, index, name), {
        data: Bytes.fromUint8Array(chunk),
        revision,
      });
    });
  };

  const getDrawingRefs = async ({ id, backup, beforeSharing }: Drawing) => {
    const ref = doc(drawingsRef, id);
    // there also once it isn't shared anymore
    const [images, comments] = await Promise.all([
      getDocsFromServer(collection(ref, "images")),
      getDocsFromServer(collection(ref, "comments")),
    ]);
    return [
      ...comments.docs.map((comment) => comment.ref),
      ...images.docs.flatMap((image) =>
        getImageRefs(image.ref, image.data().chunkCount),
      ),
      ...Array.from({ length: beforeSharing?.chunkCount ?? 0 }, (_, index) =>
        chunkRef(ref, index, "beforeSharing"),
      ),
      ...Array.from({ length: backup?.chunkCount ?? 0 }, (_, index) =>
        chunkRef(ref, index, "backup"),
      ),
      ...Array.from({ length: MAX_SCENE_CHUNKS }, (_, index) =>
        chunkRef(ref, index),
      ),
      ref,
    ];
  };

  const getImageRefs = (ref: DocumentReference, chunkCount: number) => [
    ...Array.from({ length: chunkCount }, (_, index) => chunkRef(ref, index)),
    ref,
  ];

  /** Without `drawingId` it's the account's own images. */
  const imageRef = (id: string, drawingId?: string) =>
    drawingId ? doc(drawingsRef, drawingId, "images", id) : doc(imagesRef, id);

  const getDrawing = async (id: string) => {
    const snapshot = await getDocFromServer(doc(drawingsRef, id));
    if (!snapshot.exists()) {
      throw new DrawingMissingError();
    }
    return toDrawing(snapshot);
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
    name: ChunksName = "chunks",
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

  const getChunksInTransaction = (
    transaction: Transaction,
    parent: DocumentReference,
    count: number,
  ) =>
    Promise.all(
      Array.from({ length: count }, async (_, index) => {
        const chunk = await transaction.get(chunkRef(parent, index));
        return (chunk.data()!.data as Bytes).toUint8Array();
      }),
    );

  const loadKeptVersion = async (
    id: string,
    revision: number,
    name: "backup" | "beforeSharing",
  ): Promise<string> => {
    const chunks = await readChunks(doc(drawingsRef, id), name);
    if (!chunks.length || chunks.some((chunk) => chunk.revision !== revision)) {
      throw new Error("The earlier version isn't there anymore");
    }
    return unpackScene(chunks.map((chunk) => chunk.bytes));
  };

  const loadImageFrom = async (
    ref: DocumentReference,
    id: FileId,
  ): Promise<BinaryFileData | null> => {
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
  };

  const saveImage = async (image: BinaryFileData, drawingId?: string) => {
    const ref = imageRef(image.id, drawingId);
    const chunks = splitBytes(dataURLToBytes(image.dataURL));
    if (chunks.length > MAX_IMAGE_CHUNKS) {
      throw new ImageTooLargeError();
    }
    // Others may only add to a shared drawing's images, so what an upload cut
    // short left behind stays. It's the same, as the id is made of the data.
    const [isListed, savedIndices] = drawingId
      ? await Promise.all([
          getDocFromServer(ref).then((snapshot) => snapshot.exists()),
          readChunks(ref).then(
            (saved) => new Set(saved.map(({ index }) => index)),
          ),
        ])
      : [false, new Set<number>()];
    // In parts, as the whole could be too large for one request. First what
    // lists them, so that an upload cut short can still be cleaned up. Until
    // all of them are there, `loadImage` treats the image as missing.
    if (!isListed) {
      await write((transaction) => {
        transaction.set(ref, {
          mimeType: image.mimeType,
          chunkCount: chunks.length,
          createdAt: serverTimestamp(),
        });
      });
    }
    for (const [index, chunk] of chunks.entries()) {
      if (!savedIndices.has(index)) {
        await write((transaction) => {
          transaction.set(chunkRef(ref, index), {
            data: Bytes.fromUint8Array(chunk),
            revision: 1,
          });
        });
      }
    }
  };

  /** So that others can load them. Those that are missing stay missing. */
  const copyImagesToDrawing = async (
    drawingId: string,
    ids: readonly string[],
  ) => {
    const images = await getDocsFromServer(
      collection(doc(drawingsRef, drawingId), "images"),
    );
    const copiedIds = new Set(images.docs.map((image) => image.id));
    const missingIds = ids.filter((id) => !copiedIds.has(id));
    const copyNext = async (): Promise<void> => {
      const id = missingIds.shift() as FileId | undefined;
      if (id) {
        const image = await loadImageFrom(imageRef(id), id);
        if (image) {
          await saveImage(image, drawingId);
        }
        await copyNext();
      }
    };
    await Promise.all(
      Array.from({ length: MAX_IMAGE_COPIES_AT_ONCE }, copyNext),
    );
  };

  /** All drawings, images and folders. */
  const deleteContents = async () => {
    const [drawings, images, folders] = await Promise.all([
      getDocsFromServer(drawingsRef),
      getDocsFromServer(imagesRef),
      getDocsFromServer(foldersRef),
    ]);
    await deleteRefs([
      ...(
        await Promise.all(
          drawings.docs.map((item) => getDrawingRefs(toDrawing(item))),
        )
      ).flat(),
      ...images.docs.flatMap((item) =>
        getImageRefs(item.ref, item.data().chunkCount),
      ),
      ...folders.docs.map((item) => item.ref),
    ]);
  };

  return {
    id,
    space,

    async getDisplayName(): Promise<string | null> {
      const snapshot = await getDocFromServer(spaceRef);
      return snapshot.data()?.displayName ?? null;
    },

    setDisplayName: (displayName: string) =>
      runTransaction(db, async (transaction) => {
        const data: DocumentData | undefined = (
          await transaction.get(spaceRef)
        ).data();
        transaction.set(spaceRef, {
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

    listFolders,

    listDrawings,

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

    rename: (type: ItemType, id: string, name: string) =>
      write((transaction) => {
        transaction.update(getItemRef(type, id), { name });
      }),

    move: (type: ItemType, id: string, parentId: ParentId) =>
      write((transaction) => {
        transaction.update(getItemRef(type, id), { parentId });
      }),

    /**
     * Puts it in the trash, with all that's in it if it's a folder. Nobody else
     * opens what's in the trash, so sharing ends.
     */
    async trash(type: ItemType, id: string) {
      const [folders, drawings] =
        type === "folder"
          ? await Promise.all([listFolders(), listDrawings()])
          : [[], []];
      const shared = getContents(folders, drawings, id).drawings.filter(
        ({ share }) => share,
      );
      await deleteFields(
        shared.map((drawing) => doc(drawingsRef, drawing.id)),
        "share",
      );
      await write((transaction) => {
        transaction.update(getItemRef(type, id), {
          trashedAt: serverTimestamp(),
          ...(type === "drawing" && { share: deleteField() }),
        });
      });
    },

    /**
     * Puts it back where it was, or at the top level if that folder is gone or
     * in the trash itself. Returns where it is.
     */
    async restore(type: ItemType, id: string): Promise<ParentId> {
      const ref = getItemRef(type, id);
      const snapshot = await getDocFromServer(ref);
      if (!snapshot.exists()) {
        throw new DrawingMissingError();
      }
      const { parentId } = snapshot.data() as { parentId: ParentId };
      const path = await getFolderPath(parentId);
      const isThere =
        path.length > 0 && path.every(({ trashedAt }) => trashedAt === null);
      const newParentId = isThere ? parentId : null;
      await write((transaction) => {
        transaction.update(ref, {
          parentId: newParentId,
          trashedAt: deleteField(),
        });
      });
      return newParentId;
    },

    /** Whether the drawing or a folder it's in was put in the trash. */
    isInTrash: async ({ parentId, trashedAt }: Drawing) =>
      trashedAt !== null ||
      (await getFolderPath(parentId)).some(
        ({ trashedAt }) => trashedAt !== null,
      ),

    /**
     * Deletes these folders and drawings for good, with what's in them, if
     * they're in the trash. Goes by what the server has: they may have been
     * restored on another device.
     */
    async deleteTrashed(
      ids: ReadonlySet<string>,
      beforeDelete?: (drawings: readonly Drawing[]) => Promise<unknown>,
    ) {
      const [folders, drawings] = await Promise.all([
        listFolders(),
        listDrawings(),
      ]);
      const isDeleted = (item: Folder | Drawing) =>
        item.trashedAt !== null && ids.has(item.id);
      const deletedFolders = new Set(folders.filter(isDeleted));
      const deletedDrawings = new Set(drawings.filter(isDeleted));
      for (const { id } of [...deletedFolders]) {
        const contents = getContents(folders, drawings, id);
        contents.folders.forEach((folder) => deletedFolders.add(folder));
        contents.drawings.forEach((drawing) => deletedDrawings.add(drawing));
      }
      const deleted = [...deletedDrawings];
      await beforeDelete?.(deleted);

      await deleteRefs([
        ...(await Promise.all(deleted.map(getDrawingRefs))).flat(),
        ...[...deletedFolders].map(({ id }) => doc(foldersRef, id)),
      ]);

      const deletedImageIds = new Set(deleted.flatMap(getAllImageIds));
      if (!deletedImageIds.size) {
        return;
      }
      const usedImageIds = new Set(
        drawings
          .filter((drawing) => !deletedDrawings.has(drawing))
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
          .flatMap((image) => getImageRefs(image.ref, image.data().chunkCount)),
      );
    },

    /** `null` if there's none yet. */
    async loadLibrary(): Promise<{ revision: number; json: string } | null> {
      for (let attempt = 0; attempt < 3; attempt++) {
        const data = (await getDocFromServer(libraryRef)).data();
        if (!data) {
          return null;
        }
        const chunks = await readChunks(libraryRef);
        // else it was saved between the two reads
        if (
          chunks.length === data.chunkCount &&
          chunks.every((chunk) => chunk.revision === data.revision)
        ) {
          return {
            revision: data.revision,
            json: await unpackScene(chunks.map((chunk) => chunk.bytes)),
          };
        }
      }
      throw new Error("The library kept changing while it was being loaded");
    },

    /** `baseRevision` is 0 if there was none. Returns the new revision. */
    async saveLibrary(json: string, baseRevision: number): Promise<number> {
      const chunks = await packScene(json);
      return runTransaction(db, async (transaction) => {
        const data = (await transaction.get(libraryRef)).data();
        if ((data?.revision ?? 0) !== baseRevision) {
          throw new RevisionConflictError();
        }
        const revision = baseRevision + 1;
        transaction.set(libraryRef, {
          revision,
          chunkCount: chunks.length,
          updatedAt: serverTimestamp(),
        });
        setChunks(transaction, libraryRef, chunks, revision);
        const previousCount = data?.chunkCount ?? 0;
        for (let index = chunks.length; index < previousCount; index++) {
          transaction.delete(chunkRef(libraryRef, index));
        }
        return revision;
      });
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
          : await getChunksInTransaction(transaction, ref, data.chunkCount);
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
    loadBackup: (id: string, revision: number) =>
      loadKeptVersion(id, revision, "backup"),

    /** The version from before others could edit it. */
    loadBeforeSharing: (id: string, revision: number) =>
      loadKeptVersion(id, revision, "beforeSharing"),

    /** Without the drawing itself. */
    loadDrawing: getDrawing,

    /**
     * Sets what others who have the link can do. Turning on editing keeps the
     * version from before it.
     */
    async setShare(id: string, share: Share | null): Promise<void> {
      if (share) {
        await copyImagesToDrawing(id, (await getDrawing(id)).imageIds);
      }
      const ref = doc(drawingsRef, id);
      await runTransaction(db, async (transaction) => {
        const data = (await transaction.get(ref)).data();
        if (!data) {
          throw new DrawingMissingError();
        }
        if (share !== "edit" || data.share === "edit") {
          transaction.update(ref, { share: share ?? deleteField() });
          return;
        }
        const chunks = await getChunksInTransaction(
          transaction,
          ref,
          data.chunkCount,
        );
        transaction.update(ref, {
          share,
          beforeSharing: {
            revision: data.revision,
            chunkCount: data.chunkCount,
            imageIds: data.imageIds,
            createdAt: serverTimestamp(),
          },
        });
        setChunks(transaction, ref, chunks, data.revision, "beforeSharing");
        const previousCount = data.beforeSharing?.chunkCount ?? 0;
        for (let index = data.chunkCount; index < previousCount; index++) {
          transaction.delete(chunkRef(ref, index, "beforeSharing"));
        }
      });
      if (share) {
        // it may have been saved meanwhile, e.g. in another tab
        await copyImagesToDrawing(id, (await getDrawing(id)).imageIds);
      }
    },

    /** `null` for none. */
    setCallURL: (id: string, callURL: string | null) =>
      write((transaction) => {
        transaction.update(doc(drawingsRef, id), {
          callURL: callURL ?? deleteField(),
        });
      }),

    /** When this account last saw the comments of drawings, by their id. */
    watchSeenComments: (
      onSeen: (seenAt: ReadonlyMap<string, number>) => void,
      onError: (error: Error) => void,
    ) =>
      watch(
        seenCommentsRef,
        (snapshot) => [snapshot.id, toMillis(snapshot.data()!.seenAt)] as const,
        (seen) => onSeen(new Map(seen)),
        onError,
      ),

    /** Now, that is. */
    setCommentsSeen: (drawingId: string) =>
      write((transaction) => {
        transaction.set(doc(seenCommentsRef, drawingId), {
          seenAt: serverTimestamp(),
        });
      }),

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

    async createConnection(
      name: string,
      host: string,
      /** those it may use as well */
      teamIds: readonly string[] = [],
    ) {
      const ref = doc(connectionsRef);
      await write((transaction) => {
        transaction.set(ref, {
          name,
          host,
          generation: 0,
          createdAt: serverTimestamp(),
          lastUsedAt: serverTimestamp(),
          ...(teamIds.length > 0 && { teamIds: [...teamIds] }),
        });
      });
      return ref.id;
    },

    /** `null` if the app doesn't have access anymore. */
    async useConnection(id: string): Promise<{ teamIds: string[] } | null> {
      const ref = doc(connectionsRef, id);
      const data = (await getDocFromServer(ref)).data();
      if (!data) {
        return null;
      }
      if (Date.now() - toMillis(data.lastUsedAt) > LAST_USED_PRECISION_MS) {
        await write((transaction) => {
          transaction.update(ref, { lastUsedAt: serverTimestamp() });
        });
      }
      return { teamIds: data.teamIds ?? [] };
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

    /** Of a shared drawing if `drawingId` is given, else of the account. */
    saveImage,

    /**
     * An image of the account. If it isn't there and `drawingId` is given, the
     * one of that drawing, which is shared or was once.
     */
    loadImage: async (id: FileId, drawingId?: string) =>
      (await loadImageFrom(imageRef(id), id)) ??
      (drawingId ? loadImageFrom(imageRef(id, drawingId), id) : null),

    /** For others than the owner. */
    loadSharedImage: (id: FileId, drawingId: string) =>
      loadImageFrom(imageRef(id, drawingId), id),

    deleteContents,

    /** Of an account. A team is deleted by its owner, see teams/teamStore.ts. */
    async deleteEverything() {
      const [connections, seenComments] = await Promise.all([
        getDocsFromServer(connectionsRef),
        getDocsFromServer(seenCommentsRef),
      ]);
      // first, so that no app adds anything meanwhile
      await deleteRefs(connections.docs.map((item) => item.ref));
      await deleteContents();
      await deleteRefs([
        ...seenComments.docs.map((item) => item.ref),
        ...Array.from({ length: MAX_SCENE_CHUNKS }, (_, index) =>
          chunkRef(libraryRef, index),
        ),
        libraryRef,
        spaceRef,
      ]);
    },
  };
};
