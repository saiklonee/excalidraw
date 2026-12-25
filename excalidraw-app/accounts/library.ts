/**
 * Keeps the shape library in the account, for the editor's `useHandleLibrary`.
 *
 * What's changed here is applied to what the account has by then, so that
 * nothing gets lost when several devices change it. If saving fails, the next
 * save has all that's missing.
 */
import {
  getLibraryItemsHash,
  mergeLibraryItems,
} from "@excalidraw/excalidraw/data/library";
import { restoreLibraryItems } from "@excalidraw/excalidraw/data/restore";

import type { LibraryItems } from "@excalidraw/excalidraw/types";

import { LibraryIndexedDBAdapter } from "../data/LocalData";

import { RevisionConflictError } from "./store";

import type { AccountStore } from "./store";

const MAX_TRIES = 5;

type Saved = { revision: number; items: LibraryItems };

/** Does to `current` what was done to `before` to get `after`. */
export const applyLibraryChanges = (
  before: LibraryItems,
  after: LibraryItems,
  current: LibraryItems,
): LibraryItems => {
  const beforeById = new Map(before.map((item) => [item.id, item]));
  const afterIds = new Set(after.map(({ id }) => id));
  const changed = new Map(
    after
      .filter((item) => {
        const previous = beforeById.get(item.id);
        return (
          !previous ||
          getLibraryItemsHash([previous]) !== getLibraryItemsHash([item])
        );
      })
      .map((item) => [item.id, item]),
  );
  const kept = current
    .filter(({ id }) => afterIds.has(id) || !beforeById.has(id))
    .map((item) => {
      const change = changed.get(item.id);
      changed.delete(item.id);
      return change ?? item;
    });
  // the latest come first in the editor
  return [...changed.values(), ...kept];
};

export type AccountLibrary = ReturnType<typeof createAccountLibrary>;

export const createAccountLibrary = (
  store: Pick<AccountStore, "loadLibrary" | "saveLibrary">,
) => {
  /** what the account has, as far as is known */
  let saved: Saved | null = null;
  /** what it should have, if that isn't saved */
  let unsaved: LibraryItems | null = null;
  let lastTask: Promise<unknown> = Promise.resolve();

  /** One at a time. */
  const queue = <T>(task: () => Promise<T>): Promise<T> => {
    const result = lastTask.then(task);
    lastTask = result.catch(() => {});
    return result;
  };

  const refresh = async (): Promise<Saved> => {
    const library = await store.loadLibrary();
    const latest: Saved = {
      revision: library?.revision ?? 0,
      items: library ? JSON.parse(library.json).libraryItems : [],
    };
    if (saved && unsaved) {
      unsaved = applyLibraryChanges(saved.items, unsaved, latest.items);
    }
    saved = latest;
    return latest;
  };

  const push = async () => {
    for (let tries = 1; unsaved; tries++) {
      const { revision } = saved ?? (await refresh());
      const items: LibraryItems = unsaved;
      try {
        saved = {
          revision: await store.saveLibrary(
            JSON.stringify({ libraryItems: items }),
            revision,
          ),
          items,
        };
        unsaved = null;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || tries === MAX_TRIES) {
          throw error;
        }
        await refresh();
      }
    }
  };

  return {
    load: ({ source }: { source: "load" | "save" }) =>
      queue(async () => {
        const { items } = source === "save" && saved ? saved : await refresh();
        return { libraryItems: unsaved ?? items };
      }),

    save: ({ libraryItems }: { libraryItems: LibraryItems }) =>
      queue(async () => {
        unsaved = libraryItems;
        await push();
      }),

    /** For when the connection is back. */
    retry: () => queue(push),

    add: (libraryItems: LibraryItems) =>
      queue(async () => {
        const { items } = await refresh();
        unsaved = mergeLibraryItems(unsaved ?? items, libraryItems);
        await push();
      }),
  };
};

const getOfferKey = (uid: string) => `excalidraw-library-offered-${uid}`;

/** The shapes in this browser's own library, unless they were offered before. */
export const getLibraryToOffer = async (
  uid: string,
): Promise<LibraryItems | null> => {
  if (localStorage.getItem(getOfferKey(uid)) !== null) {
    return null;
  }
  const data = await LibraryIndexedDBAdapter.load();
  const items = restoreLibraryItems(data?.libraryItems ?? [], "unpublished");
  return items.length ? items : null;
};

export const setLibraryOffered = (uid: string) =>
  localStorage.setItem(getOfferKey(uid), "true");
