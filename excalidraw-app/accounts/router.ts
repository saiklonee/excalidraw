import { useSyncExternalStore } from "react";

import { APP_ROUTES } from "../app_routes";

import type { ParentId } from "./types";

export const getDashboardURL = (folderId: ParentId = null) =>
  folderId
    ? `${APP_ROUTES.dashboard}?folder=${encodeURIComponent(folderId)}`
    : APP_ROUTES.dashboard;

export const SETTINGS_URL = `${APP_ROUTES.dashboard}?view=settings`;

export const getEditURL = (drawingId: string) =>
  `${APP_ROUTES.edit}?file=${encodeURIComponent(drawingId)}`;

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
    isSettings: searchParams.get("view") === "settings",
  };
};
