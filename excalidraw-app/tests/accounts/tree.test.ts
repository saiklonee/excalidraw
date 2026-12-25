import {
  canMoveFolder,
  getContents,
  getDepth,
  getDescendantFolderIds,
  getPath,
  getVisibleParentId,
  isExpired,
  isInTrash,
  MAX_FOLDER_DEPTH,
} from "../../accounts/tree";

import type { Drawing, Folder, ParentId } from "../../accounts/types";

const folder = (id: string, parentId: ParentId = null): Folder => ({
  id,
  name: id,
  parentId,
  updatedAt: 0,
  trashedAt: null,
});

const folders = [folder("a"), folder("b", "a"), folder("c", "b"), folder("d")];

describe("folder tree", () => {
  it("should find the path and depth", () => {
    expect(getPath(folders, "c").map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(getPath(folders, null)).toEqual([]);
    expect(getDepth(folders, "c")).toBe(3);
  });

  it("should find all folders below", () => {
    expect([...getDescendantFolderIds(folders, "a")].sort()).toEqual([
      "b",
      "c",
    ]);
  });

  it("should refuse to move a folder into itself or below itself", () => {
    expect(canMoveFolder(folders, "a", "a")).toBe(false);
    expect(canMoveFolder(folders, "a", "c")).toBe(false);
    expect(canMoveFolder(folders, "a", "d")).toBe(true);
    expect(canMoveFolder(folders, "c", null)).toBe(true);
  });

  it("should count the moved folder's own subfolders towards the depth", () => {
    const deep = Array.from({ length: MAX_FOLDER_DEPTH - 1 }, (_, index) =>
      folder(`f${index}`, index ? `f${index - 1}` : null),
    );
    const last = deep[deep.length - 1].id;
    const all = [...deep, folder("x"), folder("y"), folder("z", "y")];
    expect(canMoveFolder(all, "x", last)).toBe(true);
    expect(canMoveFolder(all, "y", last)).toBe(false);
  });

  it("should not hang on a loop, and show its content at the top level", () => {
    const loop = [folder("a", "b"), folder("b", "a"), folder("c", "b")];
    expect(getPath(loop, "a").length).toBe(2);
    expect(getDescendantFolderIds(loop, "a").has("b")).toBe(true);
    expect(getVisibleParentId(loop, loop[0])).toBe(null);
    expect(getVisibleParentId(loop, { id: "file", parentId: "a" })).toBe(null);
  });

  it("should show items of a deleted folder at the top level", () => {
    const orphan = folder("child", "gone");
    const all = [...folders, orphan];
    expect(getVisibleParentId(all, orphan)).toBe(null);
    // still inside its own, existing, folder
    expect(getVisibleParentId(all, { id: "file", parentId: "child" })).toBe(
      "child",
    );
    expect(getVisibleParentId(all, folders[2])).toBe("b");
  });

  describe("trash", () => {
    const trashed = (item: Folder): Folder => ({ ...item, trashedAt: 1 });
    const drawing = (
      id: string,
      parentId: ParentId,
      trashedAt: number | null = null,
    ) => ({ id, parentId, trashedAt } as Drawing);

    it("should have all that's in a trashed folder", () => {
      const all = [folder("a"), trashed(folder("b", "a")), folder("c", "b")];
      expect(isInTrash(all, all[0])).toBe(false);
      expect(isInTrash(all, all[1])).toBe(true);
      expect(isInTrash(all, all[2])).toBe(true);
      expect(isInTrash(all, drawing("x", "c"))).toBe(true);
      expect(isInTrash(all, drawing("x", "a"))).toBe(false);
      expect(isInTrash(all, drawing("x", null, 1))).toBe(true);
      // its folder is gone, so it's at the top level
      expect(isInTrash(all, drawing("x", "gone"))).toBe(false);
    });

    it("should not count what was trashed on its own to a folder", () => {
      const all = [
        trashed(folder("a")),
        folder("b", "a"),
        trashed(folder("c", "a")),
        folder("d", "c"),
      ];
      const contents = getContents(
        all,
        [
          drawing("1", "a"),
          drawing("2", "b"),
          drawing("3", "b", 1),
          drawing("4", "d"),
          drawing("5", null),
        ],
        "a",
      );
      expect(contents.folders.map(({ id }) => id)).toEqual(["b"]);
      expect(contents.drawings.map(({ id }) => id)).toEqual(["1", "2"]);
    });

    it("should keep things for 30 days", () => {
      const day = 24 * 60 * 60 * 1000;
      expect(isExpired({ trashedAt: 0 }, 29 * day)).toBe(false);
      expect(isExpired({ trashedAt: 0 }, 31 * day)).toBe(true);
      expect(isExpired({ trashedAt: null }, 31 * day)).toBe(false);
    });
  });
});
