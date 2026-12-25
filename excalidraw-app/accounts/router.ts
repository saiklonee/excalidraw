import { useSyncExternalStore } from "react";

import { APP_ROUTES } from "../app_routes";

import type { ParentId } from "./types";

export const getDashboardURL = (folderId: ParentId = null) =>
  folderId
    ? `${APP_ROUTES.dashboard}?folder=${encodeURIComponent(folderId)}`
    : APP_ROUTES.dashboard;

export const SETTINGS_URL = `${APP_ROUTES.dashboard}?view=settings`;

export const TRASH_URL = `${APP_ROUTES.dashboard}?view=trash`;

export const getEditURL = (drawingId: string) =>
  `${APP_ROUTES.edit}?file=${encodeURIComponent(drawingId)}`;

/** For the owner, who gets to the editor. */
export const getOwnPresentationURL = (drawingId: string) =>
  `${getEditURL(drawingId)}&present`;

/** Opens the drawing with the Share dialog. */
export const getShareDialogURL = (drawingId: string) =>
  `${getEditURL(drawingId)}&share`;

/** What the owner gives to others. The ids in it are what lets them in. */
export const getSharedURL = (uid: string, drawingId: string) =>
  `${APP_ROUTES.shared}?by=${encodeURIComponent(uid)}&file=${encodeURIComponent(
    drawingId,
  )}`;

/** Opens straight into the slides. */
export const getPresentationURL = (uid: string, drawingId: string) =>
  `${getSharedURL(uid, drawingId)}&present`;

const NAVIGATE_EVENT = "accounts-navigate";

/** Between accounts pages. The whiteboard is a separate page load. */
export const navigate = (url: string, { replace = false } = {}) => {
  if (replace) {
    window.history.replaceState(null, "", url);
  } else {
    window.history.pushState(null, "", url);
  }
  window.dispatchEvent(new Event(NAVIGATE_EVENT));
};

const subscribe = (callback: () => void) => {
  window.addEventListener("popstate", callback);
  window.addEventListener(NAVIGATE_EVENT, callback);
  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener(NAVIGATE_EVENT, callback);
  };
};

export const useRoute = () => {
  const url = useSyncExternalStore(
    subscribe,
    () => window.location.pathname + window.location.search,
  );
  const { pathname, searchParams } = new URL(url, window.location.origin);
  return {
    pathname,
    folderId: searchParams.get("folder"),
    drawingId: searchParams.get("file"),
    ownerId: searchParams.get("by"),
    isShareDialog: searchParams.has("share"),
    isPresentation: searchParams.has("present"),
    /** the drawing on the whiteboard is to be shared */
    isWhiteboard: searchParams.has("whiteboard"),
    isSettings: searchParams.get("view") === "settings",
    isTrash: searchParams.get("view") === "trash",
  };
};
