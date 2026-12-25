import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

/** `null` is the top level of the dashboard */
export type ParentId = string | null;

export type Folder = {
  id: string;
  name: string;
  parentId: ParentId;
  /** ms since epoch */
  updatedAt: number;
  /** When it was put in the trash. What's in it isn't marked. */
  trashedAt: number | null;
};

export type Drawing = {
  id: string;
  name: string;
  parentId: ParentId;
  /** goes up with each save, so that a save from an older copy is noticed */
  revision: number;
  updatedAt: number;
  /** when it was put in the trash */
  trashedAt: number | null;
  /** images the drawing uses */
  imageIds: string[];
  /** what made the latest revision, see `LIVE_SAVE_ID_PREFIX` */
  saveId: string;
  /** what others who have the link can do */
  share: Share | null;
  /** the version from before AI apps changed it */
  backup: Backup | null;
  /** the version from before others could edit it */
  beforeSharing: KeptVersion | null;
};

export type Share = "view" | "edit";

export type KeptVersion = {
  /** the drawing's revision it's a copy of */
  revision: number;
  chunkCount: number;
  imageIds: string[];
  createdAt: number;
};

export type Backup = KeptVersion & {
  /** the app that made the last change */
  appName: string;
  /** what its last change was saved as */
  appRevision: number;
};

/** An AI app that has access to the account. */
export type Connection = {
  id: string;
  name: string;
  /** where it says it's from */
  host: string;
  createdAt: number;
  /** to the hour */
  lastUsedAt: number;
};

export type Scene = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
};

export type SaveStatus =
  | { type: "saved" }
  | { type: "saving" }
  | { type: "offline" }
  | { type: "error"; message: string };
