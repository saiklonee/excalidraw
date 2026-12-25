/** Where a comment's pin is: on the canvas, or on a shape and moving with it. */
import { isBoundToContainer, isFrameLikeElement } from "@excalidraw/element";
import {
  getElementAbsoluteCoords,
  hitElementItself,
  isLinearElement,
} from "@excalidraw/element";
import { pointFrom, pointRotateRads } from "@excalidraw/math";

import type {
  ElementsMap,
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { GlobalPoint, Radians } from "@excalidraw/math";

import type { Pin } from "../types";

type Point = { x: number; y: number };

/** how close to a line is on it */
const LINE_THRESHOLD = 10;

const rotate = ({ x, y }: Point, center: Point, angle: number): Point => {
  const [rotatedX, rotatedY] = pointRotateRads(
    pointFrom<GlobalPoint>(x, y),
    pointFrom<GlobalPoint>(center.x, center.y),
    angle as Radians,
  );
  return { x: rotatedX, y: rotatedY };
};

const getBox = (element: ExcalidrawElement, elementsMap: ElementsMap) => {
  const [x1, y1, x2, y2, x, y] = getElementAbsoluteCoords(element, elementsMap);
  return { x1, y1, x2, y2, center: { x, y } };
};

const isOn = (
  point: Point,
  element: NonDeletedExcalidrawElement,
  elementsMap: ElementsMap,
) => {
  if (isLinearElement(element)) {
    // most of the box around a line is empty
    return hitElementItself({
      point: pointFrom<GlobalPoint>(point.x, point.y),
      element,
      threshold: LINE_THRESHOLD,
      elementsMap,
    });
  }
  const { x1, y1, x2, y2, center } = getBox(element, elementsMap);
  const { x, y } = rotate(point, center, -element.angle);
  return x >= x1 && x <= x2 && y >= y1 && y <= y2;
};

const getFraction = (value: number, start: number, end: number) =>
  end - start < 1 ? 0.5 : (value - start) / (end - start);

/** On the topmost shape at that place, if there's one. */
export const createPin = (
  point: Point,
  elements: readonly NonDeletedExcalidrawElement[],
  elementsMap: ElementsMap,
): Pin => {
  const isHit = (element: NonDeletedExcalidrawElement) =>
    !isBoundToContainer(element) && isOn(point, element, elementsMap);
  const element =
    elements.findLast(
      (element) => !isFrameLikeElement(element) && isHit(element),
    ) ??
    // what's in a frame goes first, wherever the frame is
    elements.findLast(
      (element) => isFrameLikeElement(element) && isHit(element),
    );
  if (!element) {
    return { ...point, element: null };
  }
  const { x1, y1, x2, y2, center } = getBox(element, elementsMap);
  const { x, y } = rotate(point, center, -element.angle);
  return {
    ...point,
    element: {
      id: element.id,
      x: getFraction(x, x1, x2),
      y: getFraction(y, y1, y2),
    },
  };
};

/** On the canvas. Where it was put first, if its shape is gone. */
export const getPinPosition = (pin: Pin, elementsMap: ElementsMap): Point => {
  const element = pin.element && elementsMap.get(pin.element.id);
  if (!pin.element || !element || element.isDeleted) {
    return { x: pin.x, y: pin.y };
  }
  const { x1, y1, x2, y2, center } = getBox(element, elementsMap);
  return rotate(
    {
      x: x1 + (x2 - x1) * pin.element.x,
      y: y1 + (y2 - y1) * pin.element.y,
    },
    center,
    element.angle,
  );
};
