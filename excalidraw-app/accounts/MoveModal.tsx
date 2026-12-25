import { useState } from "react";

import { PlaceFullError } from "./teams/moveDrawing";
import {
  canMoveFolder,
  getPath,
  getVisibleParentId,
  MAX_DRAWINGS,
} from "./tree";
import { getActionErrorMessage, Modal } from "./ui";

import type { Item } from "./items";
import type { Folder, ParentId } from "./types";

/** The account, or a team. */
export type MovePlace = { teamId: string | null; name: string };

/** can't be a folder's id */
const PLACE_PREFIX = "place/";

export const MoveModal = ({
  target,
  folders,
  placeName,
  otherPlaces,
  isUnsaved,
  onMove,
  onMoveToPlace,
  onClose,
}: {
  target: Item;
  folders: readonly Folder[];
  /** where it is now */
  placeName: string;
  otherPlaces: readonly MovePlace[];
  /** it has changes that are only in this browser */
  isUnsaved: boolean;
  onMove: (parentId: ParentId) => Promise<unknown>;
  onMoveToPlace: (place: MovePlace) => Promise<unknown>;
  onClose: () => void;
}) => {
  const current = getVisibleParentId(folders, target.item);
  const [value, setValue] = useState(current ?? "");
  const place = value.startsWith(PLACE_PREFIX)
    ? otherPlaces[Number(value.slice(PLACE_PREFIX.length))]
    : null;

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
      canConfirm={value !== (current ?? "") && !(place && isUnsaved)}
      onConfirm={() => (place ? onMoveToPlace(place) : onMove(value || null))}
      onClose={onClose}
      getErrorMessage={(error) =>
        error instanceof PlaceFullError
          ? `“${place?.name}” already has ${MAX_DRAWINGS} drawings, which is the most it can have.`
          : getActionErrorMessage(error)
      }
    >
      <label className="accounts-label" htmlFor="accounts-move-to">
        Move to
      </label>
      <select
        id="accounts-move-to"
        className="accounts-input"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      >
        <option value="">{placeName}</option>
        {options.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
        {target.type === "drawing" && otherPlaces.length > 0 && (
          <optgroup label="Elsewhere">
            {otherPlaces.map(({ teamId, name }, index) => (
              <option key={teamId} value={`${PLACE_PREFIX}${index}`}>
                {name}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {place && (
        <p className="accounts-hint">
          {isUnsaved
            ? "It has changes that aren't saved yet. Open it while you're online, then move it."
            : `${
                place.teamId
                  ? "Everyone in the team will see it, and it will belong to the team."
                  : "Only you will see it, and the team won't have it anymore."
              } Its comments aren't moved, and links to it stop working.`}
        </p>
      )}
    </Modal>
  );
};
