import { useEffect, useRef, useState } from "react";

import { save as saveIcon } from "@excalidraw/excalidraw/components/icons";

import { DrawingIcon, FolderIcon, pluralize } from "./items";
import { getServerTime } from "./serverTime";
import { getContents, isExpired, TRASH_DAYS } from "./tree";
import { Chip, EmptyState, Modal } from "./ui";

import type { Item } from "./items";
import type { Drawing, Folder } from "./types";

const DAY = 24 * 60 * 60 * 1000;

/** What was put in the trash, the latest first. */
export const getTrashedItems = (
  folders: readonly Folder[],
  drawings: readonly Drawing[],
): Item[] =>
  [
    ...folders.map((item): Item => ({ type: "folder", item })),
    ...drawings.map((item): Item => ({ type: "drawing", item })),
  ]
    .filter(({ item }) => item.trashedAt !== null)
    .sort((a, b) => b.item.trashedAt! - a.item.trashedAt!);

/** Deletes what has been in the trash for long enough. */
export const useTrashCleanup = (
  items: readonly Item[],
  onDelete: (ids: ReadonlySet<string>) => Promise<unknown>,
) => {
  const wasDoneRef = useRef(false);
  const onDeleteRef = useRef(onDelete);
  onDeleteRef.current = onDelete;

  useEffect(() => {
    const getExpired = (now: number) =>
      items.filter(({ item }) => isExpired(item, now));
    if (wasDoneRef.current || !getExpired(Date.now()).length) {
      return;
    }
    wasDoneRef.current = true;
    getServerTime()
      .then(async (now) => {
        const expired = getExpired(now);
        if (expired.length) {
          await onDeleteRef.current(
            new Set(expired.map(({ item }) => item.id)),
          );
        }
      })
      // the next visit tries again
      .catch(console.error);
  }, [items]);
};

const getContentsText = (
  { type, item }: Item,
  folders: readonly Folder[],
  drawings: readonly Drawing[],
) => {
  if (type === "drawing") {
    return "";
  }
  const contents = getContents(folders, drawings, item.id);
  return [
    contents.drawings.length && pluralize(contents.drawings.length, "file"),
    contents.folders.length && pluralize(contents.folders.length, "folder"),
  ]
    .filter(Boolean)
    .join(" and ");
};

const getTimeLeft = (trashedAt: number) => {
  const days = Math.ceil(TRASH_DAYS - (Date.now() - trashedAt) / DAY);
  return days > 0
    ? `${pluralize(Math.min(days, TRASH_DAYS), "day")} left`
    : "About to be deleted";
};

export const Trash = ({
  title,
  items,
  folders,
  drawings,
  unsavedIds,
  isOnline,
  onRestore,
  onDelete,
}: {
  title: string;
  items: readonly Item[];
  folders: readonly Folder[];
  drawings: readonly Drawing[];
  unsavedIds: readonly string[];
  isOnline: boolean;
  onRestore: (item: Item) => void;
  onDelete: (ids: ReadonlySet<string>) => Promise<unknown>;
}) => {
  /** what's about to be deleted, after a question */
  const [deleting, setDeleting] = useState<Item | "all" | null>(null);

  const renderQuestion = (deleting: Item | "all") => {
    const isAll = deleting === "all";
    const contents = isAll ? "" : getContentsText(deleting, folders, drawings);
    return (
      <Modal
        title={
          isAll ? "Empty the trash?" : `Delete “${deleting.item.name}” forever?`
        }
        confirmLabel={isAll ? "Empty trash" : "Delete forever"}
        isDanger
        onConfirm={() =>
          onDelete(
            new Set((isAll ? items : [deleting]).map(({ item }) => item.id)),
          )
        }
        onClose={() => setDeleting(null)}
      >
        <p>
          {isAll && "Everything in it is deleted. "}
          {contents && `Also deletes the ${contents} inside it. `}
          This can't be undone.
        </p>
      </Modal>
    );
  };

  return (
    <>
      <div className="accounts-title">
        <h1>{title}</h1>
        {items.length > 0 && (
          <button
            type="button"
            className="accounts-button"
            disabled={!isOnline}
            onClick={() => setDeleting("all")}
          >
            Empty trash
          </button>
        )}
      </div>
      {items.length ? (
        <p className="accounts-hint">
          Things are deleted for good after {TRASH_DAYS} days. Until then, you
          can restore them.
        </p>
      ) : (
        <EmptyState
          art={<FolderIcon count={0} />}
          text={`Nothing here. Files and folders you delete are kept here for ${TRASH_DAYS} days.`}
        />
      )}
      <ul className="accounts-items">
        {items.map((target) => {
          const { type, item } = target;
          const contents = getContentsText(target, folders, drawings);
          return (
            <li key={item.id} className="accounts-item accounts-item--trashed">
              <span className="accounts-item__icon">
                {type === "folder" ? (
                  <FolderIcon
                    count={
                      Object.values(
                        getContents(folders, drawings, item.id),
                      ).flat().length
                    }
                  />
                ) : (
                  <DrawingIcon id={item.id} />
                )}
              </span>
              <span className="accounts-item__name">
                {item.name}
                {contents && (
                  <span className="accounts-item__path">With {contents}</span>
                )}
              </span>
              <span className="accounts-item__detail">
                {unsavedIds.includes(item.id) && (
                  <Chip type="unsaved" icon={saveIcon}>
                    Not saved yet
                  </Chip>
                )}
                {getTimeLeft(item.trashedAt!)}
              </span>
              <span className="accounts-item__buttons">
                <button
                  type="button"
                  className="accounts-button"
                  aria-label={`Restore ${item.name}`}
                  disabled={!isOnline}
                  onClick={() => onRestore(target)}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className="accounts-button accounts-button--ghost accounts-button--quiet-danger"
                  aria-label={`Delete ${item.name} forever`}
                  disabled={!isOnline}
                  onClick={() => setDeleting(target)}
                >
                  Delete forever
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {deleting && renderQuestion(deleting)}
    </>
  );
};
