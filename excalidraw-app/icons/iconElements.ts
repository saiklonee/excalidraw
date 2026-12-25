/**
 * An icon in a drawing: an image, with its name as a text below, in a group.
 * Used in the browser and on the server.
 */
import {
  DEFAULT_FONT_FAMILY,
  getFontString,
  MIME_TYPES,
  randomId,
} from "@excalidraw/common";
import {
  isImageElement,
  isTextElement,
  newImageElement,
  newTextElement,
  wrapText,
} from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  ExcalidrawTextElement,
  FileId,
  NonDeleted,
} from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import type { Icon } from "./catalog";

export const ICON_SIZE = 80;
/** For logos that are wide. */
const MAX_WIDTH = 140;
const LABEL_WIDTH = 150;
export const LABEL_FONT_SIZE = 16;
const LABEL_GAP = 8;

export type IconImage = {
  icon: Pick<Icon, "id" | "name" | "invert">;
  file: BinaryFileData & { id: FileId };
  /** its own, before it's scaled */
  width: number;
  height: number;
};

/** The same icon always gets the same id, so it's stored once. */
const getFileId = async (bytes: Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("") as FileId;

export const toIconImage = async (
  icon: IconImage["icon"],
  svg: string,
): Promise<IconImage> => {
  const [, width, height] =
    svg.match(/^<svg [^>]*?width="([\d.]+)" height="([\d.]+)"/) ?? [];
  if (!width || !height) {
    throw new Error(`The icon ${icon.id} isn't what was expected`);
  }
  const bytes = new TextEncoder().encode(svg);
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return {
    icon,
    file: {
      id: await getFileId(bytes),
      dataURL: `data:${MIME_TYPES.svg};base64,${btoa(binary)}` as DataURL,
      mimeType: MIME_TYPES.svg,
      created: Date.now(),
    },
    width: Number(width),
    height: Number(height),
  };
};

/** How large an icon is unless a size is asked for. */
export const getIconSize = ({ width, height }: IconImage) => {
  const scale = Math.min(ICON_SIZE / height, MAX_WIDTH / width);
  return { width: width * scale, height: height * scale };
};

export const wrapLabel = (
  text: string,
  { width, fontSize }: { width: number; fontSize: number },
) =>
  wrapText(
    text,
    getFontString({ fontFamily: DEFAULT_FONT_FAMILY, fontSize }),
    Math.max(LABEL_WIDTH, width),
  );

/** Where a label goes: centered below its icon. */
export const getLabelPosition = (
  image: Pick<ExcalidrawElement, "x" | "y" | "width" | "height">,
  label: Pick<ExcalidrawElement, "width">,
) => ({
  x: image.x + (image.width - label.width) / 2,
  y: image.y + image.height + LABEL_GAP,
});

export const newIconLabel = (
  image: ExcalidrawImageElement,
  text: string,
  {
    fontSize = LABEL_FONT_SIZE,
    strokeColor,
    opacity,
  }: { fontSize?: number; strokeColor?: string; opacity?: number } = {},
) => {
  const label = newTextElement({
    strokeColor,
    opacity,
    x: 0,
    y: 0,
    text: wrapLabel(text, { width: image.width, fontSize }),
    fontSize,
    textAlign: "center",
    groupIds: image.groupIds,
    frameId: image.frameId,
    customData: { iconLabel: true },
  });
  return { ...label, ...getLabelPosition(image, label) };
};

/** The image of an icon, with its top left corner at the position. */
export const newIconImage = (
  image: IconImage,
  options: {
    id?: string;
    x: number;
    y: number;
    width?: number;
    height?: number;
    opacity?: number;
    status?: ExcalidrawImageElement["status"];
  },
): NonDeleted<ExcalidrawImageElement> => {
  const size = getIconSize(image);
  // given one side, the other follows
  const scale = options.width
    ? options.width / size.width
    : options.height
    ? options.height / size.height
    : 1;
  return newImageElement({
    ...options,
    type: "image",
    width: options.width ?? size.width * scale,
    height: options.height ?? size.height * scale,
    fileId: image.file.id,
    groupIds: [randomId()],
    customData: {
      icon: image.icon.id,
      ...(!image.icon.invert && { keepColors: true }),
    },
  });
};

export const isIconElement = (
  element: ExcalidrawElement,
): element is ExcalidrawImageElement =>
  isImageElement(element) && typeof element.customData?.icon === "string";

export const isIconLabel = (
  element: ExcalidrawElement,
): element is ExcalidrawTextElement =>
  isTextElement(element) && element.customData?.iconLabel === true;

/**
 * The names below icons, by the ids of the icons. An icon has none if it was
 * removed or taken out of the group, or if several icons were put in the same
 * group, as it isn't known whose is whose then.
 */
export const getIconLabels = (elements: Iterable<ExcalidrawElement>) => {
  const groups = new Map<
    string,
    { icons: ExcalidrawImageElement[]; label?: ExcalidrawTextElement }
  >();
  for (const element of elements) {
    const [groupId] = element.groupIds;
    const isIcon = isIconElement(element);
    if (groupId && (isIcon || isIconLabel(element))) {
      const group = groups.get(groupId) ?? { icons: [] };
      groups.set(groupId, group);
      if (isIcon) {
        group.icons.push(element);
      } else if (isIconLabel(element)) {
        group.label ??= element;
      }
    }
  }
  return new Map(
    [...groups.values()].flatMap(({ icons, label }) =>
      icons.length === 1 && label ? [[icons[0].id, label] as const] : [],
    ),
  );
};
