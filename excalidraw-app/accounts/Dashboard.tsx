import { useEffect, useRef, useState } from "react";

import { DotsHorizontalIcon } from "@excalidraw/excalidraw/components/icons";

import type { Theme } from "@excalidraw/element/types";

import { isSharingEnabled, WHITEBOARD_URL } from "./config";
import { signOutUser } from "./firebaseAccounts";
import { setLiveAccess } from "./live/connect";
import { getDashboardURL, getEditURL, navigate, SETTINGS_URL } from "./router";
import {
  addBrowserDrawing,
  EMPTY_SCENE,
  getBrowserDrawing,
  setBrowserDrawingOffered,
  wasBrowserDrawingOffered,
} from "./scene";
import { Settings } from "./Settings";
import {
  canMoveFolder,
  getDepth,
  getDescendantFolderIds,
  getPath,
  getVisibleParentId,
  MAX_DRAWINGS,
  MAX_FOLDER_DEPTH,
} from "./tree";
import { ErrorText, Modal, NameModal, PageLink, useAction } from "./ui";

import type { Drafts } from "./drafts";
import type { User } from "./firebaseAccounts";
import type { AccountStore } from "./store";
import type { Drawing, Folder, ParentId } from "./types";

/** the editor may still be saving as the dashboard opens */
const DRAFTS_REFRESH_DELAY = 2000;

type Item =
  | { type: "folder"; item: Folder }
  | { type: "drawing"; item: Drawing };

type OpenModal =
  | { type: "newDrawing" | "newFolder" | "signOut" }
  | ({ type: "rename" | "move" | "delete" } & { target: Item });

const pluralize = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

const formatTime = (time: number) => {
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: date.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
};

const FolderIcon = () => (
  <svg viewBox="0 0 32 28" aria-hidden="true">
    <path d="M3.2 24.1C2.5 18 2.7 10.300 3.1 5.200c.1-1.300.900-2 2.200-2.100 2.300-.2 4.600-.2 6.700.100 1.500.2 2.200 2.900 3.700 3.200 3.700.500 8-.1 11.200.4 1.300.2 1.900 1 2 2.200.300 4.600.3 9.700-.1 14.300-.1 1.300-.9 2-2.200 2.100-6.900.5-14.500.4-21.200-.1-1.300-.1-2-.5-2.200-1.200z" />
  </svg>
);

const DrawingIcon = () => (
  <svg viewBox="0 0 32 28" aria-hidden="true">
    <path d="M6.300 2.700c5.900-.4 13.400-.5 19.400-.1.5 7.300.5 15.500 0 22.700-6 .5-13.300.4-19.300 0-.6-7-.6-15.500-.1-22.600z" />
    <path d="M10.500 17.800c2.300-5.600 4.500-8.300 5.700-7.700 1.400.7-2.300 6.800-.7 7.500 1.300.6 2.800-3.300 4.200-2.800.9.300.3 2.300 1.900 2.400" />
  </svg>
);

const ITEM_ACTIONS = [
  { type: "rename", label: "Rename" },
  { type: "move", label: "Move to…" },
  { type: "delete", label: "Delete" },
] as const;

const ItemMenu = ({
  name,
  onSelect,
}: {
  name: string;
  onSelect: (type: typeof ITEM_ACTIONS[number]["type"]) => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen]);

  return (
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={ref}
      className="accounts-item__menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" && isOpen) {
          setIsOpen(false);
          buttonRef.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setIsOpen(false);
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="accounts-icon-button"
        aria-label={`Actions for ${name}`}
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        {DotsHorizontalIcon}
      </button>
      {isOpen && (
        <div className="accounts-menu">
          {ITEM_ACTIONS.map(({ type, label }) => (
            <button
              key={type}
              type="button"
              className={
                type === "delete" ? "accounts-menu__danger" : undefined
              }
              onClick={() => {
                setIsOpen(false);
                onSelect(type);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const MoveModal = ({
  target,
  folders,
  onMove,
  onClose,
}: {
  target: Item;
  folders: readonly Folder[];
  onMove: (parentId: ParentId) => Promise<unknown>;
  onClose: () => void;
}) => {
  const current = getVisibleParentId(folders, target.item);
  const [parentId, setParentId] = useState(current);

  const options = folders
    .filter(
      (folder) =>
        folder.id === current ||
        target.type === "drawing" ||
        canMoveFolder(folders, target.item.id, folder.id),
    )
    .map((folder) => ({
      id: folder.id,
      label: getPath(folders, folder.id)
        .map(({ name }) => name)
        .join(" / "),
    }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <Modal
      title={`Move “${target.item.name}”`}
      confirmLabel="Move"
      canConfirm={parentId !== current}
      onConfirm={() => onMove(parentId)}
      onClose={onClose}
    >
      <label className="accounts-label" htmlFor="accounts-move-to">
        Move to
      </label>
      <select
        id="accounts-move-to"
        className="accounts-input"
        value={parentId ?? ""}
        onChange={(event) => setParentId(event.target.value || null)}
      >
        <option value="">My drawings</option>
        {options.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </Modal>
  );
};

const getDeleteText = (
  target: Item,
  folders: Folder[],
  drawings: Drawing[],
) => {
  if (target.type === "drawing") {
    return "This can't be undone.";
  }
  const folderIds = getDescendantFolderIds(folders, target.item.id);
  const folderCount = folderIds.size;
  folderIds.add(target.item.id);
  const drawingCount = drawings.filter(
    ({ parentId }) => parentId && folderIds.has(parentId),
  ).length;
  const contents = [
    drawingCount && pluralize(drawingCount, "file"),
    folderCount && pluralize(folderCount, "folder"),
  ].filter(Boolean);
  return contents.length
    ? `Also deletes the ${contents.join(
        " and ",
      )} inside it. This can't be undone.`
    : "The folder is empty. This can't be undone.";
};

/** Folders and drawings of the account, `null` until they're there. */
const useItems = (store: AccountStore) => {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [drawings, setDrawings] = useState<Drawing[] | null>(null);
  const [error, setError] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setError(null);
    const onError = (error: Error) => {
      console.error(error);
      setError(error);
    };
    const stopFolders = store.watchFolders(setFolders, onError);
    const stopDrawings = store.watchDrawings(setDrawings, onError);
    return () => {
      stopFolders();
      stopDrawings();
    };
  }, [store, attempt]);

  return {
    folders,
    drawings,
    error,
    retry: () => setAttempt((attempt) => attempt + 1),
  };
};

const useIsOnline = () => {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return isOnline;
};

const BrowserDrawingOffer = ({ store }: { store: AccountStore }) => {
  const [isOpen, setIsOpen] = useState(
    () => !wasBrowserDrawingOffered(store.uid) && getBrowserDrawing() !== null,
  );
  const { isBusy, error, run } = useAction();
  if (!isOpen) {
    return null;
  }
  const close = () => {
    setBrowserDrawingOffered(store.uid);
    setIsOpen(false);
  };
  return (
    <section className="accounts-notice">
      <p>
        There's a drawing on the whiteboard in this browser. Add a copy of it to
        your account?
      </p>
      <button
        type="button"
        className="accounts-button accounts-button--primary"
        disabled={isBusy}
        onClick={() =>
          run(async () => {
            await addBrowserDrawing(store, "My first drawing", null);
            close();
          })
        }
      >
        Add it
      </button>
      <button
        type="button"
        className="accounts-button"
        disabled={isBusy}
        onClick={close}
      >
        No thanks
      </button>
      <ErrorText>{error}</ErrorText>
    </section>
  );
};

export const Dashboard = ({
  user,
  store,
  drafts,
  folderId,
  isSettings,
  displayName,
  onDisplayNameChange,
  theme,
  onThemeChange,
}: {
  user: User;
  store: AccountStore;
  drafts: Drafts;
  folderId: ParentId;
  isSettings: boolean;
  displayName: string;
  onDisplayNameChange: (displayName: string) => Promise<void>;
  theme: Theme | "system";
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const { folders, drawings, error, retry } = useItems(store);
  const isOnline = useIsOnline();
  const [modal, setModal] = useState<OpenModal | null>(null);
  const [unsavedIds, setUnsavedIds] = useState<string[]>([]);

  useEffect(() => {
    const refresh = () => {
      drafts.list().then(setUnsavedIds, console.error);
    };
    refresh();
    const timeout = setTimeout(refresh, DRAFTS_REFRESH_DELAY);
    return () => clearTimeout(timeout);
  }, [drafts, drawings]);

  useEffect(() => {
    document.title = isSettings ? "Settings" : "My drawings";
  }, [isSettings]);

  const requestSignOut = async () => {
    const ids = await drafts.list().catch(() => []);
    setUnsavedIds(ids);
    if (ids.length) {
      setModal({ type: "signOut" });
    } else {
      await signOutUser();
    }
  };

  const path = getPath(folders ?? [], folderId);
  const isFolderMissing = !!folders && folderId !== null && !path.length;
  const parentId = isFolderMissing ? null : folderId;
  const isInFolder = (item: Folder | Drawing) =>
    getVisibleParentId(folders ?? [], item) === parentId;
  const visibleFolders = (folders ?? [])
    .filter(isInFolder)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const visibleDrawings = (drawings ?? [])
    .filter(isInFolder)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const isLoaded = folders !== null && drawings !== null;
  const isFull = !!drawings && drawings.length >= MAX_DRAWINGS;
  const isTooDeep = getDepth(folders ?? [], parentId) >= MAX_FOLDER_DEPTH;

  /** Before they're deleted, so that nobody who has one open can go on. */
  const closeShared = async (deleted: readonly Drawing[]) => {
    if (isSharingEnabled) {
      await Promise.all(
        deleted
          .filter(({ share }) => share)
          .map(({ id }) =>
            // no reason not to delete the drawing: it's all that others load
            setLiveAccess(store.uid, id, null).catch(console.error),
          ),
      );
    }
  };

  const deleteItem = async ({ type, item }: Item) => {
    if (type === "drawing") {
      await closeShared((drawings ?? []).filter(({ id }) => id === item.id));
      await store.deleteItems({ drawingId: item.id });
      await drafts.delete(item.id);
      return;
    }
    const folderIds = getDescendantFolderIds(folders ?? [], item.id);
    folderIds.add(item.id);
    const deleted = (drawings ?? []).filter(
      ({ parentId }) => parentId && folderIds.has(parentId),
    );
    await closeShared(deleted);
    await store.deleteItems({ folderIds });
    await Promise.all(deleted.map(({ id }) => drafts.delete(id)));
  };

  const closeModal = () => setModal(null);

  const renderModal = (modal: OpenModal) => {
    switch (modal.type) {
      case "newDrawing":
        return (
          <NameModal
            title="New drawing"
            confirmLabel="Create drawing"
            initialName="Untitled"
            onSubmit={async (name) =>
              navigate(
                getEditURL(
                  await store.createDrawing(name, parentId, EMPTY_SCENE()),
                ),
              )
            }
            onClose={closeModal}
          />
        );
      case "newFolder":
        return (
          <NameModal
            title="New folder"
            confirmLabel="Create folder"
            onSubmit={(name) => store.createFolder(name, parentId)}
            onClose={closeModal}
          />
        );
      case "rename": {
        const { type, item } = modal.target;
        return (
          <NameModal
            title={`Rename ${type === "folder" ? "folder" : "drawing"}`}
            confirmLabel="Rename"
            initialName={item.name}
            onSubmit={(name) => store.rename(type, item.id, name)}
            onClose={closeModal}
          />
        );
      }
      case "move":
        return (
          <MoveModal
            target={modal.target}
            folders={folders ?? []}
            onMove={(parentId) =>
              store.move(modal.target.type, modal.target.item.id, parentId)
            }
            onClose={closeModal}
          />
        );
      case "delete":
        return (
          <Modal
            title={`Delete “${modal.target.item.name}”?`}
            confirmLabel="Delete"
            isDanger
            onConfirm={() => deleteItem(modal.target)}
            onClose={closeModal}
          >
            <p>{getDeleteText(modal.target, folders ?? [], drawings ?? [])}</p>
          </Modal>
        );
      case "signOut":
        return (
          <Modal
            title="Sign out and lose changes?"
            confirmLabel="Sign out"
            isDanger
            onConfirm={async () => {
              await drafts.clear();
              await signOutUser();
            }}
            onClose={closeModal}
          >
            <p>
              {pluralize(unsavedIds.length, "file")} with changes that aren't in
              your account yet. To keep them, cancel, and open each file marked
              “Not saved yet” while you're online.
            </p>
          </Modal>
        );
    }
  };

  const renderItem = (
    target: Item,
    href: string,
    icon: React.ReactNode,
    detail: React.ReactNode,
  ) => (
    <li key={target.item.id} className="accounts-item">
      <PageLink className="accounts-item__link" href={href}>
        <span className="accounts-item__icon">{icon}</span>
        <span className="accounts-item__name">{target.item.name}</span>
        <span className="accounts-item__detail">{detail}</span>
      </PageLink>
      <ItemMenu
        name={target.item.name}
        onSelect={(type) => setModal({ type, target })}
      />
    </li>
  );

  const renderItems = () => {
    if (error) {
      return (
        <div className="accounts-empty" role="alert">
          <p>
            {error.code === "resource-exhausted"
              ? "This site has reached its limit for today. Your drawings are safe and will be back tomorrow."
              : "Couldn't load your drawings."}
          </p>
          <button type="button" className="accounts-button" onClick={retry}>
            Try again
          </button>
        </div>
      );
    }
    if (!isLoaded) {
      return (
        <p className="accounts-empty" role="status">
          {isOnline
            ? "Loading your drawings…"
            : "You're offline. Your drawings will show up once you're connected."}
        </p>
      );
    }
    if (!visibleFolders.length && !visibleDrawings.length) {
      return (
        <p className="accounts-empty">
          {parentId === null
            ? "Nothing here yet. Create a drawing to get started."
            : "This folder is empty."}
        </p>
      );
    }
    return (
      <ul className="accounts-items">
        {visibleFolders.map((folder) => {
          const count = [...folders, ...drawings].filter(
            (item) => getVisibleParentId(folders, item) === folder.id,
          ).length;
          return renderItem(
            { type: "folder", item: folder },
            getDashboardURL(folder.id),
            <FolderIcon />,
            pluralize(count, "item"),
          );
        })}
        {visibleDrawings.map((drawing) =>
          renderItem(
            { type: "drawing", item: drawing },
            getEditURL(drawing.id),
            <DrawingIcon />,
            unsavedIds.includes(drawing.id) ? (
              <strong>Not saved yet</strong>
            ) : (
              <>
                {drawing.share && "Shared · "}
                <time dateTime={new Date(drawing.updatedAt).toISOString()}>
                  {formatTime(drawing.updatedAt)}
                </time>
              </>
            ),
          ),
        )}
      </ul>
    );
  };

  return (
    <div className="accounts-dashboard">
      <header className="accounts-header">
        <nav aria-label="Main">
          <PageLink
            href={getDashboardURL()}
            aria-current={isSettings ? undefined : "page"}
          >
            My drawings
          </PageLink>
          <PageLink
            href={SETTINGS_URL}
            aria-current={isSettings ? "page" : undefined}
          >
            Settings
          </PageLink>
          <a href={WHITEBOARD_URL}>Whiteboard</a>
        </nav>
        <span className="accounts-header__user">{displayName}</span>
        <button
          type="button"
          className="accounts-button accounts-header__sign-out"
          onClick={requestSignOut}
        >
          Sign out
        </button>
      </header>

      <main className="accounts-content">
        {isSettings ? (
          <Settings
            // the name arrives a moment after the page
            key={displayName}
            user={user}
            store={store}
            drafts={drafts}
            displayName={displayName}
            onDisplayNameChange={onDisplayNameChange}
            theme={theme}
            onThemeChange={onThemeChange}
            onSignOut={requestSignOut}
          />
        ) : (
          <>
            <BrowserDrawingOffer store={store} />
            {path.length > 0 && (
              <nav className="accounts-path" aria-label="Folder path">
                <PageLink href={getDashboardURL()}>My drawings</PageLink>
                {path.slice(0, -1).map((folder) => (
                  <PageLink key={folder.id} href={getDashboardURL(folder.id)}>
                    {folder.name}
                  </PageLink>
                ))}
              </nav>
            )}
            <div className="accounts-title">
              <h1>{path[path.length - 1]?.name ?? "My drawings"}</h1>
              <button
                type="button"
                className="accounts-button"
                disabled={!isLoaded || !isOnline || isTooDeep}
                onClick={() => setModal({ type: "newFolder" })}
              >
                New folder
              </button>
              <button
                type="button"
                className="accounts-button accounts-button--primary"
                disabled={!isLoaded || !isOnline || isFull}
                onClick={() => setModal({ type: "newDrawing" })}
              >
                New drawing
              </button>
            </div>
            {isFolderMissing && (
              <p className="accounts-hint">
                That folder doesn't exist anymore. Here are all your drawings.
              </p>
            )}
            {isLoaded && !isOnline && (
              <p className="accounts-hint" role="status">
                You're offline. This list may be out of date.
              </p>
            )}
            {isFull && (
              <p className="accounts-hint">
                You have {MAX_DRAWINGS} drawings, which is the most an account
                can have. Delete some to add new ones.
              </p>
            )}
            {isTooDeep && (
              <p className="accounts-hint">
                Folders can be {MAX_FOLDER_DEPTH} deep, so this one can't have
                more inside.
              </p>
            )}
            {renderItems()}
          </>
        )}
      </main>
      {modal && renderModal(modal)}
    </div>
  );
};
