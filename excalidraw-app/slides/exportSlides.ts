/** Makes a PDF or PowerPoint file, with a picture of each slide. */
import {
  getElementsOverlappingFrame,
  isImageElement,
} from "@excalidraw/element";

import { arrayToMap } from "@excalidraw/common";

import { renderSlide } from "./renderSlide";
import { getSlideTitle } from "./slides";

import type { SlideScene } from "./renderSlide";
import type { Slide } from "./slides";

/** sharp on a large screen, and when printed */
const PICTURE_SIZE = 2560;
const JPEG_QUALITY = 0.92;
/** in points, for the longer side: PowerPoint's own width */
const PAGE_SIZE = 960;
/** in inches */
const PRESENTATION_WIDTH = 13.333;
/** what PowerPoint opens */
const MAX_PRESENTATION_HEIGHT = 56;

export type SlidesFormat = "pdf" | "pptx";

type Picture = { dataURL: string; isPhoto: boolean };

const getPicture = async (
  slide: Slide,
  scene: SlideScene,
): Promise<Picture> => {
  const canvas = await renderSlide(slide, scene, PICTURE_SIZE);
  // photos would be huge as PNG, while lines wouldn't be sharp as JPEG
  const isPhoto = getElementsOverlappingFrame(
    scene.elements,
    slide,
    arrayToMap(scene.elements),
  ).some(
    (element) =>
      isImageElement(element) &&
      element.fileId &&
      scene.files[element.fileId]?.mimeType === "image/jpeg",
  );
  return {
    dataURL: isPhoto
      ? canvas.toDataURL("image/jpeg", JPEG_QUALITY)
      : canvas.toDataURL("image/png"),
    isPhoto,
  };
};

/** Where a slide goes on a page of other proportions. */
export const fitInPage = (
  { width, height }: { width: number; height: number },
  page: { width: number; height: number },
) => {
  const scale = Math.min(page.width / width, page.height / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (page.width - w) / 2, y: (page.height - h) / 2, w, h };
};

const toPDF = async (
  slides: readonly Slide[],
  name: string,
  getNextPicture: (slide: Slide, index: number) => Promise<Picture>,
) => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(name);
  for (const [index, slide] of slides.entries()) {
    const { dataURL, isPhoto } = await getNextPicture(slide, index);
    const image = isPhoto
      ? await pdf.embedJpg(dataURL)
      : await pdf.embedPng(dataURL);
    const scale = PAGE_SIZE / Math.max(slide.width, slide.height);
    const width = slide.width * scale;
    const height = slide.height * scale;
    pdf.addPage([width, height]).drawImage(image, { width, height });
  }
  return new Blob([(await pdf.save()) as Uint8Array<ArrayBuffer>], {
    type: "application/pdf",
  });
};

const toPresentation = async (
  slides: readonly Slide[],
  name: string,
  viewBackgroundColor: string,
  getNextPicture: (slide: Slide, index: number) => Promise<Picture>,
) => {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const presentation = new PptxGenJS();
  const page = {
    width: PRESENTATION_WIDTH,
    height: Math.min(
      (PRESENTATION_WIDTH * slides[0].height) / slides[0].width,
      MAX_PRESENTATION_HEIGHT,
    ),
  };
  presentation.defineLayout({ name: "DRAWING", ...page });
  presentation.layout = "DRAWING";
  presentation.title = name;
  const color = /^#[\da-f]{6}$/i.test(viewBackgroundColor)
    ? viewBackgroundColor.slice(1)
    : "FFFFFF";
  for (const [index, slide] of slides.entries()) {
    const { dataURL } = await getNextPicture(slide, index);
    const added = presentation.addSlide();
    added.background = { color };
    added.addImage({
      data: dataURL,
      altText: getSlideTitle(slide, index),
      ...fitInPage(slide, page),
    });
  }
  return (await presentation.write({ outputType: "blob" })) as Blob;
};

export const createSlidesFile = (
  format: SlidesFormat,
  slides: readonly Slide[],
  scene: SlideScene,
  name: string,
  onProgress?: (done: number) => void,
): Promise<Blob> => {
  const getNextPicture = (slide: Slide, index: number) => {
    onProgress?.(index);
    return getPicture(slide, scene);
  };
  return format === "pdf"
    ? toPDF(slides, name, getNextPicture)
    : toPresentation(slides, name, scene.viewBackgroundColor, getNextPicture);
};

export const downloadFile = (blob: Blob, fileName: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.replace(/[\\/:*?"<>|]/g, "-");
  link.click();
  // some browsers start on it only later
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
