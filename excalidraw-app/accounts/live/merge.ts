/** Bringing versions of a shared drawing together. */
import { reconcileElements, restoreElements } from "@excalidraw/excalidraw";
import { arrayToMap, randomInteger } from "@excalidraw/common";
import { orderByFractionalIndex } from "@excalidraw/element";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type { AppState } from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";

export type ElementVersion = Pick<
  ExcalidrawElement,
  "version" | "versionNonce" | "isDeleted"
>;

/** By element id. */
export type Versions = Map<string, ElementVersion>;

/**
 * Someone may have deleted an element that's only here in an earlier version,
 * and how high its version was by then isn't known. This is higher.
 */
const RESTORED_VERSION_STEP = 100_000;

/** As they are now: elements can change in place. */
export const getVersions = (elements: readonly ExcalidrawElement[]): Versions =>
  new Map(
    elements.map(({ id, version, versionNonce, isDeleted }) => [
      id,
      { version, versionNonce, isDeleted },
    ]),
  );

type Version = Omit<ElementVersion, "isDeleted">;

export const isSameVersion = (a: Version | undefined, b: Version | undefined) =>
  a?.version === b?.version && a?.versionNonce === b?.versionNonce;

/** Of two with the same number, the one with the lower nonce wins. */
export const isNewerVersion = (a: Version, b: Version) =>
  a.version > b.version ||
  (a.version === b.version && a.versionNonce < b.versionNonce);

export const isBeingEdited = (id: string, appState: AppState) =>
  appState.editingTextElement?.id === id ||
  appState.resizingElement?.id === id ||
  appState.newElement?.id === id;

export type Merged = {
  elements: OrderedExcalidrawElement[];
  /**
   * Newer versions that were left out, as the element is being edited here:
   * what comes of that has to get a higher version.
   */
  leftOut: Versions;
};

/** Merges elements others changed. Of each, the newer version stays. */
export const mergeElements = (
  local: readonly OrderedExcalidrawElement[],
  remote: readonly ExcalidrawElement[],
  appState: AppState,
): Merged => {
  const restored = restoreElements(
    remote,
    null,
  ) as unknown as RemoteExcalidrawElement[];
  const elements = reconcileElements(local, restored, appState);
  const merged = arrayToMap(elements);
  const leftOut: Versions = new Map();
  for (const element of restored) {
    if (isNewerVersion(element, merged.get(element.id)!)) {
      leftOut.set(element.id, getVersions([element]).get(element.id)!);
    }
  }
  return { elements, leftOut };
};

/**
 * Merges the drawing as someone else saved it. It has no deleted elements, so
 * what's missing from it is either new here or was deleted there: it's the
 * latter if it was saved (`base`) and hasn't changed here since.
 */
export const mergeSaved = (
  local: readonly OrderedExcalidrawElement[],
  saved: readonly ExcalidrawElement[],
  base: Versions,
  appState: AppState,
): Merged & {
  /** whether there's something here that isn't in `saved` */
  hasUnsaved: boolean;
} => {
  const savedById = arrayToMap(saved);
  const { elements, leftOut } = mergeElements(
    local.filter(
      (element) =>
        element.isDeleted ||
        savedById.has(element.id) ||
        !isSameVersion(base.get(element.id), element) ||
        isBeingEdited(element.id, appState),
    ),
    saved,
    appState,
  );
  return {
    elements,
    leftOut,
    hasUnsaved: elements.some((element) => {
      const savedElement = savedById.get(element.id);
      return element.isDeleted
        ? !!savedElement
        : !isSameVersion(savedElement, element);
    }),
  };
};

/**
 * Goes back to an earlier version, as a change that wins over what others
 * have: elements get higher versions, and those added since are deleted.
 */
export const revertElements = (
  current: readonly OrderedExcalidrawElement[],
  earlier: readonly ExcalidrawElement[],
): OrderedExcalidrawElement[] => {
  const currentById = arrayToMap(current);
  const earlierById = arrayToMap(earlier);
  const change = <T extends ExcalidrawElement>(
    element: T,
    changes: { version: number; isDeleted: boolean },
  ): T => ({
    ...element,
    ...changes,
    versionNonce: randomInteger(),
    updated: Date.now(),
  });

  return orderByFractionalIndex([
    ...restoreElements(earlier, null).map((element) => {
      const currentElement = currentById.get(element.id);
      if (
        currentElement &&
        !currentElement.isDeleted &&
        isSameVersion(currentElement, element)
      ) {
        return currentElement;
      }
      return change(element, {
        version: currentElement
          ? Math.max(currentElement.version, element.version) + 1
          : element.version + RESTORED_VERSION_STEP,
        isDeleted: false,
      });
    }),
    ...current
      .filter(({ id }) => !earlierById.has(id))
      .map((element) =>
        element.isDeleted
          ? element
          : change(element, { version: element.version + 1, isDeleted: true }),
      ),
  ] as OrderedExcalidrawElement[]);
};
