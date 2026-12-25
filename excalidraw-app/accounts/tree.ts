import type { Folder, ParentId } from "./types";

export const MAX_DRAWINGS = 200;
export const MAX_FOLDER_DEPTH = 10;

/** Folders from the top level down to `id`, which is included. */
export const getPath = (folders: readonly Folder[], id: ParentId): Folder[] => {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path: Folder[] = [];
  const seen = new Set<string>();
  let current = id === null ? undefined : byId.get(id);
  // `seen`: two devices moving folders at once can leave a loop behind
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current);
    current =
      current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return path;
};

/** 1 for a folder at the top level, 0 for the top level itself. */
export const getDepth = (folders: readonly Folder[], id: ParentId) =>
  getPath(folders, id).length;

/** Every folder below `id`, `id` not included. */
export const getDescendantFolderIds = (
  folders: readonly Folder[],
  id: string,
): Set<string> => {
  const descendants = new Set<string>();
  const queue = [id];
  while (queue.length) {
    const parentId = queue.pop()!;
    for (const folder of folders) {
      if (
        folder.parentId === parentId &&
        folder.id !== id &&
        !descendants.has(folder.id)
      ) {
        descendants.add(folder.id);
        queue.push(folder.id);
      }
    }
  }
  return descendants;
};

const getHeight = (folders: readonly Folder[], id: string): number => {
  const depth = getDepth(folders, id);
  let height = 1;
  for (const descendantId of getDescendantFolderIds(folders, id)) {
    height = Math.max(height, getDepth(folders, descendantId) - depth + 1);
  }
  return height;
};

export const canMoveFolder = (
  folders: readonly Folder[],
  id: string,
  targetId: ParentId,
) =>
  id !== targetId &&
  (targetId === null || !getDescendantFolderIds(folders, id).has(targetId)) &&
  getDepth(folders, targetId) + getHeight(folders, id) <= MAX_FOLDER_DEPTH;

/**
 * The folder an item shows up in: the top level if its own folder is gone
 * (deleted on another device), or is part of a loop, so it can't get lost.
 */
export const getVisibleParentId = (
  folders: readonly Folder[],
  item: { id: string; parentId: ParentId },
): ParentId => {
  const path = getPath(folders, item.parentId);
  if (!path.length) {
    return null;
  }
  const isLoop = folders.some((folder) => folder.id === path[0].parentId);
  return isLoop ? null : item.parentId;
};
