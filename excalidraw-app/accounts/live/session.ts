/**
 * Keeps the open drawing in step with others who have it open.
 *
 * Changes go to a list that everyone in the drawing gets, of elements that
 * aren't in the saved drawing yet. One of those who can edit saves the drawing
 * for all, and then takes what it saved off the list. So whoever joins has
 * everything with the saved drawing and the list, and nothing is lost if all
 * leave before it's saved.
 */
import {
  bumpVersion,
  isInvisiblySmallElement,
  newElementWith,
} from "@excalidraw/element";
import { arrayToMap, randomInteger } from "@excalidraw/common";
import {
  COLLAB_UPDATE_INTERVAL,
  PointerBatcher,
} from "@excalidraw/excalidraw/pointerBatcher";

import type {
  ExcalidrawElement,
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type { PointerBatch } from "@excalidraw/excalidraw/pointerBatcher";
import type { CollaboratorPointerUpdate } from "@excalidraw/excalidraw/remoteCursors";
import type {
  AppState,
  Collaborator,
  CollaboratorPointer,
  SocketId,
} from "@excalidraw/excalidraw/types";

import {
  getVersions,
  isBeingEdited,
  isNewerVersion,
  isSameVersion,
  mergeElements,
  mergeSaved,
} from "./merge";

import type { SerializedScene } from "../saver";
import type {
  LiveChannel,
  LiveEntry,
  LiveHandlers,
  LiveMember,
} from "./channel";
import type { ElementVersion, Versions } from "./merge";

/** Marks saves whose changes everyone connected got live. */
export const LIVE_SAVE_ID_PREFIX = "live:";

export const MIN_SAVE_INTERVAL = 10_000;
/** if nothing on the list was saved for so long, someone else saves */
export const TAKE_OVER_DELAY = 30_000;
const MIN_SEND_INTERVAL = COLLAB_UPDATE_INTERVAL;
/** what the editor changes once a frame leaves with the change, not before */
const SEND_EARLY = 4;
const SEND_LATE = 8;
const MAX_SEND_INTERVAL = 1000;
/** large changes are sent less often */
const SENT_CHARACTERS_PER_MS = 100;
/** how soon to try again with what couldn't be sent */
const HELD_RETRY_DELAY = 5000;
const RECEIVE_DELAY = 16;
const MAX_WAIT_FOR_ANSWER = 5000;
const SETTLE_TIMEOUT = 2000;
/** what database.rules.json allows */
const MAX_ENTRY_LENGTH = 1_000_000;
const MAX_POINTER_LENGTH = 5000;
const MAX_SELECTED = 50;
/** more only pile up if the browser was busy */
const MAX_SAMPLES = 50;

/** can't be an element's key, see `getKey` */
const BACKGROUND_KEY = "%background";

type MemberPointer = {
  update: CollaboratorPointerUpdate;
  selectedIds: string[];
};

type LiveScene = {
  /** deleted ones included */
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
};

type LiveSessionOptions = {
  openChannel: (handlers: LiveHandlers) => LiveChannel;
  canEdit: boolean;
  /** what's saved, as far as we know */
  saved: { versions: Versions; viewBackgroundColor: string | undefined };
  /** the drawing as it is now */
  getScene: () => LiveScene;
  /** `animate` those that a member, if it's known which, just changed */
  applyElements: (
    elements: OrderedExcalidrawElement[],
    animate?: true | { collaboratorId: SocketId },
  ) => void;
  applyBackground: (color: string) => void;
  isImageUploaded: (id: FileId) => boolean;
  /** fails if it can't be uploaded (yet) */
  uploadImage: (id: FileId) => Promise<void>;
  /** others use these images, and have uploaded them */
  onImages: (ids: FileId[]) => void;
  /** there's something on the list that we should save */
  onSaveNeeded: () => void;
  /**
   * Connected again, or for the first time: merges the saved drawing if it
   * was changed meanwhile, see `mergeLatest`. Until then nothing is sent.
   */
  onConnected: () => Promise<void>;
  onDisconnected: () => void;
  /** who's there and what they selected, but not where their pointers are */
  onCollaborators: (collaborators: Map<SocketId, Collaborator>) => void;
  onPointer: (id: SocketId, update: CollaboratorPointerUpdate) => void;
};

/** Element ids can have characters that aren't allowed in a key. */
export const getKey = (id: string) =>
  encodeURIComponent(id).replace(/\./g, "%2E");

const isEntryNewer = (entry: LiveEntry, version: ElementVersion) =>
  isNewerVersion(
    { version: entry.version, versionNonce: entry.nonce },
    version,
  );

const parseElement = (
  key: string,
  { version, nonce, json }: LiveEntry,
): ExcalidrawElement | null => {
  try {
    const element = JSON.parse(json);
    return typeof element.id === "string" &&
      getKey(element.id) === key &&
      element.version === version &&
      element.versionNonce === nonce
      ? element
      : null;
  } catch {
    return null;
  }
};

const isPoint = (value: any): value is { x: number; y: number } =>
  Number.isFinite(value?.x) && Number.isFinite(value?.y);

/** Anyone with the link can write one, so nothing about it is certain. */
const parsePointer = (json: string): MemberPointer | null => {
  try {
    const value = JSON.parse(json);
    if (!isPoint(value)) {
      return null;
    }
    const { x, y } = value;
    const {
      tool,
      button,
      selected,
      samples,
      withScene,
      selectionBoxOrigin,
      lassoOrigin,
    } = value as Record<string, any>;
    return {
      update: {
        pointer: {
          x,
          y,
          tool: tool === "laser" ? "laser" : "pointer",
          ...(isPoint(selectionBoxOrigin) && { selectionBoxOrigin }),
          ...(isPoint(lassoOrigin) && { lassoOrigin }),
        },
        button: button === "down" ? "down" : "up",
        // tabs that were opened before there were samples send none
        samples: (Array.isArray(samples) ? samples : [])
          .slice(-MAX_SAMPLES)
          .filter(
            (sample) =>
              Array.isArray(sample) &&
              sample.length === 3 &&
              sample.every(Number.isFinite),
          )
          .map(([t, x, y]) => ({ t, x, y })),
        withScene: withScene === true,
      },
      selectedIds: (Array.isArray(selected) ? selected : [])
        .slice(0, MAX_SELECTED)
        .map(String),
    };
  } catch {
    return null;
  }
};

/** The owner if there, else whoever was there first. */
export const pickSaver = (
  members: readonly LiveMember[],
): LiveMember | undefined =>
  members
    .filter(({ canEdit }) => canEdit)
    .sort(
      (a, b) =>
        Number(b.isOwner) - Number(a.isOwner) ||
        a.joinedAt - b.joinedAt ||
        (a.id < b.id ? -1 : 1),
    )[0];

export class LiveSession {
  private channel: LiveChannel;
  private readonly canEdit: boolean;
  private connection = 0;
  private hasConnection = false;
  /** also has what was saved while there was no connection */
  private isReady = false;
  private isClosed = false;
  /** to notice elements that are gone without having been deleted */
  private previous: ReadonlyMap<string, OrderedExcalidrawElement>;
  /** what our latest save had, by key */
  private saved = new Map<string, ElementVersion>();

  /** what the saved drawing has */
  private base: Versions;
  private baseBackground: string | undefined;
  /** what others have, or get from the list or the saved drawing */
  private known: Versions;
  private background: { value: string; version: number; nonce: number } | null =
    null;
  /** the editor shows a new background only after a moment */
  private awaitedBackground: string | null = null;

  /** the list, by key */
  private entries = new Map<string, LiveEntry>();
  /** entries that make no sense */
  private invalidKeys = new Set<string>();
  /** element ids of what's still to be sent, by key */
  private unsent = new Map<string, string>();
  /** those of them that can't be sent now, e.g. as an image isn't uploaded */
  private held = new Set<string>();
  /** how many writes are under way, by key */
  private unanswered = new Map<string, number>();
  private waitingSince: number | null = null;
  /** see `Merged` */
  private leftOut: Versions = new Map();
  private received = new Set<string>();

  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  /** whether the timer is only for what else comes at the same time */
  private isSendDue = false;
  private sendInterval = MIN_SEND_INTERVAL;
  private lastSentAt = 0;
  private receiveTimer: ReturnType<typeof setTimeout> | null = null;
  private takeOverTimer: ReturnType<typeof setTimeout> | null = null;
  private hasTakenOver = false;

  private members: LiveMember[] = [];
  /** those that `onCollaborators` was told about */
  private shownMembers = new Set<string>();
  /** the latest of each */
  private pointers = new Map<string, MemberPointer>();
  /** they belong to changes that are about to be shown, see `onPointer` */
  private receivedPointers: [string, CollaboratorPointerUpdate][] = [];
  private pointerBatcher = new PointerBatcher((batch) =>
    this.sendPointer(batch),
  );

  constructor(private options: LiveSessionOptions) {
    this.canEdit = options.canEdit;
    this.base = new Map(options.saved.versions);
    this.baseBackground = options.saved.viewBackgroundColor;
    this.known = new Map(options.saved.versions);
    this.previous = arrayToMap(options.getScene().elements);
    this.channel = options.openChannel({
      onConnection: this.onConnection,
      onEntry: this.onEntry,
      onEntryRemoved: this.onEntryRemoved,
      onMembers: this.onMembers,
      onPointer: this.onPointer,
    });
  }

  close = () => {
    this.isClosed = true;
    for (const timer of [
      this.sendTimer,
      this.receiveTimer,
      this.takeOverTimer,
    ]) {
      clearTimeout(timer ?? undefined);
    }
    // what was drawn just before leaving
    this.send();
    this.pointerBatcher.reset();
    this.channel.close();
  };

  setName = (name: string) =>
    this.channel.setMember({ name, canEdit: this.canEdit });

  pause = () => this.channel.pause();

  resume = () => this.channel.resume();

  // --- saving ----------------------------------------------------------------

  /** From then on, saves by others that are live have nothing new for us. */
  isCaughtUp = () => this.hasConnection && this.isReady;

  getSaved = () => ({
    versions: this.base,
    viewBackgroundColor: this.baseBackground,
  });

  /** Whether others get our changes live, so needn't load what we save. */
  isLive = () => this.hasConnection && this.isReady && !this.held.size;

  /** Whether our changes are all on the list, so that closing loses nothing. */
  isListed = () => this.isLive() && !this.unsent.size && !this.unanswered.size;

  /** Whether another one saves them. */
  private isHandedOver = () =>
    this.isListed() && !!this.getSaver() && !this.isSaver();

  getTurn = (): "save" | "wait" | "saved" => {
    if (!this.canEdit) {
      return "saved";
    }
    if (!this.isLive()) {
      return "save";
    }
    if (this.isClosed) {
      return this.isHandedOver() ? "saved" : "save";
    }
    if (this.unsent.size || this.unanswered.size) {
      this.waitingSince ??= Date.now();
      return Date.now() - this.waitingSince < MAX_WAIT_FOR_ANSWER
        ? "wait"
        : "save";
    }
    this.waitingSince = null;
    return this.isHandedOver() && !this.hasTakenOver ? "saved" : "save";
  };

  /** Resolves once our changes are on the list, or that takes too long. */
  settle = async () => {
    this.send();
    const start = Date.now();
    while (
      this.isLive() &&
      (this.unsent.size || this.unanswered.size) &&
      Date.now() - start < SETTLE_TIMEOUT
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  private getSaver = () => pickSaver(this.members);

  private isSaver = () => this.getSaver()?.id === this.channel.memberId;

  /** Takes what's in the saved drawing now off the list. */
  onSaved = ({ versions, viewBackgroundColor }: SerializedScene) => {
    this.base = new Map(
      [...versions].filter(([, { isDeleted }]) => !isDeleted),
    );
    this.baseBackground = viewBackgroundColor;
    this.saved = new Map(
      [...versions].map(([id, version]) => [getKey(id), version]),
    );
    if (!this.hasConnection) {
      return;
    }
    if (this.unsent.size) {
      // images are uploaded now
      this.scheduleSend();
    }
    for (const [key, entry] of this.entries) {
      let isCovered: ((entry: LiveEntry) => boolean) | null = null;
      if (this.invalidKeys.has(key)) {
        isCovered = ({ json }) => json === entry.json;
      } else if (key === BACKGROUND_KEY) {
        isCovered = ({ json }) => json === JSON.stringify(viewBackgroundColor);
      } else {
        const version = this.saved.get(key);
        if (version) {
          isCovered = (entry) => !isEntryNewer(entry, version);
        }
      }
      if (isCovered?.(entry)) {
        // if it fails, it's taken off after the next save
        this.channel.removeEntry(key, isCovered).catch(() => {});
      }
    }
  };

  /**
   * Merges the drawing as it was saved elsewhere. Returns whether there's
   * something here that isn't in it.
   */
  mergeLatest = (saved: {
    elements: readonly ExcalidrawElement[];
    viewBackgroundColor: string | undefined;
  }): boolean => {
    const { elements, appState } = this.options.getScene();
    const merged = mergeSaved(elements, saved.elements, this.base, appState);
    this.addLeftOut(merged.leftOut);
    this.base = getVersions(saved.elements);
    // others load it as well
    for (const element of merged.elements) {
      const savedVersion = this.base.get(element.id);
      if (savedVersion && isSameVersion(savedVersion, element)) {
        this.known.set(element.id, savedVersion);
      }
    }
    this.apply(merged.elements);

    const background = appState.viewBackgroundColor;
    let hasUnsaved = merged.hasUnsaved;
    if (
      saved.viewBackgroundColor &&
      saved.viewBackgroundColor !== background &&
      this.awaitedBackground === null
    ) {
      if (background === this.baseBackground) {
        this.setBackground(saved.viewBackgroundColor);
      } else {
        hasUnsaved = true;
      }
    }
    this.baseBackground = saved.viewBackgroundColor;
    return hasUnsaved;
  };

  /**
   * What's here builds on this saved version, e.g. as it's from a draft: what
   * isn't here anymore was deleted here.
   */
  buildOn = (saved: {
    elements: readonly OrderedExcalidrawElement[];
    viewBackgroundColor: string | undefined;
  }) => {
    this.base = getVersions(saved.elements);
    this.baseBackground = saved.viewBackgroundColor;
    this.known = new Map(this.base);
    this.previous = arrayToMap(saved.elements);
    this.syncLocal(this.options.getScene());
  };

  private apply(
    elements: OrderedExcalidrawElement[],
    animate?: true | { collaboratorId: SocketId },
  ) {
    this.previous = arrayToMap(elements);
    this.options.applyElements(elements, animate);
  }

  private setBackground(value: string) {
    this.awaitedBackground = value;
    if (this.background) {
      this.background.value = value;
    }
    this.options.applyBackground(value);
  }

  /** Whether there's something on the list that we haven't saved. */
  private hasUnsavedEntries = () =>
    [...this.entries].some(([key, entry]) => {
      if (this.invalidKeys.has(key)) {
        return false;
      }
      if (key === BACKGROUND_KEY) {
        return entry.json !== JSON.stringify(this.baseBackground);
      }
      const version = this.saved.get(key);
      return !version || isEntryNewer(entry, version);
    });

  private checkSaving() {
    if (!this.entries.size) {
      this.hasTakenOver = false;
      clearTimeout(this.takeOverTimer ?? undefined);
      this.takeOverTimer = null;
      return;
    }
    if (!this.isReady || !this.canEdit || this.isClosed) {
      return;
    }
    if (this.isSaver()) {
      if (this.hasUnsavedEntries()) {
        this.options.onSaveNeeded();
      }
    } else if (!this.takeOverTimer) {
      this.takeOverTimer = setTimeout(() => {
        this.takeOverTimer = null;
        if (this.entries.size) {
          this.hasTakenOver = true;
          this.options.onSaveNeeded();
          this.checkSaving();
        }
      }, TAKE_OVER_DELAY);
    }
  }

  // --- sending ---------------------------------------------------------------

  /** Call after each change in the editor. */
  syncLocal = ({ elements, appState }: LiveScene) => {
    if (!this.canEdit || this.isClosed) {
      return;
    }
    // e.g. after opening a file, which replaces all of them. For others they
    // have to be deleted.
    const ids = new Set(elements.map(({ id }) => id));
    const missing = [...this.previous.values()].filter(
      ({ id, isDeleted }) => !isDeleted && !ids.has(id) && this.known.has(id),
    );
    if (missing.length) {
      this.apply([
        ...elements,
        ...missing.map((element) =>
          newElementWith(element, { isDeleted: true }),
        ),
      ] as OrderedExcalidrawElement[]);
      // which has the editor tell about the change
      return;
    }
    this.previous = arrayToMap(elements);

    for (const element of elements) {
      const { id } = element;
      const known = this.known.get(id);
      const leftOut = this.leftOut.get(id);
      if (leftOut) {
        if (isBeingEdited(id, appState)) {
          continue;
        }
        this.leftOut.delete(id);
        if (!isNewerVersion(element, leftOut)) {
          bumpVersion(element, leftOut.version);
        }
      }
      if (
        known
          ? isNewerVersion(element, known)
          : // others never saw it
            !element.isDeleted && !isInvisiblySmallElement(element)
      ) {
        this.queueToSend(id);
      }
    }

    const background = appState.viewBackgroundColor;
    if (this.awaitedBackground !== null) {
      if (background === this.awaitedBackground) {
        this.awaitedBackground = null;
      }
    } else if (background !== (this.background?.value ?? this.baseBackground)) {
      this.background = {
        value: background,
        version: Math.max(Date.now(), (this.background?.version ?? 0) + 1),
        nonce: randomInteger(),
      };
      this.unsent.set(BACKGROUND_KEY, "");
      this.scheduleSend();
    }

    if (this.held.size && Date.now() - this.lastSentAt > HELD_RETRY_DELAY) {
      this.scheduleSend();
    }
  };

  private queueToSend(id: string) {
    try {
      this.unsent.set(getKey(id), id);
      this.scheduleSend();
    } catch (error) {
      // not an id the editor makes. It's there once the drawing is saved.
      console.error(error);
    }
  }

  private scheduleSend() {
    if (!this.isReady || this.isClosed) {
      return;
    }
    const wait = this.lastSentAt + this.sendInterval - Date.now();
    const isDue = wait <= SEND_EARLY;
    if (isDue && !this.isSendDue) {
      clearTimeout(this.sendTimer ?? undefined);
      this.sendTimer = null;
    }
    this.isSendDue = isDue;
    // even if it's due, there may be more to come of the same change
    this.sendTimer ??= setTimeout(
      () => {
        this.sendTimer = null;
        this.isSendDue = false;
        this.send();
      },
      isDue ? 0 : wait + SEND_LATE,
    );
  }

  private send() {
    if (!this.canEdit || !this.isReady || !this.unsent.size) {
      return;
    }
    this.lastSentAt = Date.now();
    // first, so that others show it together with what it moves
    this.pointerBatcher.flush();
    const elements = arrayToMap(this.options.getScene().elements);
    this.held.clear();
    let sentCharacters = 0;
    for (const [key, id] of [...this.unsent]) {
      if (key === BACKGROUND_KEY) {
        const { value, version, nonce } = this.background!;
        this.unsent.delete(key);
        this.write(key, id, { version, nonce, json: JSON.stringify(value) });
        continue;
      }
      const element = elements.get(id);
      if (!element) {
        this.unsent.delete(key);
        continue;
      }
      if (element.type === "image" && element.fileId && !element.isDeleted) {
        const { fileId } = element;
        if (!this.options.isImageUploaded(fileId)) {
          this.held.add(key);
          this.options.uploadImage(fileId).then(
            () => this.scheduleSend(),
            // the saver tries as well, and tells if it fails
            () => {},
          );
          continue;
        }
      }
      const json = JSON.stringify(element);
      if (json.length > MAX_ENTRY_LENGTH) {
        // it's there once the drawing is saved
        this.held.add(key);
        continue;
      }
      this.unsent.delete(key);
      const { version, versionNonce, isDeleted } = element;
      this.known.set(id, { version, versionNonce, isDeleted });
      this.write(key, id, { version, nonce: versionNonce, json });
      sentCharacters += json.length;
    }
    this.sendInterval = Math.min(
      MAX_SEND_INTERVAL,
      // small ones keep pace with the pointer, see `PointerBatcher.flush`
      Math.max(MIN_SEND_INTERVAL, sentCharacters / SENT_CHARACTERS_PER_MS),
    );
  }

  private write(key: string, id: string, entry: LiveEntry) {
    this.unanswered.set(key, (this.unanswered.get(key) ?? 0) + 1);
    this.channel
      .setEntry(key, entry)
      .catch(() => {
        const current = this.entries.get(key);
        if (
          current &&
          isNewerVersion(
            { version: current.version, versionNonce: current.nonce },
            { version: entry.version, versionNonce: entry.nonce },
          )
        ) {
          // it wins over ours
          this.receive(key);
        } else {
          // others don't have it, so they have to load what we save
          this.unsent.set(key, id);
          this.held.add(key);
        }
      })
      .finally(() => {
        const count = this.unanswered.get(key)! - 1;
        if (count) {
          this.unanswered.set(key, count);
        } else {
          this.unanswered.delete(key);
        }
      });
  }

  // --- receiving -------------------------------------------------------------

  private onConnection = (isConnected: boolean) => {
    const connection = ++this.connection;
    this.hasConnection = isConnected;
    this.isReady = false;
    this.waitingSince = null;
    if (!isConnected) {
      this.members = [];
      this.pointers.clear();
      this.receivedPointers = [];
      this.pointerBatcher.reset();
      this.updateCollaborators();
      this.options.onDisconnected();
      return;
    }
    this.options
      .onConnected()
      // then it's merged with the next version that's saved
      .catch((error) => console.error(error))
      .then(() => {
        if (connection === this.connection && !this.isClosed) {
          this.isReady = true;
          this.syncLocal(this.options.getScene());
          this.scheduleSend();
          this.checkSaving();
        }
      });
  };

  private onEntry = (key: string, entry: LiveEntry) => {
    this.entries.set(key, entry);
    this.invalidKeys.delete(key);
    this.receive(key);
  };

  private onEntryRemoved = (key: string, entry: LiveEntry) => {
    if (this.received.has(key)) {
      // timers can be slow in a tab in the background
      this.applyReceived();
    }
    this.entries.delete(key);
    this.invalidKeys.delete(key);
    // Else it may be our own that was refused. If not, it was saved.
    if (!this.unanswered.has(key) && key !== BACKGROUND_KEY) {
      const element = parseElement(key, entry);
      if (element?.isDeleted) {
        this.base.delete(element.id);
      } else if (element) {
        this.base.set(element.id, getVersions([element]).get(element.id)!);
      }
    }
    // someone is saving
    clearTimeout(this.takeOverTimer ?? undefined);
    this.takeOverTimer = null;
    this.checkSaving();
  };

  /** Several usually arrive at once. */
  private receive(key: string) {
    this.received.add(key);
    this.scheduleReceive();
  }

  private scheduleReceive() {
    this.receiveTimer ??= setTimeout(() => {
      this.receiveTimer = null;
      this.applyReceived();
      this.checkSaving();
    }, RECEIVE_DELAY);
  }

  private addLeftOut(leftOut: Versions) {
    for (const [id, version] of leftOut) {
      this.leftOut.set(id, version);
    }
  }

  private applyReceived() {
    const pointers = this.receivedPointers;
    this.receivedPointers = [];
    for (const [memberId, update] of pointers) {
      this.showPointer(memberId, update);
    }
    const changedBy = new Set(
      pointers
        .filter(([, { withScene }]) => withScene)
        .map(([memberId]) => memberId),
    );
    const elements: ExcalidrawElement[] = [];
    for (const key of this.received) {
      const entry = this.entries.get(key);
      if (!entry) {
        continue;
      }
      if (key === BACKGROUND_KEY) {
        this.receiveBackground(entry);
        continue;
      }
      const element = parseElement(key, entry);
      if (!element) {
        this.invalidKeys.add(key);
      } else if (!isSameVersion(this.known.get(element.id), element)) {
        elements.push(element);
      }
    }
    this.received.clear();
    if (!elements.length) {
      return;
    }

    const scene = this.options.getScene();
    const merged = mergeElements(scene.elements, elements, scene.appState);
    this.addLeftOut(merged.leftOut);
    const mergedById = new Map(
      merged.elements.map((element) => [element.id, element]),
    );
    const imageIds: FileId[] = [];
    for (const element of elements) {
      const mergedElement = mergedById.get(element.id);
      if (!mergedElement) {
        this.invalidKeys.add(getKey(element.id));
      } else if (isSameVersion(mergedElement, element)) {
        this.known.set(
          element.id,
          getVersions([element]).get(element.id) as ElementVersion,
        );
        if (element.type === "image" && element.fileId) {
          imageIds.push(element.fileId);
        }
      } else if (
        this.canEdit &&
        this.isSaver() &&
        !merged.leftOut.has(element.id) &&
        !this.unanswered.has(getKey(element.id))
      ) {
        // From someone who doesn't know that it was changed since, or deleted.
        // The newer one isn't on the list, so they have to get it from us.
        this.queueToSend(element.id);
      }
    }
    if (imageIds.length) {
      this.options.onImages(imageIds);
    }
    const [collaboratorId] = changedBy;
    this.apply(
      merged.elements,
      changedBy.size === 1
        ? { collaboratorId: collaboratorId as SocketId }
        : true,
    );
  }

  private receiveBackground({ version, nonce, json }: LiveEntry) {
    if (this.background && version <= this.background.version) {
      return;
    }
    try {
      const value = JSON.parse(json);
      if (typeof value === "string" && value.length <= 100) {
        this.background = { value, version, nonce };
        this.setBackground(value);
        return;
      }
    } catch {
      // below
    }
    this.invalidKeys.add(BACKGROUND_KEY);
  }

  // --- who's there -----------------------------------------------------------

  private onMembers = (members: LiveMember[]) => {
    this.members = members;
    this.updateCollaborators();
    this.checkSaving();
  };

  private onPointer = (memberId: string, json: string | null) => {
    if (memberId === this.channel?.memberId) {
      return;
    }
    if (json === null) {
      this.pointers.delete(memberId);
      return;
    }
    const pointer = parsePointer(json);
    if (!pointer) {
      return;
    }
    const previous = this.pointers.get(memberId);
    this.pointers.set(memberId, pointer);
    if (!this.shownMembers.has(memberId)) {
      // it's shown once they are
      return;
    }
    if ((previous?.selectedIds ?? []).join() !== pointer.selectedIds.join()) {
      this.updateCollaborators();
    }
    if (
      pointer.update.withScene ||
      this.receivedPointers.some(([id]) => id === memberId)
    ) {
      // What it moves comes right behind, and is shown a moment later: with
      // that, the pointer stays on it.
      this.receivedPointers.push([memberId, pointer.update]);
      this.scheduleReceive();
    } else {
      this.showPointer(memberId, pointer.update);
    }
  };

  private showPointer(memberId: string, update: CollaboratorPointerUpdate) {
    if (!this.isClosed && this.shownMembers.has(memberId)) {
      this.options.onPointer(memberId as SocketId, update);
    }
  }

  private updateCollaborators() {
    if (this.isClosed) {
      return;
    }
    const others = this.members.filter(
      ({ id }) => id !== this.channel.memberId,
    );
    this.options.onCollaborators(
      new Map(
        others.map(({ id, name }) => [
          id as SocketId,
          {
            id,
            username: name,
            selectedElementIds: Object.fromEntries(
              (this.pointers.get(id)?.selectedIds ?? []).map((selected) => [
                selected,
                true as const,
              ]),
            ),
          },
        ]),
      ),
    );
    const previous = this.shownMembers;
    this.shownMembers = new Set(others.map(({ id }) => id));
    for (const id of this.shownMembers) {
      const pointer = this.pointers.get(id);
      if (pointer && !previous.has(id)) {
        this.showPointer(id, pointer.update);
      }
    }
  }

  /** Call with each move, in scene coordinates. */
  setPointer = (pointer: CollaboratorPointer, button: "up" | "down") => {
    if (this.canEdit && this.hasConnection && this.members.length > 1) {
      this.pointerBatcher.push(pointer, button);
    }
  };

  /** Call before timers get slow, as in a tab in the background. */
  restPointer = () => this.pointerBatcher.stop();

  private sendPointer({ pointer, button, samples, withScene }: PointerBatch) {
    if (!this.hasConnection) {
      return;
    }
    const { x, y, tool, selectionBoxOrigin, lassoOrigin } = pointer;
    const { selectedElementIds } = this.options.getScene().appState;
    const message = {
      x,
      y,
      tool,
      button,
      selected: Object.keys(selectedElementIds).slice(0, MAX_SELECTED),
      samples: samples
        .slice(-MAX_SAMPLES)
        .map((sample) => [sample.t, sample.x, sample.y]),
      ...(withScene && { withScene }),
      ...(selectionBoxOrigin && { selectionBoxOrigin }),
      ...(lassoOrigin && { lassoOrigin }),
    };
    let json = JSON.stringify(message);
    if (json.length > MAX_POINTER_LENGTH) {
      json = JSON.stringify({ ...message, selected: [] });
    }
    this.channel.setPointer(json);
  }
}
