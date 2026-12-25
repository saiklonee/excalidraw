import { isInitializedImageElement } from "@excalidraw/element";
import { getNonDeletedElements } from "@excalidraw/excalidraw";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";

import type { FileId } from "@excalidraw/element/types";

import { STORAGE_KEYS } from "../app_constants";
import { importFromLocalStorage } from "../data/localStorage";
import { LocalData } from "../data/LocalData";

import { getVersions } from "./live/merge";

import type { SerializedScene } from "./saver";
import type { AccountStore } from "./store";
import type { ParentId, Scene } from "./types";

export const serializeScene = ({
  elements,
  appState,
  files,
}: Scene): SerializedScene => {
  const images = elements.filter(isInitializedImageElement);
  return {
    json: serializeAsJSON(
      getNonDeletedElements(elements),
      appState,
      {},
      "database",
    ),
    // with those of deleted elements, as the deletion can still be undone
    imageIds: [...new Set(images.map((element) => element.fileId))],
    images: images.flatMap(({ fileId }) => files[fileId] ?? []),
    versions: getVersions(elements),
    viewBackgroundColor: appState.viewBackgroundColor,
  };
};

export const EMPTY_SCENE = () =>
  serializeScene({ elements: [], appState: {}, files: {} });

/** The drawing of the whiteboard at `/`, if there is one. */
export const getBrowserDrawing = () => {
  const { elements, appState } = importFromLocalStorage();
  const drawn = getNonDeletedElements(elements);
  return drawn.length ? { elements: drawn, appState: appState ?? {} } : null;
};

/** Copies it, so it stays on the whiteboard as well. */
export const addBrowserDrawing = async (
  store: AccountStore,
  name: string,
  parentId: ParentId,
) => {
  const drawing = getBrowserDrawing();
  if (!drawing) {
    return null;
  }
  const fileIds = drawing.elements
    .filter(isInitializedImageElement)
    .map((element) => element.fileId);
  const { loadedFiles } = await LocalData.fileStorage.getFiles([
    ...new Set<FileId>(fileIds),
  ]);
  const scene = serializeScene({
    ...drawing,
    files: Object.fromEntries(loadedFiles.map((file) => [file.id, file])),
  });
  for (const image of loadedFiles) {
    await store.saveImage(image);
  }
  return store.createDrawing(name, parentId, scene);
};

const getOfferKey = (uid: string) =>
  `${STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS}-offered-${uid}`;

export const wasBrowserDrawingOffered = (uid: string) =>
  localStorage.getItem(getOfferKey(uid)) !== null;

export const setBrowserDrawingOffered = (uid: string) =>
  localStorage.setItem(getOfferKey(uid), "true");
