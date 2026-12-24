/**
 * Changes that aren't in the account yet, kept in the browser until they are.
 * Apart from the whiteboard's own storage (`LocalData`), which holds the
 * drawing of whoever isn't signed in.
 */
import { createStore, del, get, keys, set } from "idb-keyval";

import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import type { ParentId } from "./types";

export type Draft = {
  name: string;
  parentId: ParentId;
  json: string;
  imageIds: string[];
  /** images not uploaded yet */
  images: BinaryFileData[];
  baseRevision: number;
  previousSaveIds: string[];
};

export type Drafts = ReturnType<typeof createDrafts>;

const draftsStore = createStore("excalidraw-accounts-db", "drafts-store");

export const createDrafts = (uid: string) => {
  const getKey = (drawingId: string) => `${uid}/${drawingId}`;

  const getKeys = async () =>
    (await keys<string>(draftsStore)).filter((key) =>
      key.startsWith(getKey("")),
    );

  return {
    get: (drawingId: string) => get<Draft>(getKey(drawingId), draftsStore),

    set: (drawingId: string, draft: Draft) =>
      set(getKey(drawingId), draft, draftsStore),

    delete: (drawingId: string) => del(getKey(drawingId), draftsStore),

    /** ids of drawings with changes that aren't saved */
    list: async () =>
      (await getKeys()).map((key) => key.slice(getKey("").length)),

    clear: async () => {
      await Promise.all((await getKeys()).map((key) => del(key, draftsStore)));
    },
  };
};
