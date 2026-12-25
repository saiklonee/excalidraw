import {
  Region,
  Sidebar,
  useEditorInterface,
} from "@excalidraw/excalidraw/index";
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { ICON_GROUPS, searchIcons } from "./catalog";
import { getIconURL, insertIcon, loadIconCatalog } from "./insertIcon";

import "./IconPanel.scss";

import type { Icon, IconCatalog, IconGroupId } from "./catalog";

export const ICONS_SIDEBAR = "icons";

const DRAG_TYPE = "application/x-drawing-icon";
/** How many are added to the list each time its end is reached. */
const PAGE_SIZE = 120;

export const iconsIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6.5 3.5 10 10H3z" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <circle cx="6.5" cy="17" r="3.2" />
    <path d="M17 13.5v7M13.9 15.2l6.2 3.6M20.1 15.2l-6.2 3.6" />
  </svg>
);

const IconList = ({
  icons,
  onSelect,
}: {
  icons: readonly Icon[];
  onSelect: (icon: Icon) => void;
}) => {
  const [count, setCount] = useState(PAGE_SIZE);
  return (
    <div
      className="icon-panel__list"
      onScroll={({ currentTarget: list }) => {
        if (list.scrollTop + list.clientHeight * 2 > list.scrollHeight) {
          setCount((count) => Math.min(count + PAGE_SIZE, icons.length));
        }
      }}
    >
      {icons.slice(0, Math.max(count, PAGE_SIZE)).map((icon) => (
        <button
          key={icon.id}
          type="button"
          className="icon-panel__icon"
          title={icon.name}
          draggable
          onClick={() => onSelect(icon)}
          onDragStart={(event) => {
            event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(icon));
            event.dataTransfer.effectAllowed = "copy";
            const image = event.currentTarget.querySelector("img");
            if (image) {
              event.dataTransfer.setDragImage(
                image,
                image.width / 2,
                image.height / 2,
              );
            }
          }}
        >
          <img
            className={clsx({ "icon-panel__inverted": icon.invert })}
            src={getIconURL(icon.id)}
            alt=""
            loading="lazy"
            draggable={false}
          />
          <span>{icon.name}</span>
        </button>
      ))}
    </div>
  );
};

const IconPanel = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const [catalog, setCatalog] = useState<IconCatalog | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<IconGroupId | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const isPhone = useEditorInterface().formFactor === "phone";

  const load = () => {
    setError(false);
    loadIconCatalog().then(setCatalog, () => setError(true));
  };
  useEffect(load, []);

  const icons = useMemo(
    () => (catalog ? searchIcons(catalog, query, group) : []),
    [catalog, query, group],
  );

  const insert = async (icon: Icon, at: Parameters<typeof insertIcon>[2]) => {
    try {
      await insertIcon(excalidrawAPI, icon, at);
      if (isPhone) {
        // it covers the drawing there
        excalidrawAPI.toggleSidebar({ name: ICONS_SIDEBAR, force: false });
      }
    } catch (error) {
      console.error(error);
      excalidrawAPI.setToast({
        message: "The icon couldn't be loaded. Check your connection.",
        closable: true,
      });
    }
  };

  const insertInView = (icon: Icon) => {
    const { offsetLeft, offsetTop, width, height } =
      excalidrawAPI.getAppState();
    const panel = panelRef.current?.getBoundingClientRect();
    const right =
      panel && !isPhone && panel.left > offsetLeft
        ? panel.left
        : offsetLeft + width;
    return insert(icon, {
      view: new DOMRect(offsetLeft, offsetTop, right - offsetLeft, height),
    });
  };

  const insertRef = useRef(insert);
  insertRef.current = insert;

  useEffect(() => {
    const isOverDrawing = ({ dataTransfer, target }: DragEvent) =>
      !!dataTransfer?.types.includes(DRAG_TYPE) &&
      target instanceof Element &&
      !!target.closest(".excalidraw") &&
      !target.closest(".sidebar");

    const onDragOver = (event: DragEvent) => {
      if (isOverDrawing(event)) {
        event.preventDefault();
        event.dataTransfer!.dropEffect = "copy";
      }
    };
    // before the editor's own, which takes drops for files and texts
    const onDrop = (event: DragEvent) => {
      if (isOverDrawing(event)) {
        event.preventDefault();
        event.stopPropagation();
        insertRef.current(JSON.parse(event.dataTransfer!.getData(DRAG_TYPE)), {
          clientX: event.clientX,
          clientY: event.clientY,
        });
      }
    };
    window.addEventListener("dragover", onDragOver, { capture: true });
    window.addEventListener("drop", onDrop, { capture: true });
    return () => {
      window.removeEventListener("dragover", onDragOver, { capture: true });
      window.removeEventListener("drop", onDrop, { capture: true });
    };
  }, []);

  return (
    <div className="icon-panel" ref={panelRef}>
      <input
        type="search"
        className="icon-panel__search"
        placeholder="Search, for example s3 or slack"
        aria-label="Search icons"
        value={query}
        // on a phone, the keyboard would cover the icons
        autoFocus={!isPhone}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="icon-panel__groups" role="group" aria-label="Groups">
        {[{ id: null, name: "All" }, ...ICON_GROUPS].map(({ id, name }) => (
          <button
            key={name}
            type="button"
            aria-pressed={group === id}
            onClick={() => setGroup(id)}
          >
            {name}
          </button>
        ))}
      </div>
      {error ? (
        <div className="icon-panel__message" role="alert">
          <p>The icons couldn't be loaded. Check your connection.</p>
          <button type="button" onClick={load}>
            Try again
          </button>
        </div>
      ) : !catalog ? (
        <p className="icon-panel__message" role="status">
          Loading…
        </p>
      ) : !icons.length ? (
        <div className="icon-panel__message" role="status">
          <p>No icons for "{query.trim()}".</p>
          {group && (
            <button type="button" onClick={() => setGroup(null)}>
              Search all icons
            </button>
          )}
        </div>
      ) : (
        <IconList
          // back to the top
          key={`${group}/${query}`}
          icons={icons}
          onSelect={insertInView}
        />
      )}
      <p className="icon-panel__hint">
        {isPhone
          ? "Tap an icon to add it."
          : "Click an icon to add it, or drag it where you want it."}
      </p>
    </div>
  );
};

/** The panel, and the button that opens it. */
export const Icons = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const [docked, setDocked] = useState(true);
  return (
    <>
      <Region area="top-right">
        <Region.Item priority={5} mobile="hide">
          <Sidebar.Trigger
            name={ICONS_SIDEBAR}
            title="Icons"
            icon={iconsIcon}
            className="icon-panel__trigger"
          >
            Icons
          </Sidebar.Trigger>
        </Region.Item>
      </Region>
      <Sidebar name={ICONS_SIDEBAR} docked={docked} onDock={setDocked}>
        <Sidebar.Header>
          <h2 className="icon-panel__title">Icons</h2>
        </Sidebar.Header>
        <IconPanel excalidrawAPI={excalidrawAPI} />
      </Sidebar>
    </>
  );
};
