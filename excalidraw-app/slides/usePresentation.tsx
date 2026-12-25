/** Shows the slides one by one, full screen. */
import {
  chevronRight,
  CloseIcon,
  fullscreenIcon,
  laserPointerToolIcon,
} from "@excalidraw/excalidraw/components/icons";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { getSlides } from "./slides";

import "./slides.scss";

import type { RefObject } from "react";
import type { Slide } from "./slides";

const GLIDE_DURATION = 500;
const MIN_SWIPE = 40;
/** how long the controls stay after the pointer rests */
const CONTROLS_DELAY = 2500;

const NEXT_KEYS = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"];
const PREVIOUS_KEYS = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"];

/** Copies, as the editor changes its elements in place. */
const copySlides = (excalidrawAPI: ExcalidrawImperativeAPI) =>
  getSlides(excalidrawAPI.getSceneElements()).map((slide) => ({ ...slide }));

const Presentation = ({
  excalidrawAPI,
  containerRef,
  initialSlideId,
  onEnd,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  containerRef: RefObject<HTMLElement | null>;
  initialSlideId: string | null;
  onEnd: () => void;
}) => {
  const [slides, setSlides] = useState(() => copySlides(excalidrawAPI));
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      slides.findIndex(({ id }) => id === initialSlideId),
    ),
  );
  const [isLaserOn, setIsLaserOn] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => document.fullscreenElement !== null,
  );
  const [areControlsShown, setAreControlsShown] = useState(true);
  const shownRef = useRef<Slide | null>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  const slide: Slide | undefined = slides[Math.min(index, slides.length - 1)];
  const currentRef = useRef({ slides, slide });
  currentRef.current = { slides, slide };

  const show = useCallback(
    (slide: Slide, animation: boolean) =>
      excalidrawAPI.setViewport({
        target: {
          x: slide.x,
          y: slide.y,
          width: slide.width,
          height: slide.height,
        },
        fit: "contain",
        lock: { scroll: true, zoom: true, overscroll: false },
        animation:
          animation &&
          !window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? { duration: GLIDE_DURATION }
            : false,
      }),
    [excalidrawAPI],
  );

  // others may change the slides meanwhile
  useEffect(
    () =>
      excalidrawAPI.onChange(() => {
        const { slides, slide } = currentRef.current;
        const newSlides = copySlides(excalidrawAPI);
        const isSame =
          newSlides.length === slides.length &&
          newSlides.every(
            ({ id, x, y, width, height }, index) =>
              id === slides[index].id &&
              x === slides[index].x &&
              y === slides[index].y &&
              width === slides[index].width &&
              height === slides[index].height,
          );
        if (isSame) {
          return;
        }
        if (!newSlides.length) {
          onEndRef.current();
          return;
        }
        const newIndex = newSlides.findIndex(({ id }) => id === slide?.id);
        setSlides(newSlides);
        setIndex((index) =>
          newIndex === -1 ? Math.min(index, newSlides.length - 1) : newIndex,
        );
      }),
    [excalidrawAPI],
  );

  useEffect(() => {
    if (slide) {
      show(slide, shownRef.current !== null);
      shownRef.current = slide;
    }
  }, [slide, show]);

  // full screen, or a phone that's turned
  useEffect(
    () =>
      excalidrawAPI.onStateChange(["width", "height"], () => {
        if (shownRef.current) {
          show(shownRef.current, false);
        }
      }),
    [excalidrawAPI, show],
  );

  useEffect(() => {
    excalidrawAPI.updateScene({
      appState: { selectedElementIds: {}, selectedGroupIds: {} },
    });
    excalidrawAPI.updateFrameRendering({ name: false, outline: false });
    return () => {
      if (excalidrawAPI.isDestroyed) {
        return;
      }
      excalidrawAPI.setActiveTool({ type: "selection" });
      excalidrawAPI.updateFrameRendering({ name: true, outline: true });
      excalidrawAPI.setViewport(null);
      if (shownRef.current) {
        excalidrawAPI.setViewport({
          target: shownRef.current,
          fit: "scale-down",
          offsets: { top: 80, bottom: 80, left: 40, right: 40 },
        });
      }
    };
  }, [excalidrawAPI]);

  useEffect(() => {
    excalidrawAPI.setActiveTool({ type: isLaserOn ? "laser" : "hand" });
  }, [excalidrawAPI, isLaserOn]);

  const move = useCallback((by: number) => {
    const { slides } = currentRef.current;
    setIndex((index) => Math.max(0, Math.min(index + by, slides.length - 1)));
  }, []);

  useEffect(() => {
    // before the editor's own
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        // the browser's, but nothing that the editor does
        event.stopPropagation();
        return;
      }
      if (event.key === "Tab" || /^F\d+$/.test(event.key)) {
        return;
      }
      const isOnButton =
        event.target instanceof HTMLButtonElement &&
        (event.key === "Enter" || event.key === " ");
      event.stopPropagation();
      if (isOnButton) {
        return;
      }
      event.preventDefault();
      if (NEXT_KEYS.includes(event.key)) {
        move(1);
      } else if (PREVIOUS_KEYS.includes(event.key)) {
        move(-1);
      } else if (event.key === "Home") {
        move(-Infinity);
      } else if (event.key === "End") {
        move(Infinity);
      } else if (event.key.toLowerCase() === "l") {
        setIsLaserOn((isOn) => !isOn);
      } else if (event.key === "Escape") {
        onEndRef.current();
      }
    };
    let wasFullscreen = document.fullscreenElement !== null;
    const onFullscreenChange = () => {
      const isFullscreen = document.fullscreenElement !== null;
      setIsFullscreen(isFullscreen);
      // the browser keeps the Escape that did it for itself
      if (wasFullscreen && !isFullscreen) {
        onEndRef.current();
      }
      wasFullscreen = isFullscreen;
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [move]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const showControls = () => {
      setAreControlsShown(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAreControlsShown(false), CONTROLS_DELAY);
    };
    showControls();
    window.addEventListener("pointermove", showControls);
    window.addEventListener("pointerdown", showControls);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", showControls);
      window.removeEventListener("pointerdown", showControls);
    };
  }, []);

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  if (!slide) {
    return null;
  }
  const number = slides.indexOf(slide) + 1;
  return (
    <div
      className="presentation"
      role="region"
      aria-label="Presentation"
      // around the slide, whatever its proportions
      style={{ ["--slide-ratio" as any]: slide.width / slide.height }}
    >
      <div className="presentation__mask" />
      {!isLaserOn && (
        <div
          className={clsx("presentation__surface", {
            "presentation__surface--idle": !areControlsShown,
          })}
          onPointerDown={(event) => {
            swipeStartRef.current = event.isPrimary
              ? { x: event.clientX, y: event.clientY }
              : null;
          }}
          onPointerUp={(event) => {
            const start = swipeStartRef.current;
            swipeStartRef.current = null;
            if (!start || event.button !== 0) {
              return;
            }
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) >= MIN_SWIPE && Math.abs(dx) > Math.abs(dy)) {
              move(dx < 0 ? 1 : -1);
            } else if (Math.hypot(dx, dy) < MIN_SWIPE) {
              move(1);
            }
          }}
        />
      )}
      <div
        className={clsx("presentation__controls", {
          "presentation__controls--hidden": !areControlsShown,
        })}
      >
        <button
          type="button"
          className="presentation__previous"
          title="Previous slide (←)"
          aria-label="Previous slide"
          disabled={number === 1}
          onClick={() => move(-1)}
        >
          {chevronRight}
        </button>
        <span role="status">
          {number} / {slides.length}
        </span>
        <button
          type="button"
          title="Next slide (→)"
          aria-label="Next slide"
          disabled={number === slides.length}
          onClick={() => move(1)}
        >
          {chevronRight}
        </button>
        <button
          type="button"
          title="Laser pointer (L)"
          aria-label="Laser pointer"
          aria-pressed={isLaserOn}
          onClick={() => setIsLaserOn((isOn) => !isOn)}
        >
          {laserPointerToolIcon}
        </button>
        {!isFullscreen && document.fullscreenEnabled && (
          <button
            type="button"
            title="Full screen"
            aria-label="Full screen"
            onClick={() =>
              containerRef.current?.requestFullscreen().catch(console.error)
            }
          >
            {fullscreenIcon}
          </button>
        )}
        <button
          type="button"
          title="End presentation (Esc)"
          aria-label="End presentation"
          onClick={onEnd}
        >
          {CloseIcon}
        </button>
      </div>
    </div>
  );
};

/**
 * The editor has to be in view mode while `isPresenting`, and `presentation`
 * goes next to it, in the container.
 */
export const usePresentation = (
  excalidrawAPI: ExcalidrawImperativeAPI | null,
  containerRef: RefObject<HTMLElement | null>,
) => {
  const [initialSlideId, setInitialSlideId] = useState<string | null>(null);
  const [isPresenting, setIsPresenting] = useState(false);

  /** Returns `false` if there are no slides. */
  const present = useCallback(
    (slideId: string | null, { fullscreen = true } = {}): boolean => {
      if (
        !excalidrawAPI ||
        !getSlides(excalidrawAPI.getSceneElements()).length
      ) {
        return false;
      }
      setInitialSlideId(slideId);
      setIsPresenting(true);
      if (fullscreen && document.fullscreenEnabled) {
        // without it, it fills the window
        containerRef.current?.requestFullscreen().catch(console.error);
      }
      return true;
    },
    [excalidrawAPI, containerRef],
  );

  const end = useCallback(() => {
    setIsPresenting(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(console.error);
    }
    containerRef.current?.querySelector<HTMLElement>(".excalidraw")?.focus();
  }, [containerRef]);

  return {
    isPresenting,
    present,
    presentation: isPresenting && excalidrawAPI && (
      <Presentation
        excalidrawAPI={excalidrawAPI}
        containerRef={containerRef}
        initialSlideId={initialSlideId}
        onEnd={end}
      />
    ),
  };
};
