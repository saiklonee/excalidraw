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
  /** when the last comment was written */
  commentedAt: number | null;
  /** where those who have it open can talk */
  callURL: string | null;
};

/** each can do what those before it can */
export type Share = "view" | "comment" | "edit";

export type Comment = {
  id: string;
  /** the comment with the pin that it replies to, `null` if it's that one */
  threadId: string | null;
  authorId: string;
  authorName: string;
  /** empty if it was deleted, but has replies */
  text: string;
  createdAt: number;
  editedAt: number | null;
  /** of those with a pin */
  pin: Pin | null;
  isResolved: boolean;
};

export type Pin = {
  /** on the canvas */
  x: number;
  y: number;
  /** The shape it's on, and where: 0 is its left or top, 1 the other side. */
  element: { id: string; x: number; y: number } | null;
};

/** Where drawings are: in an account, or in a team. */
export type SpaceType = "users" | "teams";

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
  /** besides the account's own drawings */
  teamIds: string[];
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
