import {
  canMoveFolder,
  getDepth,
  getDescendantFolderIds,
  getPath,
  getVisibleParentId,
  MAX_FOLDER_DEPTH,
} from "../../accounts/tree";

import type { Folder, ParentId } from "../../accounts/types";

const folder = (id: string, parentId: ParentId = null): Folder => ({
  id,
  name: id,
  parentId,
  updatedAt: 0,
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
});
