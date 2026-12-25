import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { SceneTooLargeError } from "./chunks";
import {
  DrawingMissingError,
  ImageTooLargeError,
  RevisionConflictError,
} from "./store";

import type { Drafts } from "./drafts";
import type { Versions } from "./live/merge";
import type { AccountStore } from "./store";
import type { Drawing, ParentId, SaveStatus } from "./types";

export const SAVE_DELAY = 3_000;
export const MAX_SAVE_DELAY = 15_000;
export const DRAFT_DELAY = 500;
const RETRY_DELAY = 30_000;
/** how soon to look again whether it's our turn to save */
const TURN_DELAY = 500;
/** how often a save is tried on top of what others saved meanwhile */
const MAX_MERGES = 5;
/** no use trying often: the limit is per day */
const LIMIT_RETRY_DELAY = 10 * 60_000;

const NAME_LENGTH = 200;
const COPY_SUFFIX = " (copy from this device)";

export type SerializedScene = {
  json: string;
  imageIds: string[];
  images: BinaryFileData[];
  /** of all its elements, deleted ones included */
  versions: Versions;
  viewBackgroundColor: string | undefined;
};

export type OpenDrawing = {
  id: string;
  name: string;
  parentId: ParentId;
  revision: number;
  previousSaveIds: string[];
  /** images that are in the account already */
  uploadedImageIds: readonly string[];
};

type SaverOptions = {
  drawing: OpenDrawing;
  store: Pick<
    AccountStore,
    "saveScene" | "saveImage" | "createDrawing" | "loadScene"
  >;
  /** `null` if there's no account in this browser to keep them for */
  drafts: Pick<Drafts, "set" | "delete"> | null;
  /** the drawing as it is now */
  serialize: () => SerializedScene;
  onStatus: (status: SaveStatus) => void;
  /** our changes went into a new file, which is the one open from now on */
  onCopied: (copy: {
    id: string;
    name: string;
    reason: "changed" | "deleted";
  }) => void;
  /** `saved` is what's in the account now */
  onSaved?: (saved: SerializedScene, revision: number) => void;
  /**
   * The drawing was changed elsewhere. Returns whether that was merged into
   * the drawing here; if not, our version goes into a new file.
   */
  onConflict?: (latest: { drawing: Drawing; json: string }) => boolean;
  /**
   * Of a shared drawing, one of those who have it open saves it. Whether we
   * save it now, have to wait, or can count on another to do it.
   */
  getTurn?: () => "save" | "wait" | "saved";
  createSaveId?: () => string;
  /** the drawing if it's shared, as its images are kept with it then */
  getImageDrawingId?: () => string | undefined;
  /** between saves, in ms */
  getMinInterval?: () => number;
  isOnline?: () => boolean;
};

const isConnectionError = (error: any) =>
  error?.code === "unavailable" || error?.code === "deadline-exceeded";

const getErrorMessage = (error: any, isKept: boolean) => {
  if (
    error instanceof SceneTooLargeError ||
    error instanceof ImageTooLargeError
  ) {
    return error.message;
  }
  const getReason = () => {
    switch (error?.code) {
      case "resource-exhausted":
        return "Saving is paused: this site has reached its limit for today.";
      case "permission-denied":
      case "unauthenticated":
        return "Couldn't save. Sign in again to keep saving.";
      default:
        return "Couldn't save.";
    }
  };
  return isKept
    ? `${getReason()} Your changes are kept in this browser.`
    : getReason();
};

/**
 * Saves the open drawing to the account a while after each change. Until it's
 * there, changes are also kept as a draft in the browser.
 *
 * If the drawing was changed or deleted elsewhere in the meantime, our version
 * goes into a new file, so that neither is lost. In a shared drawing, the two
 * are merged instead.
 */
export class SceneSaver {
  private drawing: OpenDrawing;
  private uploadedImageIds: Set<string>;
  /** goes up with each change */
  private version = 0;
  private savedVersion = 0;
  private saving: Promise<void> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSavedAt = -Infinity;
  private uploads = new Map<string, Promise<void>>();
  /** when the oldest change that isn't saved was made */
  private unsavedSince: number | null = null;
  /** keeps writes and deletions of the draft in order */
  private draftQueue: Promise<unknown> = Promise.resolve();
  private isDisposed = false;

  constructor(private options: SaverOptions) {
    this.drawing = { ...options.drawing };
    this.uploadedImageIds = new Set(options.drawing.uploadedImageIds);
  }

  hasUnsavedChanges = () => this.version !== this.savedVersion;

  /** Which revision the latest changes build on. */
  getRevision = () => this.drawing.revision;

  /** The editor shows a newer version, that was saved elsewhere. */
  setSaved = (revision: number, imageIds: readonly string[]) => {
    this.drawing.revision = revision;
    this.addUploadedImages(imageIds);
  };

  addUploadedImages = (imageIds: readonly string[]) => {
    for (const id of imageIds) {
      this.uploadedImageIds.add(id);
    }
  };

  setName = (name: string) => {
    this.drawing.name = name;
  };

  change = () => {
    this.version++;
    const now = Date.now();
    this.unsavedSince ??= now;
    this.scheduleSave(
      Math.max(
        0,
        Math.min(SAVE_DELAY, this.unsavedSince + MAX_SAVE_DELAY - now),
        this.lastSavedAt + (this.options.getMinInterval?.() ?? 0) - now,
      ),
    );
    this.draftTimer ??= setTimeout(this.writeDraft, DRAFT_DELAY);
  };

  /**
   * Saves right away. Resolves once saved, or once that has failed. With
   * `force` also if it's another's turn, or if there are no changes.
   */
  flush = async ({ force = false } = {}) => {
    // a save under way may have started before the latest change
    await this.saving;
    if (force) {
      this.version++;
      this.isForced = true;
    }
    if (this.hasUnsavedChanges()) {
      await this.save();
    }
    this.isForced = false;
  };

  private isForced = false;

  isUploaded = (imageId: string) => this.uploadedImageIds.has(imageId);

  uploadImage = (image: BinaryFileData): Promise<void> => {
    if (this.uploadedImageIds.has(image.id)) {
      return Promise.resolve();
    }
    let upload = this.uploads.get(image.id);
    if (!upload) {
      upload = this.options.store
        .saveImage(image, this.options.getImageDrawingId?.())
        .then(() => {
          this.uploadedImageIds.add(image.id);
        })
        .finally(() => this.uploads.delete(image.id));
      this.uploads.set(image.id, upload);
    }
    return upload;
  };

  /** Without unsaved changes it does nothing. */
  retry = () => {
    if (this.hasUnsavedChanges() && !this.saving) {
      this.save();
    }
  };

  dispose = () => {
    if (this.draftTimer) {
      this.writeDraft();
    }
    this.isDisposed = true;
    this.clearSaveTimer();
  };

  private clearSaveTimer() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private scheduleSave(delay: number) {
    this.clearSaveTimer();
    if (!this.isDisposed) {
      this.saveTimer = setTimeout(this.save, delay);
    }
  }

  private setStatus(status: SaveStatus) {
    if (!this.isDisposed) {
      this.options.onStatus(status);
    }
  }

  private queueDraft(update: () => Promise<unknown>) {
    this.draftQueue = this.draftQueue.then(update).catch((error) => {
      // e.g. no storage left. Saving to the account doesn't depend on it.
      console.error(error);
    });
    return this.draftQueue;
  }

  private writeDraft = (): Promise<unknown> => {
    const { drafts } = this.options;
    if (this.draftTimer) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    if (!drafts || !this.hasUnsavedChanges()) {
      return this.draftQueue;
    }
    const { json, imageIds, images } = this.options.serialize();
    const { id, name, parentId, revision, previousSaveIds } = this.drawing;
    const draft = {
      name,
      parentId,
      json,
      imageIds,
      images: images.filter((image) => !this.uploadedImageIds.has(image.id)),
      baseRevision: revision,
      previousSaveIds: [...previousSaveIds],
    };
    return this.queueDraft(() => drafts.set(id, draft));
  };

  private save = () => {
    this.clearSaveTimer();
    this.saving ??= this.runSave().finally(() => {
      this.saving = null;
      if (this.hasUnsavedChanges() && !this.saveTimer) {
        this.scheduleSave(this.nextDelay);
      }
    });
    return this.saving;
  };

  private nextDelay = SAVE_DELAY;

  private async runSave() {
    this.nextDelay = SAVE_DELAY;
    if (!this.hasUnsavedChanges()) {
      return;
    }
    if (!(this.options.isOnline?.() ?? navigator.onLine)) {
      this.nextDelay = RETRY_DELAY;
      this.setStatus({ type: "offline" });
      await this.writeDraft();
      return;
    }

    const turn = this.isForced ? "save" : this.options.getTurn?.() ?? "save";
    if (turn === "wait") {
      this.nextDelay = TURN_DELAY;
      return;
    }
    if (turn === "saved") {
      await this.finishSave(this.version);
      return;
    }

    this.setStatus({ type: "saving" });
    let version: number;
    try {
      version = await this.saveOrCopy();
    } catch (error: any) {
      if (isConnectionError(error)) {
        this.nextDelay = RETRY_DELAY;
        this.setStatus({ type: "offline" });
      } else {
        console.error(error);
        this.nextDelay =
          error?.code === "resource-exhausted"
            ? LIMIT_RETRY_DELAY
            : RETRY_DELAY;
        this.setStatus({
          type: "error",
          message: getErrorMessage(error, !!this.options.drafts),
        });
      }
      return;
    }

    this.drawing.previousSaveIds = [];
    this.lastSavedAt = Date.now();
    await this.finishSave(version);
  }

  private async finishSave(version: number) {
    this.savedVersion = version;
    if (this.hasUnsavedChanges()) {
      this.unsavedSince = Date.now();
      // the draft has to build on the new revision
      await this.writeDraft();
    } else {
      this.unsavedSince = null;
      const { id } = this.drawing;
      await this.queueDraft(async () => {
        if (!this.hasUnsavedChanges()) {
          await this.options.drafts?.delete(id);
        }
      });
      if (!this.hasUnsavedChanges()) {
        this.setStatus({ type: "saved" });
      }
    }
  }

  private async uploadImages(images: readonly BinaryFileData[]) {
    for (const image of images) {
      await this.uploadImage(image);
    }
  }

  /** Returns up to which version of ours the changes are in the account. */
  private async saveOrCopy(): Promise<number> {
    const { store, serialize, onConflict, onSaved, createSaveId } =
      this.options;
    const { id } = this.drawing;
    for (let merges = 0; ; merges++) {
      const { version } = this;
      const saveId = createSaveId?.() ?? crypto.randomUUID();
      const previousSaveIds = [...this.drawing.previousSaveIds];
      // together: the drawing here may get changes from a newer one meanwhile
      const baseRevision = this.drawing.revision;
      const scene = serialize();
      // from here on the save may go through without us hearing about it
      this.drawing.previousSaveIds.push(saveId);
      await this.writeDraft();
      try {
        await this.uploadImages(scene.images);
        this.drawing.revision = await store.saveScene(id, {
          json: scene.json,
          imageIds: scene.imageIds,
          baseRevision,
          saveId,
          previousSaveIds,
        });
        onSaved?.(scene, this.drawing.revision);
        return version;
      } catch (error: any) {
        if (error instanceof DrawingMissingError) {
          await this.saveAsCopy(scene, "deleted");
          return version;
        }
        if (!(error instanceof RevisionConflictError)) {
          throw error;
        }
        const latest = await store.loadScene(id);
        if (latest.json === scene.json) {
          // e.g. the same draft was opened in two tabs
          this.drawing.revision = latest.drawing.revision;
          onSaved?.(scene, this.drawing.revision);
          return version;
        }
        if (!onConflict?.(latest)) {
          await this.saveAsCopy(scene, "changed");
          return version;
        }
        this.setSaved(latest.drawing.revision, latest.drawing.imageIds);
        if (merges === MAX_MERGES) {
          // others keep saving: try again in a while
          throw error;
        }
      }
    }
  }

  private async saveAsCopy(
    { json, imageIds, images }: SerializedScene,
    reason: "changed" | "deleted",
  ) {
    const { store, drafts, onCopied } = this.options;
    const { id, name, parentId } = this.drawing;
    const isDeleted = reason === "deleted";
    // they may have been deleted with it, or be with the other drawing only
    for (const image of images) {
      await store.saveImage(image);
    }
    const baseName = name.endsWith(COPY_SUFFIX)
      ? name.slice(0, -COPY_SUFFIX.length)
      : name;
    const copyName = isDeleted
      ? name
      : baseName.slice(0, NAME_LENGTH - COPY_SUFFIX.length) + COPY_SUFFIX;
    const copyId = await store.createDrawing(copyName, parentId, {
      json,
      imageIds,
    });
    this.drawing = {
      ...this.drawing,
      id: copyId,
      name: copyName,
      revision: 1,
    };
    this.queueDraft(async () => drafts?.delete(id));
    if (!this.isDisposed) {
      onCopied({ id: copyId, name: copyName, reason });
    }
  }
}
