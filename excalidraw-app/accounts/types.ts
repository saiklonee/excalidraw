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
};

export type Drawing = {
  id: string;
  name: string;
  parentId: ParentId;
  /** goes up with each save, so that a save from an older copy is noticed */
  revision: number;
  updatedAt: number;
  /** images the drawing uses */
  imageIds: string[];
  /** the version from before AI apps changed it */
  backup: Backup | null;
};

export type Backup = {
  /** the drawing's revision it's a copy of */
  revision: number;
  chunkCount: number;
  imageIds: string[];
  /** the app that made the last change */
  appName: string;
  /** what its last change was saved as */
  appRevision: number;
  createdAt: number;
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
