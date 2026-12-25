import { viewportCoordsToSceneCoords } from "@excalidraw/common";
import { getElementBounds, syncInvalidIndices } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/excalidraw";

import type { ElementsMap, ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { newIconImage, newIconLabel, toIconImage } from "./iconElements";

import type { Icon, IconCatalog } from "./catalog";

const SPACING = 40;
/** So that icons with short names line up with others. */
const MIN_STEP = 100;

export const getIconURL = (id: string) => `/icons/${id}.svg`;

const load = async (url: string) => {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Loading ${url} failed with ${response.status}`);
  }
  return response;
};

let catalog: Promise<IconCatalog> | null = null;

export const loadIconCatalog = () => {
  catalog ??= load("/icons/index.json").then((response) => response.json());
  catalog.catch(() => {
    // so that it can be tried again
    catalog = null;
  });
  return catalog;
};

type Box = { x: number; y: number; width: number; height: number };

const contains = (outer: Box, inner: Box) =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.width >= inner.x + inner.width &&
  outer.y + outer.height >= inner.y + inner.height;

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

/** 0, 1, 2 … and then -1, -2 … */
const getSteps = (size: number, room: number) => {
  const count = Math.ceil(room / size);
  return [
    ...Array.from({ length: count }, (_, i) => i),
    ...Array.from({ length: count }, (_, i) => -i - 1),
  ];
};

/**
 * The first free place in view: to the right, then below. If there's none, it's
 * the one asked for.
 */
export const findFreePlace = (
  box: Box,
  view: Box,
  elements: readonly ExcalidrawElement[],
) => {
  const elementsMap: ElementsMap = new Map(
    elements.map((element) => [element.id, element]),
  );
  const taken = elements.map((element) => {
    const [x, y, right, bottom] = getElementBounds(element, elementsMap);
    return { x, y, width: right - x, height: bottom - y };
  });
  const stepX = Math.max(box.width, MIN_STEP) + SPACING;
  const stepY = Math.max(box.height, MIN_STEP) + SPACING;
  for (const row of getSteps(stepY, view.height)) {
    for (const column of getSteps(stepX, view.width)) {
      const place = {
        ...box,
        x: box.x + column * stepX,
        y: box.y + row * stepY,
      };
      const withSpace = {
        x: place.x - SPACING / 2,
        y: place.y - SPACING / 2,
        width: place.width + SPACING,
        height: place.height + SPACING,
      };
      if (
        contains(view, place) &&
        !taken.some(
          (other) =>
            // a box around several shapes is there to be put things in
            overlaps(withSpace, other) && !contains(other, withSpace),
        )
      ) {
        return place;
      }
    }
  }
  return box;
};

/** Adds an icon with its name, and selects it. */
export const insertIcon = async (
  api: ExcalidrawImperativeAPI,
  icon: Icon,
  /** where it was dropped, or the part of the window to put it in */
  at: { clientX: number; clientY: number } | { view: DOMRectReadOnly },
) => {
  const image = await load(getIconURL(icon.id))
    .then((response) => response.text())
    .then((svg) => toIconImage(icon, svg));

  const element = newIconImage(image, { x: 0, y: 0 });
  const label = newIconLabel(element, icon.name);

  const width = Math.max(element.width, label.width);
  const height = label.y + label.height;
  const appState = api.getAppState();
  let place;
  if ("view" in at) {
    const { left, top, right, bottom } = at.view;
    const start = viewportCoordsToSceneCoords(
      { clientX: left, clientY: top },
      appState,
    );
    const end = viewportCoordsToSceneCoords(
      { clientX: right, clientY: bottom },
      appState,
    );
    place = findFreePlace(
      {
        x: (start.x + end.x - width) / 2,
        y: (start.y + end.y - height) / 2,
        width,
        height,
      },
      { ...start, width: end.x - start.x, height: end.y - start.y },
      api.getSceneElements(),
    );
  } else {
    // people hold it by the icon, not by the name
    const { x, y } = viewportCoordsToSceneCoords(at, appState);
    place = { x: x - width / 2, y: y - element.height / 2 };
  }
  const dx = place.x + (width - element.width) / 2;
  const added = [element, label].map((each) => ({
    ...each,
    x: each.x + dx,
    y: each.y + place.y,
  }));

  api.setActiveTool({ type: "selection" });
  api.updateScene({
    elements: syncInvalidIndices([
      ...api.getSceneElementsIncludingDeleted(),
      ...added,
    ]),
    appState: {
      selectedElementIds: Object.fromEntries(
        added.map(({ id }) => [id, true as const]),
      ),
      selectedGroupIds: { [element.groupIds[0]]: true },
      editingGroupId: null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  // last, as only images that are in the drawing get loaded
  api.addFiles([image.file]);
};
