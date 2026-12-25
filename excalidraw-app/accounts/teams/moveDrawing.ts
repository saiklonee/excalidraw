import type { FileId } from "@excalidraw/element/types";

import { isInTrash, MAX_DRAWINGS } from "../tree";

import type { AccountStore } from "../store";
import type { Drawing } from "../types";

const MAX_TRIES = 5;
const MAX_IMAGES_AT_ONCE = 5;

export class PlaceFullError extends Error {}

/**
 * Moves a drawing between an account and a team, or two teams: it's copied
 * first, and only then deleted where it was. Returns its new id. Comments, and
 * the link for others, aren't moved.
 */
export const moveDrawing = async (
  from: AccountStore,
  to: AccountStore,
  { id }: Drawing,
  /** nobody should go on with the original */
  beforeDelete: () => Promise<unknown>,
): Promise<string> => {
  const [folders, drawings] = await Promise.all([
    to.listFolders(),
    to.listDrawings(),
  ]);
  if (
    drawings.filter((drawing) => !isInTrash(folders, drawing)).length >=
    MAX_DRAWINGS
  ) {
    throw new PlaceFullError();
  }

  const copiedImageIds = new Set<string>();
  const copyImages = async (imageIds: readonly string[]) => {
    const missingIds = imageIds.filter(
      (imageId) => !copiedImageIds.has(imageId),
    );
    const copyNext = async (): Promise<void> => {
      const imageId = missingIds.shift();
      if (imageId) {
        const image = await from.loadImage(imageId as FileId, id);
        // else it was missing before
        if (image) {
          await to.saveImage(image);
        }
        copiedImageIds.add(imageId);
        await copyNext();
      }
    };
    await Promise.all(Array.from({ length: MAX_IMAGES_AT_ONCE }, copyNext));
  };

  let { drawing, json } = await from.loadScene(id);
  await copyImages(drawing.imageIds);
  const newId = await to.createDrawing(drawing.name, null, {
    json,
    imageIds: drawing.imageIds,
  });
  for (let tries = 1; ; tries++) {
    await beforeDelete();
    // someone may still have drawn meanwhile
    const latest = await from.loadScene(id);
    if (latest.drawing.revision === drawing.revision) {
      break;
    }
    if (tries === MAX_TRIES) {
      throw new Error("The drawing kept changing while it was being moved");
    }
    ({ drawing, json } = latest);
    await copyImages(drawing.imageIds);
    await to.saveScene(newId, {
      json,
      imageIds: drawing.imageIds,
      baseRevision: tries,
      saveId: "",
      previousSaveIds: [],
    });
  }
  // if deleting it fails, that's where it stays
  await from.trash("drawing", id);
  await from.deleteTrashed(new Set([id]));
  return newId;
};
