/** Slides are the drawing's frames. */
import { getCommonBounds, isFrameLikeElement } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

export type Slide = NonDeleted<ExcalidrawFrameLikeElement>;

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const GAP = 80;

const getOrder = (slide: Slide): number | null => {
  const order = slide.customData?.slideOrder;
  return typeof order === "number" ? order : null;
};

/** Top to bottom, and left to right for those next to each other. */
const sortByPlace = (slides: readonly Slide[]): Slide[] => {
  const rows: Slide[][] = [];
  for (const slide of [...slides].sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    if (row && slide.y < row[0].y + row[0].height / 2) {
      row.push(slide);
    } else {
      rows.push([slide]);
    }
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
};

/** Those that were put in order, then the others by their place. */
export const getSlides = (
  elements: readonly NonDeletedExcalidrawElement[],
): Slide[] =>
  sortByPlace(elements.filter((element) => isFrameLikeElement(element)))
    .map((slide) => ({ slide, order: getOrder(slide) ?? Infinity }))
    .sort((a, b) => (a.order === b.order ? 0 : a.order - b.order))
    .map(({ slide }) => slide);

/** What changes when a slide moves to another place in the order. */
export const getNewOrder = (
  slides: readonly Slide[],
  id: string,
  toIndex: number,
): Map<string, number> => {
  const moved = slides.find((slide) => slide.id === id);
  if (!moved) {
    return new Map();
  }
  const reordered = slides.filter((slide) => slide !== moved);
  reordered.splice(toIndex, 0, moved);
  return new Map(
    reordered.flatMap((slide, index) =>
      getOrder(slide) === index ? [] : [[slide.id, index]],
    ),
  );
};

export const getSlideTitle = (slide: Slide, index: number) =>
  slide.name?.trim() || `Slide ${index + 1}`;

/** Next to all there is, as large as the last slide. */
export const getNewSlideBox = (
  slides: readonly Slide[],
  elements: readonly ExcalidrawElement[],
  center: { x: number; y: number },
) => {
  const last = slides.at(-1);
  const width = last?.width ?? DEFAULT_WIDTH;
  const height = last?.height ?? DEFAULT_HEIGHT;
  if (!elements.length) {
    return {
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height,
    };
  }
  const [, top, right] = getCommonBounds(elements);
  return { x: right + GAP, y: last?.y ?? top, width, height };
};
