import {
  bindBindingElement,
  convertToExcalidrawElements,
  fixBindingsAfterDeletion,
  getBoundTextElement,
  getContainerElement,
  getNonDeletedElements,
  isArrowElement,
  isBindableElement,
  isBoundToContainer,
  isElbowArrow,
  isFrameLikeElement,
  isLinearElement,
  isStickyNoteElement,
  isTextBindableContainer,
  isTextElement,
  newTextElement,
  redrawTextBoundingBox,
  Scene,
  setCustomTextMetricsProvider,
  syncInvalidIndices,
  unbindBindingElement,
  updateBoundArrow,
  updateBoundElements,
} from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";
import { DEFAULT_FONT_SIZE, DEFAULT_ZOOM, randomId } from "@excalidraw/common";
import { z } from "zod";

import type { ExcalidrawElementSkeleton } from "@excalidraw/element";
import type {
  ExcalidrawArrowElement,
  ExcalidrawElement,
  ExcalidrawImageElement,
  ExcalidrawLinearElement,
  ExcalidrawTextElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { LocalPoint } from "@excalidraw/math";

import {
  getIconLabels,
  getLabelPosition,
  isIconElement,
  isIconLabel,
  LABEL_FONT_SIZE,
  newIconImage,
  newIconLabel,
  wrapLabel,
} from "../icons/iconElements";

import { textMetrics } from "./textMetrics";

import type { IconImage } from "../icons/iconElements";

// there's no canvas to measure text on
setCustomTextMetricsProvider(textMetrics);

export const MAX_SHAPES_PER_CALL = 500;
const MAX_ELEMENTS = 10000;

/** Something the app can put right; the message is written for it. */
export class ShapeError extends Error {}

const coordinate = z.number().min(-1e6).max(1e6);
const size = z.number().min(1).max(1e5);
const color = z
  .string()
  .regex(/^(#[0-9a-f]{3,8}|[a-z]{3,30})$/i)
  .describe('Like "#1e1e1e", "red" or "transparent"');
const id = z.string().regex(/^[\w-]{1,64}$/);
const arrowhead = z.enum(["arrow", "triangle", "circle", "bar", "none"]);

const styleFields = {
  text: z
    .string()
    .max(20000)
    .optional()
    .describe(
      "The text of a text shape, the label in a shape or on an arrow, or the name below an icon",
    ),
  strokeColor: color.optional(),
  backgroundColor: color.optional(),
  fillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]).optional(),
  strokeWidth: z.number().min(0.5).max(20).optional(),
  strokeStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
  opacity: z.number().min(0).max(100).optional(),
  fontSize: z
    .number()
    .min(4)
    .max(400)
    .optional()
    .describe("20 by default, and 16 below icons"),
  points: z
    .array(z.tuple([coordinate, coordinate]))
    .min(2)
    .max(1000)
    .optional()
    .describe(
      "Lines, and arrow ends that aren't attached: the canvas positions it goes through",
    ),
  startArrowhead: arrowhead.optional(),
  endArrowhead: arrowhead.optional(),
};

export const newShapeSchema = z.object({
  id: id
    .optional()
    .describe("A name of your choice, to attach arrows to it or change it"),
  type: z.enum([
    "rectangle",
    "ellipse",
    "diamond",
    "stickynote",
    "text",
    "arrow",
    "line",
    "icon",
  ]),
  icon: z
    .string()
    .max(200)
    .optional()
    .describe('Icons: an id from find_icons, such as "aws/amazon-s3"'),
  x: coordinate.optional().describe("Left edge. Not for arrows and lines"),
  y: coordinate.optional().describe("Top edge. y grows downwards"),
  width: size
    .optional()
    .describe(
      "Fits the text if left out. For a text shape, where it wraps. Icons are 80 by 80",
    ),
  height: size.optional(),
  from: id.optional().describe("Arrows: id of the shape it starts at"),
  to: id.optional().describe("Arrows: id of the shape it points to"),
  ...styleFields,
});

export const shapeUpdateSchema = z.object({
  id: z.string().max(200),
  x: coordinate.optional(),
  y: coordinate.optional(),
  width: size.optional(),
  height: size.optional(),
  from: z.string().max(200).nullable().optional().describe("null detaches it"),
  to: z.string().max(200).nullable().optional().describe("null detaches it"),
  ...styleFields,
});

export type NewShape = z.infer<typeof newShapeSchema>;
export type ShapeUpdate = z.infer<typeof shapeUpdateSchema>;

type Arrow = NonDeleted<ExcalidrawArrowElement>;
type End = "start" | "end";
/** What icon shapes need, by the ids of the icons. */
export type IconImages = ReadonlyMap<string, IconImage>;

/** The name of an icon as it was before it was wrapped. */
const toOneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");

const getArrowhead = (value: z.infer<typeof arrowhead> | undefined) =>
  value === "none" ? null : value;

const getStyle = (shape: NewShape | ShapeUpdate) =>
  Object.fromEntries(
    Object.entries({
      strokeColor: shape.strokeColor,
      backgroundColor: shape.backgroundColor,
      fillStyle: shape.fillStyle,
      strokeWidth: shape.strokeWidth,
      strokeStyle: shape.strokeStyle,
      opacity: shape.opacity,
    }).filter(([, value]) => value !== undefined),
  );

const toLinearGeometry = (points: readonly (readonly [number, number])[]) => {
  const [[x, y]] = points;
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  return {
    x,
    y,
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    points: points.map(([px, py]) => pointFrom<LocalPoint>(px - x, py - y)),
  };
};

/** Where a line from the middle of a shape to a point leaves the shape. */
const getEdgePoint = (
  element: ExcalidrawElement,
  [tx, ty]: readonly [number, number],
): [number, number] => {
  const a = element.width / 2;
  const b = element.height / 2;
  const cx = element.x + a;
  const cy = element.y + b;
  const dx = tx - cx;
  const dy = ty - cy;
  if (!dx && !dy) {
    return [cx + a, cy];
  }
  const [ux, uy] = [Math.abs(dx) / a, Math.abs(dy) / b];
  const scale =
    element.type === "ellipse"
      ? Math.hypot(ux, uy)
      : element.type === "diamond"
      ? ux + uy
      : Math.max(ux, uy);
  return [cx + dx / scale, cy + dy / scale];
};

const getCenter = (element: ExcalidrawElement): [number, number] => [
  element.x + element.width / 2,
  element.y + element.height / 2,
];

const getScenePoints = (arrow: ExcalidrawLinearElement): [number, number][] =>
  arrow.points.map(([x, y]) => [arrow.x + x, arrow.y + y]);

class Editor {
  private scene: Scene;

  constructor(
    elements: readonly ExcalidrawElement[],
    private images: IconImages,
  ) {
    this.scene = new Scene(
      syncInvalidIndices(getNonDeletedElements(elements)),
      {
        skipValidation: true,
      },
    );
  }

  private get map() {
    return this.scene.getNonDeletedElementsMap();
  }

  getElements() {
    return this.scene.getNonDeletedElements();
  }

  private replace(elements: readonly ExcalidrawElement[]) {
    this.scene.replaceAllElements(syncInvalidIndices(elements), {
      skipValidation: true,
    });
  }

  /** A shape by the id apps know it by. Labels are part of their shape. */
  private find(shapeId: string) {
    const element = this.map.get(shapeId);
    if (
      !element ||
      isBoundToContainer(element) ||
      (isIconLabel(element) &&
        [...getIconLabels(this.getElements()).values()].includes(element))
    ) {
      throw new ShapeError(`There's no shape with the id "${shapeId}".`);
    }
    return element;
  }

  private findUnlocked(shapeId: string) {
    const element = this.find(shapeId);
    if (element.locked) {
      throw new ShapeError(
        `"${shapeId}" is locked, so it can't be changed or removed.`,
      );
    }
    return element;
  }

  private findBindable(shapeId: string) {
    const element = this.find(shapeId);
    if (!isBindableElement(element)) {
      throw new ShapeError(
        `An arrow can't be attached to "${shapeId}", which is a ${element.type}.`,
      );
    }
    return element;
  }

  private setBinding(arrow: Arrow, end: End, shapeId: string | null) {
    unbindBindingElement(arrow, end, this.scene);
    if (shapeId !== null) {
      bindBindingElement(
        arrow,
        this.findBindable(shapeId),
        "orbit",
        end,
        this.scene,
        DEFAULT_ZOOM,
      );
    }
  }

  private setLinearPoints(
    element: NonDeleted<ExcalidrawLinearElement>,
    points: readonly (readonly [number, number])[],
  ) {
    this.scene.mutateElement(element, toLinearGeometry(points));
  }

  /** Runs an arrow between what it's attached to, and puts its label on it. */
  private connect(
    arrow: Arrow,
    ends: { [key in End]?: string | null },
    points: readonly (readonly [number, number])[],
  ) {
    const next = points.map(([x, y]) => [x, y] as [number, number]);
    const bound = {
      start:
        ends.start !== undefined ? ends.start : arrow.startBinding?.elementId,
      end: ends.end !== undefined ? ends.end : arrow.endBinding?.elementId,
    };
    if (bound.start && bound.start === bound.end) {
      throw new ShapeError(
        `The arrow "${arrow.id}" can't start and end at the same shape.`,
      );
    }
    const start = bound.start ? this.findBindable(bound.start) : null;
    const end = bound.end ? this.findBindable(bound.end) : null;
    const last = next.length - 1;
    const startTarget = last > 1 ? next[1] : end ? getCenter(end) : next[last];
    const endTarget =
      last > 1 ? next[last - 1] : start ? getCenter(start) : next[0];
    if (start) {
      next[0] = getEdgePoint(start, startTarget);
    }
    if (end) {
      next[last] = getEdgePoint(end, endTarget);
    }
    this.setLinearPoints(arrow, next);
    this.setBinding(arrow, "start", bound.start ?? null);
    this.setBinding(arrow, "end", bound.end ?? null);
    updateBoundArrow(arrow, this.scene, this.map, undefined, false);
    this.redrawLabel(arrow);
  }

  private getLabel(element: NonDeletedExcalidrawElement) {
    const label =
      getBoundTextElement(element, this.map) ??
      (isIconElement(element) &&
        getIconLabels(this.getElements()).get(element.id));
    return (label && this.map.get(label.id)) as
      | NonDeleted<ExcalidrawTextElement>
      | undefined;
  }

  private redrawLabel(element: NonDeletedExcalidrawElement) {
    const label = getBoundTextElement(element, this.map);
    if (label) {
      redrawTextBoundingBox(label, element, this.scene);
    }
  }

  add(shapes: readonly NewShape[]) {
    const ids = shapes.map((shape) => shape.id ?? randomId());
    const taken = new Set(this.map.keys());
    for (const shapeId of ids) {
      if (taken.has(shapeId)) {
        throw new ShapeError(`There are two shapes with the id "${shapeId}".`);
      }
      taken.add(shapeId);
    }
    if (taken.size > MAX_ELEMENTS) {
      throw new ShapeError(
        `A drawing can have ${MAX_ELEMENTS} shapes at most.`,
      );
    }

    const icons = new Map(
      shapes.flatMap((shape, index) =>
        shape.type === "icon"
          ? [[ids[index], this.toIcon(shape, ids[index])] as const]
          : [],
      ),
    );
    const skeletons = shapes.flatMap((shape, index) =>
      shape.type === "icon" ? [] : [this.toSkeleton(shape, ids[index])],
    );
    // new shapes go on top, in the order given, each followed by its label
    const created = convertToExcalidrawElements(skeletons, {
      regenerateIds: false,
    });
    const createdById = new Map(
      created.map((element) => [element.id, element]),
    );
    const labels = new Map(
      created.flatMap((element) =>
        isTextElement(element) && element.containerId
          ? [[element.containerId, element] as const]
          : [],
      ),
    );
    this.replace([
      ...this.scene.getElementsIncludingDeleted(),
      ...ids.flatMap(
        (shapeId) =>
          icons.get(shapeId) ??
          [createdById.get(shapeId), labels.get(shapeId)].filter(
            (element) => element !== undefined,
          ),
      ),
    ]);

    // once every shape is there, as arrows can be given before what they join
    shapes.forEach((shape, index) => {
      const element = this.find(ids[index]);
      if (isArrowElement(element)) {
        this.connect(
          element as Arrow,
          { start: shape.from ?? null, end: shape.to ?? null },
          getScenePoints(element),
        );
      } else if (isTextElement(element) && shape.width) {
        this.scene.mutateElement(element, {
          width: shape.width,
          autoResize: false,
        });
        redrawTextBoundingBox(element, null, this.scene);
      }
    });
    return ids;
  }

  /** Where a shape that isn't an arrow or line goes. */
  private getPosition(shape: NewShape, name: string) {
    if (shape.x === undefined || shape.y === undefined) {
      throw new ShapeError(`${name} needs "x" and "y".`);
    }
    if (shape.from || shape.to || shape.points) {
      throw new ShapeError(`${name} can't have "from", "to" or "points".`);
    }
    return { x: shape.x, y: shape.y };
  }

  /** An icon, and its name below it. */
  private toIcon(
    shape: NewShape,
    shapeId: string,
  ): NonDeletedExcalidrawElement[] {
    const name = `The icon "${shapeId}"`;
    const image = shape.icon && this.images.get(shape.icon);
    if (!image) {
      throw new ShapeError(`${name} needs "icon", an id from find_icons.`);
    }
    const element = newIconImage(image, {
      id: shapeId,
      ...this.getPosition(shape, name),
      width: shape.width,
      height: shape.height,
      opacity: shape.opacity,
      status: "saved",
    });
    const text = shape.text ?? image.icon.name;
    return text.trim()
      ? [element, newIconLabel(element, text, shape)]
      : [element];
  }

  private toSkeleton(shape: NewShape, shapeId: string) {
    const base = { ...getStyle(shape), id: shapeId };
    const name = `The ${shape.type} "${shapeId}"`;
    const { type, text, fontSize } = shape;
    const label = text?.trim()
      ? { text, ...(fontSize && { fontSize }) }
      : undefined;

    if (type === "arrow" || type === "line") {
      const isAttached = type === "arrow" && shape.from && shape.to;
      if (!shape.points && !isAttached) {
        throw new ShapeError(
          type === "arrow"
            ? `${name} needs both "from" and "to", or "points".`
            : `${name} needs "points".`,
        );
      }
      if (type === "line" && (shape.from || shape.to || label)) {
        throw new ShapeError(
          `${name} can't have text or be attached to shapes. Use an arrow, with "endArrowhead": "none" if it shouldn't point.`,
        );
      }
      const points = shape.points ?? [
        [0, 0],
        [100, 0],
      ];
      const endArrowhead = getArrowhead(shape.endArrowhead);
      const startArrowhead = getArrowhead(shape.startArrowhead);
      return {
        ...base,
        type,
        ...toLinearGeometry(points),
        ...(startArrowhead !== undefined && { startArrowhead }),
        ...(endArrowhead !== undefined && { endArrowhead }),
        ...(label && { label }),
      } as ExcalidrawElementSkeleton;
    }

    const position = this.getPosition(shape, name);
    if (type === "text") {
      if (!text?.trim()) {
        throw new ShapeError(`${name} needs "text".`);
      }
      return {
        ...base,
        ...position,
        type,
        text,
        ...(fontSize && { fontSize }),
      } as ExcalidrawElementSkeleton;
    }
    return {
      ...base,
      ...position,
      type,
      ...(shape.width && { width: shape.width }),
      ...(shape.height && { height: shape.height }),
      // a color alone is meant to fill the shape
      ...(shape.backgroundColor && !shape.fillStyle && { fillStyle: "solid" }),
      ...(label && { label }),
    } as ExcalidrawElementSkeleton;
  }

  update(update: ShapeUpdate) {
    const element = this.findUnlocked(update.id);
    this.scene.mutateElement(element, {
      ...getStyle(update),
      // an icon keeps its own colors, and only its name takes this one
      ...(isIconElement(element) && { strokeColor: element.strokeColor }),
    });
    const label = this.getLabel(element);
    if (label && update.strokeColor) {
      this.scene.mutateElement(label, { strokeColor: update.strokeColor });
    }
    if (label && update.opacity !== undefined) {
      this.scene.mutateElement(label, { opacity: update.opacity });
    }

    if (isLinearElement(element)) {
      this.updateLinear(element, update);
    } else {
      this.updateGeometry(element, update);
    }
    if (update.text !== undefined || update.fontSize !== undefined) {
      this.updateText(element, update);
    }
    if (isBindableElement(element)) {
      updateBoundElements(element, this.scene);
    }
  }

  private updateLinear(
    element: NonDeleted<ExcalidrawLinearElement>,
    update: ShapeUpdate,
  ) {
    const { from, to, points } = update;
    for (const key of ["x", "y", "width", "height"] as const) {
      if (update[key] !== undefined) {
        throw new ShapeError(
          `"${element.id}" is ${
            isArrowElement(element) ? "an arrow" : "a line"
          }: change its "points" instead of "${key}".`,
        );
      }
    }
    const startArrowhead = getArrowhead(update.startArrowhead);
    const endArrowhead = getArrowhead(update.endArrowhead);
    this.scene.mutateElement(element, {
      ...(startArrowhead !== undefined && { startArrowhead }),
      ...(endArrowhead !== undefined && { endArrowhead }),
    });
    if (!isArrowElement(element)) {
      if (from || to) {
        throw new ShapeError(
          `"${element.id}" is a line, so it can't be attached.`,
        );
      }
      if (points) {
        this.setLinearPoints(element, points);
      }
      return;
    }
    if (from === undefined && to === undefined && !points) {
      return;
    }
    if (isElbowArrow(element)) {
      throw new ShapeError(
        `"${element.id}" is an elbow arrow, which can only be rerouted in the editor. Remove it and add a new arrow instead.`,
      );
    }
    this.connect(
      element as Arrow,
      { start: from, end: to },
      points ?? getScenePoints(element),
    );
  }

  private updateGeometry(
    element: NonDeletedExcalidrawElement,
    update: ShapeUpdate,
  ) {
    if (update.from !== undefined || update.to !== undefined || update.points) {
      throw new ShapeError(
        `"${element.id}" is a ${element.type}, so it can't have "from", "to" or "points".`,
      );
    }
    let { width, height } = update;
    if (isIconElement(element) && (width || height)) {
      // given one side, the other follows
      const scale = width
        ? width / element.width
        : (height ?? element.height) / element.height;
      width ??= element.width * scale;
      height ??= element.height * scale;
    }
    const dx = (update.x ?? element.x) - element.x;
    const dy = (update.y ?? element.y) - element.y;
    if (width !== undefined || height !== undefined) {
      if (element.type === "freedraw" || (isTextElement(element) && height)) {
        throw new ShapeError(
          `"${element.id}" is a ${element.type}, so it can't be given that size.`,
        );
      }
      this.scene.mutateElement(element, {
        ...(width !== undefined && { width }),
        ...(height !== undefined && { height }),
        ...(height !== undefined &&
          isStickyNoteElement(element) && { baseHeight: height }),
        ...(isTextElement(element) && { autoResize: false }),
      });
      if (isTextElement(element)) {
        redrawTextBoundingBox(element, null, this.scene);
      }
      this.placeIconLabel(element);
    }
    if (dx || dy) {
      this.move(element, dx, dy);
    }
    this.redrawLabel(element);
  }

  private placeIconLabel(element: NonDeletedExcalidrawElement) {
    const label = isIconElement(element) && this.getLabel(element);
    if (label) {
      this.scene.mutateElement(label, getLabelPosition(element, label));
    }
  }

  private move(element: NonDeletedExcalidrawElement, dx: number, dy: number) {
    const moved = isFrameLikeElement(element)
      ? [
          element,
          ...this.getElements().filter(({ frameId }) => frameId === element.id),
        ]
      : [element, this.getLabel(element)];
    for (const each of moved) {
      if (each) {
        this.scene.mutateElement(each, { x: each.x + dx, y: each.y + dy });
      }
    }
    for (const each of moved) {
      if (each && each !== element && isBindableElement(each)) {
        updateBoundElements(each, this.scene);
      }
    }
  }

  private updateText(
    element: NonDeletedExcalidrawElement,
    { text, fontSize }: ShapeUpdate,
  ) {
    if (isFrameLikeElement(element)) {
      this.scene.mutateElement(element, { name: text?.trim() || null });
      return;
    }
    const changes = {
      ...(text !== undefined && { text, originalText: text }),
      ...(fontSize !== undefined && { fontSize }),
    };
    if (isTextElement(element)) {
      if (text !== undefined && !text.trim()) {
        throw new ShapeError(
          `The text of "${element.id}" can't be empty. Remove the shape instead.`,
        );
      }
      this.scene.mutateElement(element, changes);
      redrawTextBoundingBox(element, null, this.scene);
      return;
    }
    if (isIconElement(element)) {
      this.updateIconText(element, { text, fontSize });
      return;
    }
    const label = getBoundTextElement(element, this.map);
    if (label && text !== undefined && !text.trim()) {
      this.delete([label]);
      return;
    }
    if (label) {
      this.scene.mutateElement(label, {
        ...changes,
        // what a sticky note's label shrinks from to fit
        ...(fontSize !== undefined &&
          isStickyNoteElement(element) && { baseFontSize: fontSize }),
      });
      this.redrawLabel(element);
      return;
    }
    if (!text?.trim()) {
      return;
    }
    if (!isTextBindableContainer(element)) {
      throw new ShapeError(
        `"${element.id}" is a ${element.type}, so it can't have text.`,
      );
    }
    const newLabel = newTextElement({
      x: element.x,
      y: element.y,
      text,
      fontSize,
      textAlign: "center",
      verticalAlign: "middle",
      containerId: element.id,
      strokeColor: element.strokeColor,
      opacity: element.opacity,
      groupIds: element.groupIds,
      frameId: element.frameId,
      labelPosition: isArrowElement(element) ? 0.5 : null,
    });
    this.scene.mutateElement(element, {
      boundElements: [
        ...(element.boundElements ?? []),
        { type: "text", id: newLabel.id },
      ],
    });
    this.insertAfter(element, newLabel);
    this.redrawLabel(this.find(element.id));
  }

  private insertAfter(
    element: ExcalidrawElement,
    added: NonDeletedExcalidrawElement,
  ) {
    this.replace(
      this.scene
        .getElementsIncludingDeleted()
        .flatMap((each) => (each.id === element.id ? [each, added] : [each])),
    );
  }

  private updateIconText(
    element: NonDeleted<ExcalidrawImageElement>,
    { text, fontSize }: Pick<ShapeUpdate, "text" | "fontSize">,
  ) {
    const label = this.getLabel(element);
    if (text !== undefined && !text.trim()) {
      if (label) {
        this.delete([label]);
      }
      return;
    }
    if (label) {
      const size = fontSize ?? label.fontSize;
      const wrapped = wrapLabel(text ?? toOneLine(label.originalText), {
        width: element.width,
        fontSize: size,
      });
      this.scene.mutateElement(label, {
        text: wrapped,
        originalText: wrapped,
        fontSize: size,
      });
      redrawTextBoundingBox(label, null, this.scene);
      this.placeIconLabel(element);
    } else if (text) {
      // of its own, as the group it's in can have more in it
      this.scene.mutateElement(element, {
        groupIds: [randomId(), ...element.groupIds],
      });
      this.insertAfter(
        element,
        newIconLabel(element, text, { fontSize, opacity: element.opacity }),
      );
    }
  }

  remove(shapeIds: readonly string[]) {
    this.delete(
      shapeIds.flatMap((shapeId) => {
        const element = this.findUnlocked(shapeId);
        const label = this.getLabel(element);
        return label ? [element, label] : [element];
      }),
    );
  }

  private delete(elements: readonly ExcalidrawElement[]) {
    const deleted = new Set(elements.map((element) => element.id));
    const kept = this.getElements().filter(
      (element) => !deleted.has(element.id),
    );
    fixBindingsAfterDeletion(this.getElements(), elements);
    for (const element of kept) {
      if (element.frameId && deleted.has(element.frameId)) {
        this.scene.mutateElement(element, { frameId: null });
      }
    }
    this.replace(kept);
  }
}

export const createElements = (
  shapes: readonly NewShape[],
  images?: IconImages,
) => editElements([], { add: shapes }, images);

/**
 * Applies an app's changes to a copy of the elements: all of them, or none if
 * it throws.
 */
export const editElements = (
  elements: readonly ExcalidrawElement[],
  changes: {
    add?: readonly NewShape[];
    update?: readonly ShapeUpdate[];
    remove?: readonly string[];
  },
  images: IconImages = new Map(),
) => {
  const editor = new Editor(structuredClone(elements), images);
  editor.remove([...new Set(changes.remove ?? [])]);
  // before the updates, which can attach arrows to new shapes
  const addedIds = editor.add(changes.add ?? []);
  changes.update?.forEach((update) => editor.update(update));
  return { elements: editor.getElements(), addedIds };
};

const DEFAULT_STYLE = {
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  strokeStyle: "solid",
  opacity: 100,
} as const;

/** The elements as apps get them: positions, texts and what's attached. */
export const describeElements = (elements: readonly ExcalidrawElement[]) => {
  const map = new Map(
    getNonDeletedElements(elements).map((element) => [element.id, element]),
  );
  const iconLabels = getIconLabels(map.values());
  const iconLabelIds = new Set([...iconLabels.values()].map(({ id }) => id));
  return [...map.values()].flatMap((element) => {
    // labels are given with their shape
    if (
      isTextElement(element) &&
      (iconLabelIds.has(element.id) || getContainerElement(element, map as any))
    ) {
      return [];
    }
    const isIcon = isIconElement(element);
    const label = isTextElement(element)
      ? element
      : iconLabels.get(element.id) ?? getBoundTextElement(element, map as any);
    const text = isFrameLikeElement(element)
      ? element.name
      : isIcon && label
      ? toOneLine(label.originalText)
      : label?.originalText;
    const defaultFontSize = isIcon ? LABEL_FONT_SIZE : DEFAULT_FONT_SIZE;
    const linear = isLinearElement(element) ? element : null;
    return [
      {
        id: element.id,
        type: isIcon ? "icon" : element.type,
        ...(isIcon && { icon: element.customData?.icon }),
        x: Math.round(element.x),
        y: Math.round(element.y),
        width: Math.round(element.width),
        height: Math.round(element.height),
        ...(text && { text }),
        ...(label &&
          label.fontSize !== defaultFontSize && { fontSize: label.fontSize }),
        ...(linear?.startBinding && { from: linear.startBinding.elementId }),
        ...(linear?.endBinding && { to: linear.endBinding.elementId }),
        ...(linear && {
          points: getScenePoints(linear).map((point) => point.map(Math.round)),
        }),
        ...(element.frameId && { insideFrame: element.frameId }),
        ...(element.angle && {
          rotation: Math.round((element.angle * 180) / Math.PI),
        }),
        ...(element.locked && { locked: true }),
        ...Object.fromEntries(
          Object.entries(DEFAULT_STYLE).flatMap(([key, value]) => {
            const actual = (
              key === "strokeColor" && isIcon ? label : element
            )?.[key as keyof typeof DEFAULT_STYLE];
            return actual === value || actual === undefined
              ? []
              : [[key, actual]];
          }),
        ),
      },
    ];
  });
};
