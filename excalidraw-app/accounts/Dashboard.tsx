import { useEffect, useMemo, useRef, useState } from "react";

import { DotsHorizontalIcon } from "@excalidraw/excalidraw/components/icons";

import type { Theme } from "@excalidraw/element/types";

import { isSharingEnabled, WHITEBOARD_URL } from "./config";
import { createCommentStore } from "./comments/commentStore";
import { db, signOutUser } from "./firebaseAccounts";
import { removeLive, setLiveAccess } from "./live/connect";
import { DrawingIcon, FolderIcon, formatTime, pluralize } from "./items";
import { LibraryOffer, useLibraryOffer } from "./LibraryOffer";
import { MoveModal } from "./MoveModal";
import {
  getDashboardURL,
  getEditURL,
  getTrashURL,
  navigate,
  SETTINGS_URL,
} from "./router";
import {
  addBrowserDrawing,
  EMPTY_SCENE,
  getBrowserDrawing,
  setBrowserDrawingOffered,
  wasBrowserDrawingOffered,
} from "./scene";
import { matchesSearch } from "./search";
import { Settings } from "./Settings";
import { createStore } from "./store";
import { moveDrawing } from "./teams/moveDrawing";
import { canWriteIn } from "./teams/teamData";
import { TeamBar, TeamsNav } from "./teams/TeamsUI";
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
  ErrorText,
  getActionErrorMessage,
  Modal,
  NameModal,
  PageLink,
  useAction,
} from "./ui";

import type { Drafts } from "./drafts";
import type { User } from "./firebaseAccounts";
import type { Item } from "./items";
import type { AccountLibrary } from "./library";
import type { MovePlace } from "./MoveModal";
import type { AccountStore } from "./store";
import type { Team } from "./teams/teamData";
import type { TeamStore } from "./teams/teamStore";
import type { Drawing, Folder, ParentId } from "./types";

/** the editor may still be saving as the dashboard opens */
const DRAFTS_REFRESH_DELAY = 2000;
/** how long a message stays */
const MESSAGE_DURATION = 10_000;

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

/** `/` goes to the search box, unless something's being typed. */
const useSearchShortcut = (ref: React.RefObject<HTMLInputElement | null>) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.key === "/" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !target.closest("input, textarea, select, dialog") &&
        ref.current
      ) {
        event.preventDefault();
        ref.current.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ref]);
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
  theme: Theme | "system";
  onThemeChange: (theme: Theme | "system") => void;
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
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const libraryOffer = useLibraryOffer(accountStore.id);

  useSearchShortcut(searchRef);

  const isTrash = isTrashView && canWrite;
  const page = isSettings ? "settings" : isTrash ? "trash" : `in ${folderId}`;
  const [shownPage, setShownPage] = useState(page);
  if (page !== shownPage) {
    // these were for the previous page
    setShownPage(page);
    setSearch("");
    setMessage(null);
  }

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
  const isSearching = search.trim() !== "";
  const isVisible = (item: Folder | Drawing) =>
    isSearching
      ? matchesSearch(item.name, search)
      : getVisibleParentId(folders ?? [], item) === parentId;
  const visibleFolders = (folders ?? [])
    .filter(isVisible)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const visibleDrawings = (drawings ?? [])
    .filter(isVisible)
    .sort((a, b) => b.updatedAt - a.updatedAt);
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

  const renderItem = (
    target: Item,
    href: string,
    icon: React.ReactNode,
    detail: React.ReactNode,
  ) => (
    <li key={target.item.id} className="accounts-item">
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
    if (isTrash) {
      return (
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
      );
    }
    if (!visibleFolders.length && !visibleDrawings.length) {
      return (
        <p className="accounts-empty">
          {isSearching
            ? `No file or folder is called “${search.trim()}”.`
            : parentId === null
            ? canWrite
              ? "Nothing here yet. Create a drawing to get started."
              : "Nothing here yet."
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
            getDashboardURL(folder.id, teamId),
            <FolderIcon />,
            pluralize(count, "item"),
          );
        })}
        {visibleDrawings.map((drawing) =>
          renderItem(
            { type: "drawing", item: drawing },
            getEditURL(drawing.id, teamId),
            <DrawingIcon />,
            unsavedIds.includes(drawing.id) ? (
              <strong>Not saved yet</strong>
            ) : (
              <>
                {getNewComments(drawing) > 0 && (
                  <span className="accounts-item__new">
                    {pluralize(getNewComments(drawing), "new comment")}
                  </span>
                )}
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
            aria-current={isSettings || isTrash || team ? undefined : "page"}
          >
            My drawings
          </PageLink>
          <PageLink
            href={getTrashURL()}
            aria-current={isTrash && !team ? "page" : undefined}
          >
            Trash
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
          <>
            {team && (
              <nav className="accounts-path" aria-label="Folder path">
                <PageLink href={getDashboardURL(null, teamId)}>
                  {team.name}
                </PageLink>
              </nav>
            )}
            {renderItems()}
          </>
        ) : (
          <>
            {isSharingEnabled && teams && (
              <TeamsNav
                teams={teams}
                currentId={teamId}
                isOnline={isOnline}
                onCreate={onCreateTeam}
              />
            )}
            {!team && <BrowserDrawingOffer store={store} />}
            {!team && libraryOffer.items && (
              <LibraryOffer
                items={libraryOffer.items}
                onAdd={library.add}
                onClose={libraryOffer.close}
              />
            )}
            {path.length > 0 && (
              <nav className="accounts-path" aria-label="Folder path">
                <PageLink href={getDashboardURL(null, teamId)}>
                  {placeName}
                </PageLink>
                {path.slice(0, -1).map((folder) => (
                  <PageLink
                    key={folder.id}
                    href={getDashboardURL(folder.id, teamId)}
                  >
                    {folder.name}
                  </PageLink>
                ))}
              </nav>
            )}
            <div className="accounts-title">
              <h1>{path[path.length - 1]?.name ?? placeName}</h1>
              {canWrite && (
                <>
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
                </>
              )}
            </div>
            {team && parentId === null && (
              <TeamBar team={team} teamStore={teamStore} isOnline={isOnline} />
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
                {team ? "The team has" : "You have"} {MAX_DRAWINGS} drawings,
                which is the most {team ? "a team" : "an account"} can have.
                Delete some to add new ones.
              </p>
            )}
            {canWrite && isTooDeep && (
              <p className="accounts-hint">
                Folders can be {MAX_FOLDER_DEPTH} deep, so this one can't have
                more inside.
              </p>
            )}
            {isLoaded && (folders.length > 0 || drawings.length > 0) && (
              <input
                ref={searchRef}
                type="search"
                className="accounts-input accounts-search"
                aria-label="Search all files and folders"
                placeholder="Search all files and folders"
                autoComplete="off"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            )}
            {renderItems()}
          </>
        )}
      </main>
      <MessageBar message={message} onClose={() => setMessage(null)} />
      {modal && renderModal(modal)}
    </div>
  );
};
