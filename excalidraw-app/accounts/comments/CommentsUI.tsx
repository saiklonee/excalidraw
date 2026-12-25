import { MainMenu, Region, Sidebar } from "@excalidraw/excalidraw/index";
import { messageCircleIcon } from "@excalidraw/excalidraw/components/icons";
import { arrayToMap } from "@excalidraw/common";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { formatTime, pluralize } from "../items";

import { createPin, getPinPosition } from "./pins";
import { ThreadPopover } from "./ThreadPopover";

import "./comments.scss";

import type { Pin } from "../types";
import type { Thread } from "./threads";
import type { Comments } from "./useComments";

export const COMMENTS_SIDEBAR = "comments";

/** half of the pin's size, and a bit */
const POPOVER_GAP = 22;
const POPOVER_WIDTH = 320;
const EDGE = 8;
/** how much of the canvas around a pin is shown when going there */
const PIN_SURROUNDINGS = 400;

/** Renders again as the drawing or the view changes, once a frame at most. */
const useCanvas = (excalidrawAPI: ExcalidrawImperativeAPI, isOn: boolean) => {
  const [, setCount] = useState(0);
  useEffect(() => {
    if (!isOn) {
      return;
    }
    let frame = 0;
    const update = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        setCount((count) => count + 1);
      });
    };
    const unsubscribes = [
      excalidrawAPI.onChange(update),
      excalidrawAPI.onScrollChange(update),
    ];
    update();
    return () => {
      cancelAnimationFrame(frame);
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  }, [excalidrawAPI, isOn]);
};

const getInitial = (name: string) =>
  [...name.trim()][0]?.toLocaleUpperCase() ?? "?";

/** A color for each author, the same for everyone. */
const getHue = (authorId: string) =>
  [...authorId].reduce(
    (hue, character) => (hue * 31 + character.codePointAt(0)!) % 360,
    0,
  );

const PinButton = ({
  thread,
  isOpen,
  onOpen,
  style,
}: {
  thread: Thread;
  isOpen: boolean;
  onOpen: () => void;
  style: React.CSSProperties;
}) => {
  const { root, replies } = thread;
  return (
    <button
      type="button"
      className={clsx("comment-pin", {
        "comment-pin--open": isOpen,
        "comment-pin--resolved": root.isResolved,
      })}
      style={
        {
          ...style,
          "--comment-hue": getHue(root.authorId),
        } as React.CSSProperties
      }
      aria-expanded={isOpen}
      aria-label={`${
        root.text
          ? `Comment by ${root.authorName}: ${root.text.slice(0, 80)}`
          : "Deleted comment"
      }${replies.length ? `, ${replies.length} replies` : ""}`}
      onClick={onOpen}
    >
      <span>{getInitial(root.authorName)}</span>
      {replies.length > 0 && (
        <span className="comment-pin__count">{replies.length + 1}</span>
      )}
    </button>
  );
};

type Open = { type: "thread"; id: string } | { type: "new"; pin: Pin };

const useOpenThread = (excalidrawAPI: ExcalidrawImperativeAPI) => {
  const [open, setOpen] = useState<Open | null>(null);
  /** What's typed, by thread. Kept until sent, also with the popover closed. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isPlacing, setIsPlacing] = useState(false);
  const draftKey = open?.type === "thread" ? open.id : "";
  const text = drafts[draftKey] ?? "";
  const setText = (text: string) =>
    setDrafts((drafts) => ({ ...drafts, [draftKey]: text }));

  const canCloseRef = useRef(true);
  canCloseRef.current = !text.trim();
  useEffect(
    () =>
      excalidrawAPI.onPointerDown(() => {
        // a click elsewhere, unless there's something typed
        if (canCloseRef.current) {
          setOpen(null);
        }
      }),
    [excalidrawAPI],
  );

  return { open, setOpen, text, setText, isPlacing, setIsPlacing };
};

const CommentsList = ({
  comments,
  onOpen,
  onAdd,
}: {
  comments: Comments;
  onOpen: (thread: Thread) => void;
  onAdd: () => void;
}) => {
  const [isResolvedShown, setIsResolvedShown] = useState(false);
  const { threads } = comments;
  const resolvedCount = threads.filter(({ root }) => root.isResolved).length;
  const shown = threads
    .filter(({ root }) => isResolvedShown || !root.isResolved)
    .reverse();
  return (
    <div className="comments-panel">
      <button type="button" className="comments-panel__add" onClick={onAdd}>
        Add a comment
      </button>
      {shown.length === 0 && (
        <p>
          {resolvedCount
            ? "All comments are resolved."
            : "No comments yet. Add one to a shape, or anywhere on the drawing."}
        </p>
      )}
      <ul>
        {shown.map((thread) => {
          const { root, replies } = thread;
          const last = replies[replies.length - 1] ?? root;
          return (
            <li key={root.id}>
              <button type="button" onClick={() => onOpen(thread)}>
                <span className="comments-panel__author">
                  <strong>{root.authorName}</strong>
                  <time dateTime={new Date(last.createdAt).toISOString()}>
                    {formatTime(last.createdAt)}
                  </time>
                </span>
                <span className="comments-panel__text">
                  {root.text || "Comment deleted"}
                </span>
                <span className="comments-panel__detail">
                  {[
                    root.isResolved && "Resolved",
                    replies.length === 1
                      ? "1 reply"
                      : replies.length > 1 && `${replies.length} replies`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {resolvedCount > 0 && (
        <label className="comments-panel__resolved">
          <input
            type="checkbox"
            checked={isResolvedShown}
            onChange={(event) => setIsResolvedShown(event.target.checked)}
          />
          Show {pluralize(resolvedCount, "resolved comment")}
        </label>
      )}
    </div>
  );
};

/**
 * Pins on the canvas, the thread that's open, and the panel with all of them.
 * Inside the editor, so that pins are above the canvas and below its controls.
 */
export const CommentsUI = ({
  excalidrawAPI,
  comments,
  ownerId,
  canModerate,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  comments: Comments;
  /** whose drawing it is, `null` if it's a team's */
  ownerId: string | null;
  canModerate: boolean;
}) => {
  const { threads } = comments;
  const { open, setOpen, text, setText, isPlacing, setIsPlacing } =
    useOpenThread(excalidrawAPI);
  const [docked, setDocked] = useState(true);
  /** in the panel, which covers a part of the canvas */
  const sidebarRef = useRef<HTMLHeadingElement>(null);
  const surfaceRef = useRef<HTMLButtonElement>(null);
  useCanvas(excalidrawAPI, threads.length > 0 || open !== null);

  const appState = excalidrawAPI.getAppState();
  const elementsMap = arrayToMap(excalidrawAPI.getSceneElements());
  const isPhone = appState.width < 600;

  const getPlace = (pin: Pin) => {
    const { x, y } = getPinPosition(pin, elementsMap);
    const { scrollX, scrollY, zoom } = appState;
    return {
      x: (x + scrollX) * zoom.value,
      y: (y + scrollY) * zoom.value,
    };
  };

  const openThread =
    open?.type === "thread"
      ? threads.find(({ root }) => root.id === open.id) ?? null
      : null;
  const openPin = open?.type === "new" ? open.pin : openThread?.root.pin;

  const close = () => {
    setOpen(null);
    // else the editor's shortcuts don't work until the next click
    document
      .querySelector<HTMLElement>(".accounts-editor .excalidraw")
      ?.focus();
  };

  const startPlacing = () => {
    if (isPhone) {
      // it covers the drawing there
      excalidrawAPI.toggleSidebar({ name: COMMENTS_SIDEBAR, force: false });
    }
    setOpen(null);
    setIsPlacing(true);
  };

  const stopPlacing = useCallback(() => setIsPlacing(false), [setIsPlacing]);

  useEffect(() => {
    if (!isPlacing) {
      return;
    }
    surfaceRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        stopPlacing();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isPlacing, stopPlacing]);

  const goTo = ({ root }: Thread) => {
    if (isPhone) {
      excalidrawAPI.toggleSidebar({ name: COMMENTS_SIDEBAR, force: false });
    }
    const { x, y } = getPinPosition(root.pin!, elementsMap);
    const size = PIN_SURROUNDINGS;
    excalidrawAPI.setViewport({
      target: [x - size / 2, y - size / 2, x + size / 2, y + size / 2],
      fit: "scale-down",
      animation: true,
    });
    setOpen({ type: "thread", id: root.id });
  };

  const getPopoverStyle = (pin: Pin): React.CSSProperties => {
    if (isPhone) {
      return { insetInline: EDGE, bottom: EDGE, maxHeight: "60%" };
    }
    const { x, y } = getPlace(pin);
    const { height } = appState;
    const width =
      appState.width -
      (sidebarRef.current?.closest<HTMLElement>(".sidebar")?.offsetWidth ?? 0);
    const isRight = x + POPOVER_GAP + POPOVER_WIDTH + EDGE < width;
    const left = isRight ? x + POPOVER_GAP : x - POPOVER_GAP - POPOVER_WIDTH;
    const top = Math.min(Math.max(y - POPOVER_GAP, EDGE), height - EDGE);
    return {
      width: POPOVER_WIDTH,
      left: Math.min(Math.max(left, EDGE), width - POPOVER_WIDTH - EDGE),
      // the side with more room
      ...(top < height / 2
        ? { top, maxHeight: height - top - EDGE }
        : { bottom: height - top - 2 * POPOVER_GAP, maxHeight: top }),
    };
  };

  return (
    <>
      <div className="comments-layer">
        {threads
          .filter(
            ({ root }) =>
              !root.isResolved ||
              (openThread && root.id === openThread.root.id),
          )
          .map((thread) => {
            const { x, y } = getPlace(thread.root.pin!);
            const isOpen = thread === openThread;
            return (
              <PinButton
                key={thread.root.id}
                thread={thread}
                isOpen={isOpen}
                onOpen={() =>
                  isOpen
                    ? close()
                    : setOpen({ type: "thread", id: thread.root.id })
                }
                style={{ transform: `translate(${x}px, ${y}px)` }}
              />
            );
          })}
        {open?.type === "new" && (
          <span
            className="comment-pin comment-pin--new"
            style={{
              transform: `translate(${getPlace(open.pin).x}px, ${
                getPlace(open.pin).y
              }px)`,
            }}
          />
        )}
        {isPlacing && (
          <button
            ref={surfaceRef}
            type="button"
            className="comments-layer__surface"
            aria-label="Click where the comment goes"
            // moving around works as usual
            onWheel={(event) => {
              event.stopPropagation();
              event.currentTarget
                .closest(".excalidraw")
                ?.querySelector("canvas.interactive")
                ?.dispatchEvent(new WheelEvent("wheel", event.nativeEvent));
            }}
            onClick={(event) => {
              const { left, top, width, height } =
                event.currentTarget.getBoundingClientRect();
              // with the keyboard, it's the middle
              const isKeyboard = event.detail === 0;
              const { scrollX, scrollY, zoom } = excalidrawAPI.getAppState();
              const x = isKeyboard ? width / 2 : event.clientX - left;
              const y = isKeyboard ? height / 2 : event.clientY - top;
              setIsPlacing(false);
              setOpen({
                type: "new",
                pin: createPin(
                  { x: x / zoom.value - scrollX, y: y / zoom.value - scrollY },
                  excalidrawAPI.getSceneElements(),
                  elementsMap,
                ),
              });
            }}
          />
        )}
      </div>
      {isPlacing && (
        <div className="comments-hint" role="status">
          <p>{isPhone ? "Tap" : "Click"} where the comment goes</p>
          <button type="button" onClick={stopPlacing}>
            Cancel
          </button>
        </div>
      )}
      {openPin && (
        <ThreadPopover
          key={open?.type === "thread" ? open.id : "new"}
          thread={openThread}
          comments={comments}
          ownerId={ownerId}
          canModerate={canModerate}
          text={text}
          onTextChange={setText}
          onAdd={async (text) => {
            if (openThread) {
              await comments.reply(text, openThread.root.id);
              setText("");
            } else {
              const id = await comments.addThread(text, openPin);
              setText("");
              setOpen({ type: "thread", id });
            }
          }}
          onClose={close}
          style={getPopoverStyle(openPin)}
        />
      )}
      <Region area="top-right">
        <Region.Item priority={6} mobile="hide">
          <Sidebar.Trigger
            name={COMMENTS_SIDEBAR}
            title="Comments"
            icon={messageCircleIcon}
            className="comments-panel__trigger"
          >
            Comments
          </Sidebar.Trigger>
        </Region.Item>
      </Region>
      <Sidebar name={COMMENTS_SIDEBAR} docked={docked} onDock={setDocked}>
        <Sidebar.Header>
          <h2 ref={sidebarRef} className="comments-panel__heading">
            Comments
          </h2>
        </Sidebar.Header>
        <CommentsList comments={comments} onOpen={goTo} onAdd={startPlacing} />
      </Sidebar>
    </>
  );
};

export const CommentsMenuItem = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => (
  <MainMenu.Item
    icon={messageCircleIcon}
    onSelect={() =>
      excalidrawAPI.toggleSidebar({ name: COMMENTS_SIDEBAR, force: true })
    }
  >
    Comments
  </MainMenu.Item>
);
