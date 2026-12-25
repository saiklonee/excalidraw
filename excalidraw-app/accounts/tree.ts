import type { Drawing, Folder, ParentId } from "./types";

/** not counting those in the trash */
export const MAX_DRAWINGS = 200;
export const MAX_FOLDER_DEPTH = 10;
/** how long things are kept in the trash */
export const TRASH_DAYS = 30;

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

/** Whether it, or a folder it's in, was put in the trash. */
export const isInTrash = (
  folders: readonly Folder[],
  item: { parentId: ParentId; trashedAt: number | null },
) =>
  item.trashedAt !== null ||
  getPath(folders, item.parentId).some(({ trashedAt }) => trashedAt !== null);

/**
 * All that goes with a folder when it's deleted. Without what was put in the
 * trash on its own, which stays there.
 */
export const getContents = (
  folders: readonly Folder[],
  drawings: readonly Drawing[],
  folderId: string,
): { folders: Folder[]; drawings: Drawing[] } => {
  const ids = getDescendantFolderIds(
    folders.filter(({ trashedAt }) => trashedAt === null),
    folderId,
  );
  return {
    folders: folders.filter(({ id }) => ids.has(id)),
    drawings: drawings.filter(
      ({ parentId, trashedAt }) =>
        trashedAt === null &&
        parentId !== null &&
        (parentId === folderId || ids.has(parentId)),
    ),
  };
};

export const isExpired = (
  { trashedAt }: { trashedAt: number | null },
  now: number,
) => trashedAt !== null && now - trashedAt > TRASH_DAYS * 24 * 60 * 60 * 1000;
