import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  CloseIcon,
  DotsHorizontalIcon,
  HamburgerMenuIcon,
  LinkIcon,
  messageCircleIcon,
  save as saveIcon,
  searchIcon,
} from "@excalidraw/excalidraw/components/icons";

import { isSharingEnabled } from "./config";
import { createCommentStore } from "./comments/commentStore";
import { db, signOutUser } from "./firebaseAccounts";
import { removeLive, setLiveAccess } from "./live/connect";
import { DrawingIcon, FolderIcon, formatTime, pluralize, Sheet } from "./items";
import { LibraryOffer, useLibraryOffer } from "./LibraryOffer";
import { MoveModal } from "./MoveModal";
import { getDashboardURL, getEditURL, navigate } from "./router";
import {
  addBrowserDrawing,
  EMPTY_SCENE,
  getBrowserDrawing,
  setBrowserDrawingOffered,
  wasBrowserDrawingOffered,
} from "./scene";
import { matchesSearch } from "./search";
import { Settings } from "./Settings";
import { Sidebar } from "./Sidebar";
import { createStore } from "./store";
import { moveDrawing } from "./teams/moveDrawing";
import { canWriteIn } from "./teams/teamData";
import { TeamAvatars, TeamBar } from "./teams/TeamsUI";
import { getTrashedItems, Trash, useTrashCleanup } from "./Trash";
import {
  getContents,
  getDepth,
  getPath,
  getVisibleParentId,
  isInTrash,
  MAX_DRAWINGS,
  MAX_FOLDER_DEPTH,
} from "./tree";
import {
  Chip,
  EmptyState,
  ErrorText,
  getActionErrorMessage,
  Menu,
  Modal,
  NameModal,
  PageLink,
  PlaceholderRows,
  useAction,
} from "./ui";

import type { Drafts } from "./drafts";
import type { User } from "./firebaseAccounts";
import type { Item } from "./items";
import type { AccountLibrary } from "./library";
import type { MovePlace } from "./MoveModal";
import type { AppTheme } from "./Settings";
import type { AccountStore } from "./store";
import type { Team } from "./teams/teamData";
import type { TeamStore } from "./teams/teamStore";
import type { Drawing, Folder, ParentId } from "./types";

/** the editor may still be saving as the dashboard opens */
const DRAFTS_REFRESH_DELAY = 2000;
/** how long a message stays */
const MESSAGE_DURATION = 10_000;

/** how many of the latest drawings are shown as sheets */
const LATEST_COUNT = 3;

/** a bit longer than it takes to draw itself in */
const NEW_DURATION = 1000;

const ACCOUNT_NAME = "My drawings";
const NO_ITEMS: readonly Item[] = [];

type OpenModal =
  | { type: "newDrawing" | "newFolder" }
  | { type: "signOut"; unsavedCount: number }
  | ({ type: "rename" | "move" | "delete" } & { target: Item });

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
}) => (
  <Menu
    buttonClassName="accounts-icon-button"
    label={`Actions for ${name}`}
    button={DotsHorizontalIcon}
  >
    {(close) =>
      ITEM_ACTIONS.map(({ type, label }) => (
        <button
          key={type}
          type="button"
          className={type === "delete" ? "accounts-menu__danger" : undefined}
          onClick={() => {
            close();
            onSelect(type);
          }}
        >
          {label}
        </button>
      ))
    }
  </Menu>
);

/** All folders and drawings, `null` until they're there. */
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

/** How many comments each drawing has that this account hasn't seen. */
const useNewComments = (
  store: AccountStore,
  seenStore: AccountStore,
  drawings: readonly Drawing[] | null,
) => {
  const [seenAt, setSeenAt] = useState<ReadonlyMap<string, number> | null>(
    null,
  );
  /** by drawing, and what it was counted for */
  const [counts, setCounts] = useState<
    ReadonlyMap<string, { key: string; count: number }>
  >(new Map());
  const requestedRef = useRef(new Set<string>());

  useEffect(
    () => seenStore.watchSeenComments(setSeenAt, console.error),
    [seenStore],
  );

  const getKey = ({ id, commentedAt }: Drawing) =>
    `${id} ${commentedAt} ${seenAt?.get(id) ?? 0}`;
  const isNew = ({ id, commentedAt }: Drawing) =>
    seenAt !== null &&
    commentedAt !== null &&
    commentedAt > (seenAt.get(id) ?? 0);

  useEffect(() => {
    for (const drawing of drawings ?? []) {
      const { id } = drawing;
      const key = getKey(drawing);
      if (isNew(drawing) && !requestedRef.current.has(key)) {
        requestedRef.current.add(key);
        createCommentStore(db, { type: store.space, id: store.id }, id)
          .count(seenAt?.get(id) ?? 0)
          .then(
            (count) =>
              setCounts((counts) => new Map(counts).set(id, { key, count })),
            (error) => {
              requestedRef.current.delete(key);
              console.error(error);
            },
          );
      }
    }
  });

  return (drawing: Drawing) => {
    const counted = counts.get(drawing.id);
    return isNew(drawing) && counted?.key === getKey(drawing)
      ? counted.count
      : 0;
  };
};

type Message = { text: string; undo?: () => Promise<unknown> };

/** Tells what was done. The trash has it as well, once this is gone. */
const MessageBar = ({
  message,
  onClose,
}: {
  message: Message | null;
  onClose: () => void;
}) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (message) {
      const timeout = setTimeout(() => onCloseRef.current(), MESSAGE_DURATION);
      return () => clearTimeout(timeout);
    }
  }, [message]);
  return (
    // there also without a message, else it isn't read out
    <div className="accounts-message-bar" role="status">
      {message && (
        <div>
          <p>{message.text}</p>
          {message.undo && (
            <button
              type="button"
              className="accounts-button"
              onClick={message.undo}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/** Ctrl or Cmd with K, or `/` unless something's being typed. */
const useSearchShortcut = (onSearch: () => void) => {
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const hasModifier = event.ctrlKey || event.metaKey;
      if (
        !event.altKey &&
        !target.closest("dialog") &&
        (hasModifier
          ? event.key.toLowerCase() === "k" && !event.shiftKey
          : event.key === "/" && !target.closest("input, textarea, select"))
      ) {
        event.preventDefault();
        onSearchRef.current();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
};

/** Tells what was just added to the list, which then draws itself in. */
const useIsNew = (items: readonly { id: string }[] | null) => {
  const [knownIds, setKnownIds] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (items) {
      const timeout = setTimeout(
        () => setKnownIds(new Set(items.map(({ id }) => id))),
        NEW_DURATION,
      );
      return () => clearTimeout(timeout);
    }
  }, [items]);
  return (id: string) => !!knownIds && !knownIds.has(id);
};

/** On small screens the sidebar slides in, over the rest. */
const useSlideInMenu = (page: string) => {
  const [isOpen, setIsOpen] = useState(false);
  const [shownPage, setShownPage] = useState(page);
  const menuRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  if (page !== shownPage) {
    setShownPage(page);
    setIsOpen(false);
  }

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    menuRef.current?.querySelector("a")?.focus();
    const largeScreen = window.matchMedia("(min-width: 48.0625rem)");
    const close = () => setIsOpen(false);
    largeScreen.addEventListener("change", close);
    return () => largeScreen.removeEventListener("change", close);
  }, [isOpen]);

  return {
    isOpen,
    open: () => setIsOpen(true),
    dismiss: () => setIsOpen(false),
    /** and puts the focus back on the button */
    close: () => {
      setIsOpen(false);
      // it can be focused only once the page isn't inert anymore
      requestAnimationFrame(() => buttonRef.current?.focus());
    },
    menuRef,
    buttonRef,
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
    () => !wasBrowserDrawingOffered(store.id) && getBrowserDrawing() !== null,
  );
  const { isBusy, error, run } = useAction();
  if (!isOpen) {
    return null;
  }
  const close = () => {
    setBrowserDrawingOffered(store.id);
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
  accountStore,
  team,
  teams,
  teamStore,
  onCreateTeam,
  drafts,
  accountDrafts,
  library,
  folderId,
  isSettings,
  isTrash: isTrashView,
  displayName,
  onDisplayNameChange,
  theme,
  onThemeChange,
}: {
  user: User;
  /** of the account, or the team if that's what is shown */
  store: AccountStore;
  accountStore: AccountStore;
  /** the one that's shown, or `null` for the account */
  team: Team | null;
  /** those they're in, or `null` if that isn't known */
  teams: readonly Team[] | null;
  teamStore: TeamStore;
  /** returns its id */
  onCreateTeam: (name: string) => Promise<string>;
  /** of what's shown */
  drafts: Drafts;
  /** those of teams as well */
  accountDrafts: Drafts;
  library: AccountLibrary;
  folderId: ParentId;
  isSettings: boolean;
  isTrash: boolean;
  displayName: string;
  onDisplayNameChange: (displayName: string) => Promise<void>;
  theme: AppTheme;
  onThemeChange: (theme: AppTheme) => void;
}) => {
  const {
    folders: allFolders,
    drawings: allDrawings,
    error,
    retry,
  } = useItems(store);
  const { folders, drawings, trashedItems } = useMemo(
    () => ({
      folders:
        allFolders?.filter((folder) => !isInTrash(allFolders, folder)) ?? null,
      drawings:
        (allFolders &&
          allDrawings?.filter((drawing) => !isInTrash(allFolders, drawing))) ??
        null,
      trashedItems: getTrashedItems(allFolders ?? [], allDrawings ?? []),
    }),
    [allFolders, allDrawings],
  );
  const isOnline = useIsOnline();
  const teamId = team?.id ?? null;
  const canWrite = !team || canWriteIn(team);
  const placeName = team?.name ?? ACCOUNT_NAME;
  const getNewComments = useNewComments(store, accountStore, drawings);
  const [modal, setModal] = useState<OpenModal | null>(null);
  const [unsavedIds, setUnsavedIds] = useState<string[]>([]);
  const [message, setMessage] = useState<Message | null>(null);
  /** what's searched for, `null` unless the search is open */
  const [search, setSearch] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** what had the focus before */
  const searchOpenerRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const libraryOffer = useLibraryOffer(accountStore.id);

  const isTrash = isTrashView && canWrite;
  const page = isSettings ? "settings" : isTrash ? "trash" : `in ${folderId}`;
  const [shownPage, setShownPage] = useState(page);
  if (page !== shownPage) {
    // these were for the previous page
    setShownPage(page);
    setSearch(null);
    setMessage(null);
  }
  const menu = useSlideInMenu(page);
  const isNewFolder = useIsNew(allFolders);
  const isNewDrawing = useIsNew(allDrawings);

  const openSearch = () => {
    if (search === null) {
      searchOpenerRef.current = menu.isOpen
        ? menu.buttonRef.current
        : (document.activeElement as HTMLElement | null);
      setSearch("");
    }
    menu.dismiss();
    // if it's open already
    searchRef.current?.focus();
  };
  const closeSearch = () => {
    setSearch(null);
    // what was in the list isn't there anymore
    const opener = searchOpenerRef.current?.isConnected
      ? searchOpenerRef.current
      : panelRef.current;
    opener?.focus();
  };
  useSearchShortcut(openSearch);

  useEffect(() => {
    panelRef.current?.scrollTo(0, 0);
  }, [page]);

  useEffect(() => {
    const refresh = () => {
      drafts.list().then(setUnsavedIds, console.error);
    };
    refresh();
    const timeout = setTimeout(refresh, DRAFTS_REFRESH_DELAY);
    return () => clearTimeout(timeout);
  }, [drafts, drawings]);

  useEffect(() => {
    document.title = isSettings ? "Settings" : isTrash ? "Trash" : placeName;
  }, [isSettings, isTrash, placeName]);

  const requestSignOut = async () => {
    const { length } = await accountDrafts.list().catch(() => []);
    if (length) {
      setModal({ type: "signOut", unsavedCount: length });
    } else {
      await signOutUser();
    }
  };

  const path = getPath(folders ?? [], folderId);
  const isFolderMissing = !!folders && folderId !== null && !path.length;
  const parentId = isFolderMissing ? null : folderId;
  const query = search?.trim() ?? "";
  const isSearching = query !== "";
  const isVisible = (item: Folder | Drawing) =>
    isSearching
      ? matchesSearch(item.name, query)
      : getVisibleParentId(folders ?? [], item) === parentId;
  const sortedFolders = [...(folders ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  const latestDrawings = [...(drawings ?? [])].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  const visibleFolders = sortedFolders.filter(isVisible);
  const visibleDrawings = latestDrawings.filter(isVisible);
  // else it would only repeat the list
  const hasLatest =
    parentId === null &&
    latestDrawings.length > 0 &&
    (sortedFolders.length > 0 || latestDrawings.length > LATEST_COUNT);
  const isEmpty = !visibleFolders.length && !visibleDrawings.length;
  const isLoaded = folders !== null && drawings !== null;
  const isFull = !!drawings && drawings.length >= MAX_DRAWINGS;
  const isTooDeep = getDepth(folders ?? [], parentId) >= MAX_FOLDER_DEPTH;

  /** So that nobody with the link who has one open can go on. */
  const closeShared = async (drawings: readonly Drawing[]) => {
    if (isSharingEnabled) {
      await Promise.all(
        drawings
          .filter(({ share }) => share)
          .map(({ id }) =>
            // no reason not to go on: the drawing is all that others load
            setLiveAccess(store, id, null).catch(console.error),
          ),
      );
    }
  };

  /** Before they're deleted for good. */
  const closeDeleted = async (deleted: readonly Drawing[]) => {
    if (isSharingEnabled) {
      await Promise.all(
        deleted
          .filter(({ share }) => share || team)
          .map(({ id }) => removeLive(store, id).catch(console.error)),
      );
    }
    await Promise.all(deleted.map(({ id }) => drafts.delete(id)));
  };

  const getShared = ({ type, item }: Item) =>
    (type === "drawing"
      ? [item]
      : getContents(allFolders ?? [], allDrawings ?? [], item.id).drawings
    ).filter(({ share }) => share);

  const restoreItem = async ({ type, item }: Item) => {
    try {
      const parentId = await store.restore(type, item.id);
      const [folder] = getPath(folders ?? [], parentId).slice(-1);
      setMessage({
        text: `“${item.name}” is back in ${
          folder || team ? `“${(folder ?? team!).name}”` : ACCOUNT_NAME
        }.`,
      });
    } catch (error) {
      console.error(error);
      setMessage({
        text: `“${item.name}” wasn't restored. ${getActionErrorMessage(error)}`,
      });
    }
  };

  const trashItem = async (target: Item) => {
    const { type, item } = target;
    await closeShared(getShared(target));
    await store.trash(type, item.id);
    setMessage({
      text: `“${item.name}” is in the trash.`,
      undo: () => restoreItem(target),
    });
  };

  const deleteItem = (target: Item) => {
    if (getShared(target).length) {
      setModal({ type: "delete", target });
      return;
    }
    trashItem(target).catch((error) => {
      console.error(error);
      setMessage({
        text: `“${target.item.name}” wasn't deleted. ${getActionErrorMessage(
          error,
        )}`,
      });
    });
  };

  const deleteForever = (ids: ReadonlySet<string>) =>
    store.deleteTrashed(ids, closeDeleted);

  useTrashCleanup(canWrite ? trashedItems : NO_ITEMS, deleteForever);

  const otherPlaces: MovePlace[] = [
    ...(team ? [{ teamId: null, name: ACCOUNT_NAME }] : []),
    ...(teams ?? [])
      .filter((other) => other.id !== teamId && canWriteIn(other))
      .map(({ id, name }) => ({ teamId: id, name })),
  ];

  const moveToPlace = async (drawing: Drawing, place: MovePlace) => {
    await moveDrawing(
      store,
      place.teamId ? createStore(db, place.teamId, "teams") : accountStore,
      drawing,
      () => closeDeleted([drawing]),
    );
    setMessage({
      text: `“${drawing.name}” is now in ${
        place.teamId ? `“${place.name}”` : place.name
      }.`,
    });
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
                  teamId,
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
      case "move": {
        const { target } = modal;
        return (
          <MoveModal
            target={target}
            folders={folders ?? []}
            placeName={placeName}
            otherPlaces={otherPlaces}
            isUnsaved={unsavedIds.includes(target.item.id)}
            onMove={(parentId) =>
              store.move(target.type, target.item.id, parentId)
            }
            onMoveToPlace={async (place) => {
              if (target.type === "drawing") {
                await moveToPlace(target.item, place);
              }
            }}
            onClose={closeModal}
          />
        );
      }
      case "delete":
        return (
          <Modal
            title={`Delete “${modal.target.item.name}”?`}
            confirmLabel="Delete"
            isDanger
            onConfirm={() => trashItem(modal.target)}
            onClose={closeModal}
          >
            <p>
              {modal.target.type === "drawing"
                ? "It's shared. Those who have the link won't be able to open it anymore, not even if you restore it from the trash."
                : "It has shared drawings in it. Those who have their links won't be able to open them anymore, not even if you restore the folder from the trash."}
            </p>
          </Modal>
        );
      case "signOut":
        return (
          <Modal
            title="Sign out and lose changes?"
            confirmLabel="Sign out"
            isDanger
            onConfirm={async () => {
              await accountDrafts.clear();
              await signOutUser();
            }}
            onClose={closeModal}
          >
            <p>
              {pluralize(modal.unsavedCount, "file")} with changes that aren't
              in your account yet. To keep them, cancel, and open each file
              marked “Not saved yet” while you're online.
            </p>
          </Modal>
        );
    }
  };

  const getPlace = (item: Folder | Drawing) =>
    getPath(folders ?? [], getVisibleParentId(folders ?? [], item)).map(
      ({ name }) => name,
    );

  const renderChips = (drawing: Drawing) => {
    const newComments = getNewComments(drawing);
    return (
      <>
        {unsavedIds.includes(drawing.id) && (
          <Chip type="unsaved" icon={saveIcon}>
            Not saved yet
          </Chip>
        )}
        {newComments > 0 && (
          <Chip type="new" icon={messageCircleIcon}>
            {pluralize(newComments, "new comment")}
          </Chip>
        )}
        {drawing.share && (
          <Chip type="shared" icon={LinkIcon}>
            Shared
          </Chip>
        )}
      </>
    );
  };

  const renderTime = ({ updatedAt }: Drawing) => (
    <time dateTime={new Date(updatedAt).toISOString()}>
      {formatTime(updatedAt)}
    </time>
  );

  const renderLatest = () => (
    <section className="accounts-section">
      <h2>Pick up where you left off</h2>
      <ul className="accounts-latest">
        {isLoaded
          ? latestDrawings.slice(0, LATEST_COUNT).map((drawing) => {
              const [folder] = getPlace(drawing).slice(-1);
              return (
                <li
                  key={drawing.id}
                  className={isNewDrawing(drawing.id) ? "accounts-new" : ""}
                >
                  <PageLink href={getEditURL(drawing.id, teamId)}>
                    <Sheet id={drawing.id} />
                    <strong>{drawing.name}</strong>
                    <span className="accounts-latest__detail">
                      <span>
                        {renderTime(drawing)}
                        {folder && ` in ${folder}`}
                      </span>
                      {renderChips(drawing)}
                    </span>
                  </PageLink>
                </li>
              );
            })
          : Array.from({ length: LATEST_COUNT }, (_, index) => (
              <li key={index} aria-hidden="true">
                <span className="accounts-placeholder" />
              </li>
            ))}
      </ul>
    </section>
  );

  const renderItem = (
    target: Item,
    href: string,
    icon: React.ReactNode,
    detail: React.ReactNode,
    isNew: boolean,
  ) => (
    <li
      key={target.item.id}
      className={clsx("accounts-item", { "accounts-new": isNew })}
    >
      <PageLink className="accounts-item__link" href={href}>
        <span className="accounts-item__icon">{icon}</span>
        <span className="accounts-item__name">
          {target.item.name}
          {isSearching && (
            <span className="accounts-item__path">
              {[placeName, ...getPlace(target.item)].join(" / ")}
            </span>
          )}
        </span>
        <span className="accounts-item__detail">{detail}</span>
      </PageLink>
      {canWrite && (
        <ItemMenu
          name={target.item.name}
          onSelect={(type) =>
            type === "delete" ? deleteItem(target) : setModal({ type, target })
          }
        />
      )}
    </li>
  );

  const newDrawingButton = canWrite && (
    <button
      type="button"
      className="accounts-button accounts-button--primary accounts-button--large"
      disabled={!isLoaded || !isOnline || isFull}
      onClick={() => setModal({ type: "newDrawing" })}
    >
      New drawing
    </button>
  );

  const renderEmpty = () => {
    if (isSearching) {
      return (
        <EmptyState
          art={<Sheet id={query} />}
          text={`No file or folder is called “${query}”.`}
        >
          <button
            type="button"
            className="accounts-button"
            onClick={() => {
              setSearch("");
              searchRef.current?.focus();
            }}
          >
            Clear search
          </button>
        </EmptyState>
      );
    }
    return parentId === null ? (
      <EmptyState
        art={<Sheet id={placeName} />}
        text={
          canWrite
            ? "Nothing here yet. Create a drawing to get started."
            : "Nothing here yet. The team's editors can add drawings."
        }
      >
        {newDrawingButton}
      </EmptyState>
    ) : (
      <EmptyState
        art={<FolderIcon count={0} />}
        text={
          canWrite
            ? "This folder is empty. Create a drawing in it, or move one here."
            : "This folder is empty."
        }
      >
        {newDrawingButton}
      </EmptyState>
    );
  };

  const renderRows = () => (
    <ul className="accounts-items">
      {visibleFolders.map((folder) => {
        const count = [...(folders ?? []), ...(drawings ?? [])].filter(
          (item) => getVisibleParentId(folders ?? [], item) === folder.id,
        ).length;
        return renderItem(
          { type: "folder", item: folder },
          getDashboardURL(folder.id, teamId),
          <FolderIcon count={count} />,
          pluralize(count, "item"),
          isNewFolder(folder.id),
        );
      })}
      {visibleDrawings.map((drawing) =>
        renderItem(
          { type: "drawing", item: drawing },
          getEditURL(drawing.id, teamId),
          <DrawingIcon id={drawing.id} />,
          <>
            {renderChips(drawing)}
            {renderTime(drawing)}
          </>,
          isNewDrawing(drawing.id),
        ),
      )}
    </ul>
  );

  const renderSearch = () => (
    <>
      <h1 className="accounts-hidden">Search</h1>
      <div className="accounts-search">
        {searchIcon}
        <input
          ref={searchRef}
          type="search"
          className="accounts-input"
          aria-label="Search all files and folders"
          placeholder={`Search in ${placeName}`}
          autoComplete="off"
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
          value={search ?? ""}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeSearch();
            }
          }}
        />
        <button
          type="button"
          className="accounts-icon-button"
          aria-label="Close search"
          onClick={closeSearch}
        >
          {CloseIcon}
        </button>
      </div>
      {!isSearching ? (
        <p className="accounts-hint">
          Type part of a name. This looks through every folder in {placeName}.
        </p>
      ) : isEmpty ? (
        renderEmpty()
      ) : (
        renderRows()
      )}
    </>
  );

  /** Why there's nothing to show, or `null` if there is. */
  const renderStatus = () => {
    if (error) {
      return (
        <EmptyState
          role="alert"
          art={<Sheet id="oops" />}
          text={
            error.code === "resource-exhausted"
              ? "This site has reached its limit for today. Your drawings are safe and will be back tomorrow."
              : "Couldn't load your drawings. They're safe in your account."
          }
        >
          <button type="button" className="accounts-button" onClick={retry}>
            Try again
          </button>
        </EmptyState>
      );
    }
    if (isLoaded) {
      return null;
    }
    if (!isOnline) {
      return (
        <EmptyState
          role="status"
          art={<Sheet id="offline" />}
          text="You're offline. Your drawings will show up once you're connected."
        />
      );
    }
    return (
      <div className="accounts-loading" role="status">
        <span className="accounts-hidden">Loading your drawings…</span>
        {parentId === null && !isTrash && renderLatest()}
        <section className="accounts-section">
          {parentId === null && !isTrash && <h2>Folders and drawings</h2>}
          <PlaceholderRows count={5} />
        </section>
      </div>
    );
  };

  const renderPlace = () => (
    <>
      <div className="accounts-title">
        <h1>{path[path.length - 1]?.name ?? placeName}</h1>
        {canWrite && (
          <>
            <button
              type="button"
              className="accounts-button accounts-title__second"
              disabled={!isLoaded || !isOnline || isTooDeep}
              onClick={() => setModal({ type: "newFolder" })}
            >
              New folder
            </button>
            {/* else it's below, with the text about it */}
            {!(isLoaded && isEmpty) && newDrawingButton}
          </>
        )}
      </div>
      {team && parentId === null && (
        <TeamBar team={team} teamStore={teamStore} isOnline={isOnline} />
      )}
      {!team && <BrowserDrawingOffer store={store} />}
      {!team && libraryOffer.items && (
        <LibraryOffer
          items={libraryOffer.items}
          onAdd={library.add}
          onClose={libraryOffer.close}
        />
      )}
      {isFolderMissing && (
        <p className="accounts-hint">
          {allFolders?.some(({ id }) => id === folderId)
            ? "That folder is in the trash. Here are your other drawings."
            : "That folder doesn't exist anymore. Here are all your drawings."}
        </p>
      )}
      {isLoaded && !isOnline && (
        <p className="accounts-hint" role="status">
          You're offline. This list may be out of date.
        </p>
      )}
      {canWrite && isFull && (
        <p className="accounts-hint">
          {team ? "The team has" : "You have"} {MAX_DRAWINGS} drawings, which is
          the most {team ? "a team" : "an account"} can have. Delete some to add
          new ones.
        </p>
      )}
      {canWrite && isTooDeep && (
        <p className="accounts-hint">
          Folders can be {MAX_FOLDER_DEPTH} deep, so this one can't have more
          inside.
        </p>
      )}
      {renderStatus() ?? (
        <>
          {hasLatest && renderLatest()}
          {isEmpty ? (
            renderEmpty()
          ) : (
            <section className="accounts-section">
              {hasLatest && <h2>Folders and drawings</h2>}
              {renderRows()}
            </section>
          )}
        </>
      )}
    </>
  );

  const renderTrash = () => (
    <>
      {renderStatus() ?? (
        <Trash
          title={team ? `Trash of “${team.name}”` : "Trash"}
          items={trashedItems}
          folders={allFolders ?? []}
          drawings={allDrawings ?? []}
          unsavedIds={unsavedIds}
          isOnline={isOnline}
          onRestore={restoreItem}
          onDelete={deleteForever}
        />
      )}
    </>
  );

  /** The pages above the one that's open, and that one. */
  const breadcrumbs: { name: string; href?: string }[] =
    search !== null
      ? [{ name: "Search" }]
      : isSettings
      ? [{ name: "Settings" }]
      : [
          ...(team || !isTrash
            ? [{ name: placeName, href: getDashboardURL(null, teamId) }]
            : []),
          ...(isTrash
            ? [{ name: "Trash" }]
            : path.map(({ id, name }) => ({
                name,
                href: getDashboardURL(id, teamId),
              }))),
        ];

  return (
    <div className="accounts-dashboard">
      {menu.isOpen && (
        // Escape and the links in it close it as well
        <div className="accounts-backdrop" onPointerDown={menu.close} />
      )}
      <aside
        ref={menu.menuRef}
        id="accounts-sidebar"
        className={clsx("accounts-sidebar", {
          "accounts-sidebar--open": menu.isOpen,
        })}
        onKeyDown={(event) => {
          if (event.key === "Escape" && menu.isOpen) {
            menu.close();
          }
        }}
        onClick={(event) => {
          // also if it goes to the page that's open already
          if ((event.target as Element).closest("a")) {
            setSearch(null);
            menu.dismiss();
          }
        }}
      >
        <Sidebar
          page={isSettings ? "settings" : isTrash ? "trash" : "drawings"}
          team={team}
          teams={isSharingEnabled ? teams : null}
          isOnline={isOnline}
          onCreateTeam={onCreateTeam}
          folders={sortedFolders.filter(
            (folder) => getVisibleParentId(sortedFolders, folder) === null,
          )}
          openPath={path}
          onSearch={openSearch}
          displayName={displayName}
          email={user.email}
          theme={theme}
          onThemeChange={onThemeChange}
          onSignOut={requestSignOut}
        />
      </aside>

      <div
        ref={panelRef}
        className="accounts-panel"
        tabIndex={-1}
        inert={menu.isOpen}
      >
        <header className="accounts-bar">
          <button
            ref={menu.buttonRef}
            type="button"
            className="accounts-icon-button accounts-bar__small"
            aria-label="Open menu"
            aria-expanded={menu.isOpen}
            aria-controls="accounts-sidebar"
            onClick={menu.open}
          >
            {HamburgerMenuIcon}
          </button>
          <nav className="accounts-path" aria-label="Folder path">
            <ol>
              {breadcrumbs.map(({ name, href }, index) => (
                <li key={href ?? name}>
                  {index < breadcrumbs.length - 1 && href ? (
                    <PageLink href={href}>{name}</PageLink>
                  ) : (
                    <span aria-current="page">{name}</span>
                  )}
                </li>
              ))}
            </ol>
          </nav>
          {team?.role === "owner" && (
            <TeamAvatars team={team} teamStore={teamStore} />
          )}
          <button
            type="button"
            className="accounts-icon-button accounts-bar__small"
            aria-label="Search"
            onClick={openSearch}
          >
            {searchIcon}
          </button>
        </header>

        <main
          className={clsx("accounts-content", {
            "accounts-content--narrow": isSettings || isTrash,
          })}
        >
          {search !== null ? (
            renderSearch()
          ) : isSettings ? (
            <Settings
              // the name arrives a moment after the page
              key={displayName}
              user={user}
              store={accountStore}
              teams={teams ?? []}
              teamStore={teamStore}
              drafts={accountDrafts}
              displayName={displayName}
              onDisplayNameChange={onDisplayNameChange}
              theme={theme}
              onThemeChange={onThemeChange}
              onSignOut={requestSignOut}
            />
          ) : isTrash ? (
            renderTrash()
          ) : (
            renderPlace()
          )}
        </main>
      </div>
      <MessageBar message={message} onClose={() => setMessage(null)} />
      {modal && renderModal(modal)}
    </div>
  );
};
