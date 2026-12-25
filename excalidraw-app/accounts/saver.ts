import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { SceneTooLargeError } from "./chunks";
import {
  DrawingMissingError,
  ImageTooLargeError,
  RevisionConflictError,
} from "./store";

import type { Drafts } from "./drafts";
import type { AccountStore } from "./store";
import type { ParentId, SaveStatus } from "./types";

export const SAVE_DELAY = 3_000;
export const MAX_SAVE_DELAY = 15_000;
export const DRAFT_DELAY = 500;
const RETRY_DELAY = 30_000;
/** no use trying often: the limit is per day */
const LIMIT_RETRY_DELAY = 10 * 60_000;

const NAME_LENGTH = 200;
const COPY_SUFFIX = " (copy from this device)";

export type SerializedScene = {
  json: string;
  imageIds: string[];
  images: BinaryFileData[];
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
  drafts: Pick<Drafts, "set" | "delete">;
  /** the drawing as it is now */
  serialize: () => SerializedScene;
  onStatus: (status: SaveStatus) => void;
  /** our changes went into a new file, which is the one open from now on */
  onCopied: (copy: {
    id: string;
    name: string;
    reason: "changed" | "deleted";
  }) => void;
  isOnline?: () => boolean;
};

const isConnectionError = (error: any) =>
  error?.code === "unavailable" || error?.code === "deadline-exceeded";

const getErrorMessage = (error: any) => {
  if (
    error instanceof SceneTooLargeError ||
    error instanceof ImageTooLargeError
  ) {
    return error.message;
  }
  switch (error?.code) {
    case "resource-exhausted":
      return "Saving is paused: this site has reached its limit for today. Your changes are kept in this browser.";
    case "permission-denied":
    case "unauthenticated":
      return "Couldn't save. Sign in again to keep saving. Your changes are kept in this browser.";
    default:
      return "Couldn't save. Your changes are kept in this browser.";
  }
};

/**
 * Saves the open drawing to the account a while after each change. Until it's
 * there, changes are also kept as a draft in the browser.
 *
 * If the drawing was changed or deleted elsewhere in the meantime, our version
 * goes into a new file, so that neither is lost.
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
      ),
    );
    this.draftTimer ??= setTimeout(this.writeDraft, DRAFT_DELAY);
  };

  /** Saves right away. Resolves once saved, or once that has failed. */
  flush = async () => {
    // a save under way may have started before the latest change
    await this.saving;
    if (this.hasUnsavedChanges()) {
      await this.save();
    }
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

  private writeDraft = () => {
    if (this.draftTimer) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    if (!this.hasUnsavedChanges()) {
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
    return this.queueDraft(() => this.options.drafts.set(id, draft));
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

    this.setStatus({ type: "saving" });
    const version = this.version;
    const saveId = crypto.randomUUID();
    const previousSaveIds = [...this.drawing.previousSaveIds];
    // from here on the save may go through without us hearing about it
    this.drawing.previousSaveIds.push(saveId);
    const scene = this.options.serialize();

    try {
      await this.writeDraft();
      await this.uploadImages(scene.images);
      this.drawing.revision = await this.saveOrCopy(
        scene,
        saveId,
        previousSaveIds,
      );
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
        this.setStatus({ type: "error", message: getErrorMessage(error) });
      }
      return;
    }

    this.drawing.previousSaveIds = [];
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
          await this.options.drafts.delete(id);
        }
      });
      if (!this.hasUnsavedChanges()) {
        this.setStatus({ type: "saved" });
      }
    }
  }

  private async uploadImages(images: readonly BinaryFileData[]) {
    for (const image of images) {
      if (!this.uploadedImageIds.has(image.id)) {
        await this.options.store.saveImage(image);
        this.uploadedImageIds.add(image.id);
      }
    }
  }

  /** Returns the revision that's in the account now. */
  private async saveOrCopy(
    { json, imageIds }: SerializedScene,
    saveId: string,
    previousSaveIds: string[],
  ): Promise<number> {
    const { store, drafts, onCopied } = this.options;
    const { id, name, parentId, revision } = this.drawing;
    try {
      return await store.saveScene(id, {
        json,
        imageIds,
        baseRevision: revision,
        saveId,
        previousSaveIds,
      });
    } catch (error: any) {
      const isDeleted = error instanceof DrawingMissingError;
      if (!isDeleted && !(error instanceof RevisionConflictError)) {
        throw error;
      }
      if (!isDeleted) {
        const latest = await store.loadScene(id);
        if (latest.json === json) {
          // e.g. the same draft was opened in two tabs
          return latest.drawing.revision;
        }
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
      this.drawing = { ...this.drawing, id: copyId, name: copyName };
      this.queueDraft(() => drafts.delete(id));
      if (!this.isDisposed) {
        onCopied({
          id: copyId,
          name: copyName,
          reason: isDeleted ? "deleted" : "changed",
        });
      }
      return 1;
    }
  }
}
