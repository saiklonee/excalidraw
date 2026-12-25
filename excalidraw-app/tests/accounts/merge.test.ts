import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";

import type { AppState } from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import {
  getVersions,
  mergeElements,
  mergeSaved,
  revertElements,
} from "../../accounts/live/merge";

const appState = getDefaultAppState() as unknown as AppState;

let index = 0;
const box = (
  id: string,
  version: number,
  other: { isDeleted?: boolean; x?: number; versionNonce?: number } = {},
) =>
  ({
    ...API.createElement({ type: "rectangle", id, x: other.x }),
    index: `a${(index++ % 10).toString()}`,
    version,
    versionNonce: version * 10,
    ...other,
  } as unknown as OrderedExcalidrawElement);

const summarize = (elements: readonly OrderedExcalidrawElement[]) =>
  Object.fromEntries(
    elements.map(({ id, version, isDeleted }) => [
      id,
      isDeleted ? `${version} deleted` : version,
    ]),
  );

describe("merging a shared drawing", () => {
  beforeEach(() => {
    index = 0;
  });

  it("should keep the newer version of each element", () => {
    const merged = mergeElements(
      [box("a", 3), box("b", 1), box("mine", 1)],
      [box("a", 2), box("b", 4, { isDeleted: true }), box("theirs", 1)],
      appState,
    );
    expect(summarize(merged.elements)).toEqual({
      a: 3,
      b: "4 deleted",
      mine: 1,
      theirs: 1,
    });
    expect(merged.leftOut.size).toBe(0);
  });

  it("should end up the same on both sides for equal versions", () => {
    const mine = box("a", 2, { versionNonce: 5, x: 1 });
    const theirs = box("a", 2, { versionNonce: 4, x: 2 });
    for (const [local, remote] of [
      [mine, theirs],
      [theirs, mine],
    ]) {
      expect(mergeElements([local], [remote], appState).elements[0].x).toBe(2);
    }
  });

  it("should leave alone what's being edited, and tell about it", () => {
    const text = box("t", 2);
    const merged = mergeElements([text], [box("t", 7)], {
      ...appState,
      resizingElement: text,
    } as AppState);
    expect(summarize(merged.elements)).toEqual({ t: 2 });
    expect(merged.leftOut.get("t")).toMatchObject({ version: 7 });
  });

  it("should delete what was deleted elsewhere, but not what's new or changed here", () => {
    const base = getVersions([box("same", 2), box("changed", 2)]);
    const merged = mergeSaved(
      [box("same", 2), box("changed", 3), box("new", 1)],
      [box("other", 1)],
      base,
      appState,
    );
    expect(summarize(merged.elements)).toEqual({
      changed: 3,
      new: 1,
      other: 1,
    });
    expect(merged.hasUnsaved).toBe(true);
  });

  it("should not bring back what was deleted here", () => {
    const merged = mergeSaved(
      [box("a", 3, { isDeleted: true })],
      [box("a", 2)],
      getVersions([box("a", 2)]),
      appState,
    );
    expect(summarize(merged.elements)).toEqual({ a: "3 deleted" });
    expect(merged.hasUnsaved).toBe(true);
  });

  it("should tell when there's nothing left to save", () => {
    const merged = mergeSaved(
      [box("a", 2), box("gone", 4, { isDeleted: true }), box("b", 1)],
      [box("a", 3)],
      getVersions([box("a", 2), box("b", 1)]),
      appState,
    );
    expect(merged.hasUnsaved).toBe(false);
  });

  it("should go back to an earlier version in a way that wins", () => {
    const current = [
      box("same", 2),
      box("changed", 9, { x: 50 }),
      box("added", 4),
      box("deleted", 6, { isDeleted: true }),
    ];
    const earlier = [
      box("same", 2),
      box("changed", 5, { x: 10 }),
      box("deleted", 5),
      box("unknown", 5),
    ];
    const reverted = revertElements(current, earlier);
    expect(summarize(reverted)).toEqual({
      same: 2,
      changed: 10,
      added: "5 deleted",
      deleted: 7,
      unknown: 100_005,
    });
    // for someone who still has the current version
    const theirs = mergeElements(current, reverted, appState).elements;
    expect(summarize(theirs)).toEqual(summarize(reverted));
    expect(theirs.find(({ id }) => id === "changed")!.x).toBe(10);
  });
});
