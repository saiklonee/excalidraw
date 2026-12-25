import { exportScene } from "@excalidraw/excalidraw";
import { getElementsOverlappingFrame } from "@excalidraw/element";

import { arrayToMap, THEME } from "@excalidraw/common";

import type {
  NonDeletedExcalidrawElement,
  Theme,
} from "@excalidraw/element/types";
import type { BinaryFiles } from "@excalidraw/excalidraw/types";

import type { Slide } from "./slides";

export type SlideScene = {
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  viewBackgroundColor: string;
};

/** Only what's inside the frame. The longer side is `size` pixels. */
export const renderSlide = (
  slide: Slide,
  { elements, files, viewBackgroundColor }: SlideScene,
  size: number,
  theme: Theme = THEME.LIGHT,
): Promise<HTMLCanvasElement> =>
  exportScene({
    type: "canvas",
    data: { elements, files, appState: { viewBackgroundColor } },
    config: {
      exportingFrame: slide,
      padding: 0,
      maxWidthOrHeight: size,
      theme,
    },
  });

/** Differs if the slide looks different. */
export const getSlideSignature = (
  slide: Slide,
  { elements, files, viewBackgroundColor }: SlideScene,
) =>
  [
    viewBackgroundColor,
    ...getElementsOverlappingFrame(elements, slide, arrayToMap(elements)).map(
      (element) =>
        `${element.id}:${element.versionNonce}${
          // it's drawn once its data is there
          "fileId" in element && element.fileId && files[element.fileId]
            ? "+"
            : ""
        }`,
    ),
  ].join();
