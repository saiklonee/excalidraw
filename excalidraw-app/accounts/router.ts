import { useSyncExternalStore } from "react";

import { APP_ROUTES } from "../app_routes";

import type { ParentId, SpaceType } from "./types";

const getURL = (path: string, params: Record<string, string | null>) => {
  const query = new URLSearchParams(
    Object.entries(params).filter(
      (param): param is [string, string] => param[1] !== null,
    ),
  ).toString();
  return query ? `${path}?${query}` : path;
};

/** Of the account, or a team if `teamId` is given. */
export const getDashboardURL = (
  folderId: ParentId = null,
  teamId: string | null = null,
) => getURL(APP_ROUTES.dashboard, { team: teamId, folder: folderId });

export const SETTINGS_URL = `${APP_ROUTES.dashboard}?view=settings`;

export const getTrashURL = (teamId: string | null = null) =>
  getURL(APP_ROUTES.dashboard, { team: teamId, view: "trash" });

/** For whoever is invited to a team. */
export const getJoinURL = (teamId: string, code: string) =>
  getURL(APP_ROUTES.join, { team: teamId, code });

export const getEditURL = (drawingId: string, teamId: string | null = null) =>
  getURL(APP_ROUTES.edit, { team: teamId, file: drawingId });

/** For the owner or a team's members, who get to the editor. */
export const getOwnPresentationURL = (
  drawingId: string,
  teamId: string | null = null,
) => `${getEditURL(drawingId, teamId)}&present`;

/** Opens the drawing with the Share dialog. */
export const getShareDialogURL = (drawingId: string) =>
  `${getEditURL(drawingId)}&share`;

type Place = { space: SpaceType; id: string };

/** What's given to others. The ids in it are what lets them in. */
export const getSharedURL = ({ space, id }: Place, drawingId: string) =>
  getURL(APP_ROUTES.shared, {
    [space === "teams" ? "team" : "by"]: id,
    file: drawingId,
  });

/** Opens straight into the slides. */
export const getPresentationURL = (place: Place, drawingId: string) =>
  `${getSharedURL(place, drawingId)}&present`;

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
    teamId: searchParams.get("team"),
    inviteCode: searchParams.get("code"),
    isShareDialog: searchParams.has("share"),
    isPresentation: searchParams.has("present"),
    /** the drawing on the whiteboard is to be shared */
    isWhiteboard: searchParams.has("whiteboard"),
    isSettings: searchParams.get("view") === "settings",
    isTrash: searchParams.get("view") === "trash",
  };
};
