import {
  CaptureUpdateAction,
  Region,
  Sidebar,
  useEditorInterface,
} from "@excalidraw/excalidraw/index";
import { actionWrapSelectionInFrame } from "@excalidraw/excalidraw/actions/actionFrame";
import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { useExcalidrawActionManager } from "@excalidraw/excalidraw/components/App.context";
import {
  chevronDownIcon,
  presentationIcon,
} from "@excalidraw/excalidraw/components/icons";
import {
  isFrameLikeElement,
  newElementWith,
  newFrameElement,
  syncInvalidIndices,
} from "@excalidraw/element";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";

import { viewportCoordsToSceneCoords } from "@excalidraw/common";

import type { Theme } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { getSlideSignature, renderSlide } from "./renderSlide";
import {
  getNewOrder,
  getNewSlideBox,
  getSlides,
  getSlideTitle,
} from "./slides";

import "./slides.scss";

import type { SlidesFormat } from "./exportSlides";
import type { SlideScene } from "./renderSlide";
import type { Slide } from "./slides";

export const SLIDES_SIDEBAR = "slides";

export const slidesIcon = presentationIcon;

const DRAG_TYPE = "application/x-slide";
/** how long after a change the pictures follow */
const UPDATE_DELAY = 400;
const PICTURE_SIZE = 480;

const getScene = (excalidrawAPI: ExcalidrawImperativeAPI): SlideScene => ({
  elements: excalidrawAPI.getSceneElements(),
  files: excalidrawAPI.getFiles(),
  viewBackgroundColor: excalidrawAPI.getAppState().viewBackgroundColor,
});

/** Re-renders a moment after the drawing or the selection changed. */
const useChanges = (excalidrawAPI: ExcalidrawImperativeAPI) => {
  const [, setCount] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = excalidrawAPI.onChange(() => {
      timer ??= setTimeout(() => {
        timer = undefined;
        setCount((count) => count + 1);
      }, UPDATE_DELAY);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [excalidrawAPI]);
};

const SlidePicture = ({
  slide,
  scene,
  theme,
}: {
  slide: Slide;
  scene: SlideScene;
  theme: Theme;
}) => {
  const [url, setURL] = useState<string | null>(null);
  const signature = getSlideSignature(slide, scene);
  const latestRef = useRef({ slide, scene });
  latestRef.current = { slide, scene };

  useEffect(() => {
    let isCurrent = true;
    const { slide, scene } = latestRef.current;
    renderSlide(slide, scene, PICTURE_SIZE, theme).then(
      (canvas) => isCurrent && setURL(canvas.toDataURL()),
      (error) => console.error(error),
    );
    return () => {
      isCurrent = false;
    };
  }, [signature, theme]);

  return (
    <span
      className="slides-panel__picture"
      style={{ aspectRatio: `${slide.width} / ${slide.height}` }}
    >
      {url && <img src={url} alt="" draggable={false} />}
    </span>
  );
};

type SlidesProps = {
  excalidrawAPI: ExcalidrawImperativeAPI;
  canEdit: boolean;
  /** of the drawing, for the files */
  getName: () => string;
  onPresent: (slideId: string | null) => void;
  /** Not given on the whiteboard, which has no link. */
  link?: {
    /** `null` if the drawing isn't shared */
    url: string | null;
    onShare?: () => void;
  };
};

const SlidesPanel = ({
  excalidrawAPI,
  canEdit,
  getName,
  onPresent,
  link,
}: SlidesProps) => {
  useChanges(excalidrawAPI);
  const actionManager = useExcalidrawActionManager();
  const isPhone = useEditorInterface().formFactor === "phone";
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCopied, setIsCopied] = useState(false);

  const scene = getScene(excalidrawAPI);
  const { theme, selectedElementIds } = excalidrawAPI.getAppState();
  const slides = getSlides(scene.elements);
  const selected = scene.elements.filter(({ id }) => selectedElementIds[id]);
  const canWrapSelection =
    selected.length > 0 &&
    selected.every(
      (element) => !isFrameLikeElement(element) && !element.frameId,
    );

  const goTo = (slide: Slide) => {
    if (isPhone) {
      // it covers the drawing there
      excalidrawAPI.toggleSidebar({ name: SLIDES_SIDEBAR, force: false });
    }
    excalidrawAPI.setViewport({
      target: slide,
      fit: "scale-down",
      animation: true,
      offsets: { ui: true, top: 24, bottom: 24, left: 24, right: 24 },
    });
  };

  const moveTo = (id: string, index: number) => {
    const order = getNewOrder(
      getSlides(getScene(excalidrawAPI).elements),
      id,
      index,
    );
    if (order.size) {
      excalidrawAPI.updateScene({
        elements: excalidrawAPI
          .getSceneElementsIncludingDeleted()
          .map((element) =>
            order.has(element.id)
              ? newElementWith(element, {
                  customData: {
                    ...element.customData,
                    slideOrder: order.get(element.id),
                  },
                })
              : element,
          ),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    }
  };

  const addSlide = () => {
    const appState = excalidrawAPI.getAppState();
    const slide = newFrameElement(
      getNewSlideBox(
        slides,
        scene.elements,
        viewportCoordsToSceneCoords(
          {
            clientX: appState.offsetLeft + appState.width / 2,
            clientY: appState.offsetTop + appState.height / 2,
          },
          appState,
        ),
      ),
    );
    excalidrawAPI.updateScene({
      elements: syncInvalidIndices([
        ...excalidrawAPI.getSceneElementsIncludingDeleted(),
        slide,
      ]),
      appState: {
        selectedElementIds: { [slide.id]: true },
        selectedGroupIds: {},
        editingGroupId: null,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    goTo(slide);
  };

  const download = async (format: SlidesFormat) => {
    setError(null);
    setExporting("Getting ready…");
    try {
      const { createSlidesFile, downloadFile } = await import("./exportSlides");
      const file = await createSlidesFile(
        format,
        slides,
        scene,
        getName(),
        (done) => setExporting(`Slide ${done + 1} of ${slides.length}…`),
      );
      downloadFile(file, `${getName()}.${format}`);
    } catch (error) {
      console.error(error);
      setError(
        "The file couldn't be made. Check your connection and try again.",
      );
    } finally {
      setExporting(null);
    }
  };

  const copyLink = async (url: string) => {
    setError(null);
    try {
      await copyTextToSystemClipboard(url);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    } catch (error) {
      console.error(error);
      setError("The link couldn't be copied.");
    }
  };

  const addButtons = canEdit && (
    <div className="slides-panel__add">
      <button type="button" onClick={addSlide}>
        Add a slide
      </button>
      {canWrapSelection && (
        <button
          type="button"
          onClick={() =>
            actionManager.executeAction(actionWrapSelectionInFrame)
          }
        >
          Slide from selection
        </button>
      )}
    </div>
  );

  if (!slides.length) {
    return (
      <div className="slides-panel slides-panel--empty">
        <p>
          {canEdit
            ? "Each frame in your drawing is a slide. Add one and draw in it, or select what you've drawn and make a slide from it."
            : "This drawing has no slides."}
        </p>
        {addButtons}
      </div>
    );
  }

  return (
    <div className="slides-panel">
      <button
        type="button"
        className="slides-panel__present"
        onClick={() => onPresent(null)}
      >
        {presentationIcon}
        Present
      </button>
      <ol
        className="slides-panel__list"
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
            setDropIndex(null);
          }
        }}
      >
        {slides.map((slide, index) => {
          const title = getSlideTitle(slide, index);
          return (
            <li
              key={slide.id}
              className={clsx({
                "slides-panel__drop-before": dropIndex === index,
                "slides-panel__drop-after":
                  dropIndex === slides.length && index === slides.length - 1,
              })}
              draggable={canEdit}
              onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, slide.id);
                event.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDropIndex(null)}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes(DRAG_TYPE)) {
                  event.preventDefault();
                  const { top, height } =
                    event.currentTarget.getBoundingClientRect();
                  setDropIndex(
                    event.clientY < top + height / 2 ? index : index + 1,
                  );
                }
              }}
              onDrop={(event) => {
                const id = event.dataTransfer.getData(DRAG_TYPE);
                setDropIndex(null);
                if (id && dropIndex !== null) {
                  event.preventDefault();
                  event.stopPropagation();
                  const from = slides.findIndex((slide) => slide.id === id);
                  // it leaves its own place
                  moveTo(id, from < dropIndex ? dropIndex - 1 : dropIndex);
                }
              }}
            >
              <button
                type="button"
                className="slides-panel__slide"
                onClick={() => goTo(slide)}
              >
                <SlidePicture slide={slide} scene={scene} theme={theme} />
                <span className="slides-panel__title">
                  {index + 1}. {title}
                </span>
              </button>
              {canEdit && slides.length > 1 && (
                <span className="slides-panel__move">
                  <button
                    type="button"
                    className="slides-panel__up"
                    aria-label={`Move ${title} up`}
                    title="Move up"
                    disabled={index === 0}
                    onClick={() => moveTo(slide.id, index - 1)}
                  >
                    {chevronDownIcon}
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${title} down`}
                    title="Move down"
                    disabled={index === slides.length - 1}
                    onClick={() => moveTo(slide.id, index + 1)}
                  >
                    {chevronDownIcon}
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {addButtons}
      <div className="slides-panel__export">
        <button
          type="button"
          disabled={exporting !== null}
          onClick={() => download("pdf")}
        >
          PDF
        </button>
        <button
          type="button"
          disabled={exporting !== null}
          onClick={() => download("pptx")}
        >
          PowerPoint
        </button>
        {link?.url && (
          <button type="button" onClick={() => copyLink(link.url!)}>
            {isCopied ? "Copied" : "Copy presentation link"}
          </button>
        )}
        {link && !link.url && link.onShare && (
          <button type="button" onClick={link.onShare}>
            Share to get a link
          </button>
        )}
        <p role="status">{exporting}</p>
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
};

/** The panel, and the button that opens it. */
export const Slides = (props: SlidesProps) => {
  const [docked, setDocked] = useState(true);
  return (
    <>
      <Region area="top-right">
        <Region.Item priority={4} mobile="hide">
          <Sidebar.Trigger
            name={SLIDES_SIDEBAR}
            title="Slides"
            icon={slidesIcon}
            className="slides-panel__trigger"
          >
            Slides
          </Sidebar.Trigger>
        </Region.Item>
      </Region>
      <Sidebar name={SLIDES_SIDEBAR} docked={docked} onDock={setDocked}>
        <Sidebar.Header>
          <h2 className="slides-panel__heading">Slides</h2>
        </Sidebar.Header>
        <SlidesPanel {...props} />
      </Sidebar>
    </>
  );
};
