/**
 * Settings of the accounts feature. Part of the main bundle: don't import
 * Firebase here.
 */
import { APP_ROUTES } from "../app_routes";

const parseConfig = (value: string | undefined): Record<string, any> | null => {
  if (!value?.trim()) {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch {
    console.error(
      "VITE_APP_ACCOUNTS_FIREBASE_CONFIG isn't valid JSON, so accounts are off",
    );
    return null;
  }
};

/** Firebase project for accounts. Not the one “Shareable link” uses. */
export const ACCOUNTS_FIREBASE_CONFIG = parseConfig(
  import.meta.env.VITE_APP_ACCOUNTS_FIREBASE_CONFIG,
);

export const isAccountsEnabled = ACCOUNTS_FIREBASE_CONFIG !== null;

/** Sharing drawings and drawing together: needs the Realtime Database. */
export const isSharingEnabled = !!ACCOUNTS_FIREBASE_CONFIG?.databaseURL;

/** `?whiteboard` opens the whiteboard at `/` even when signed in */
export const WHITEBOARD_URL = "/?whiteboard";

/** Adds the whiteboard's drawing to the account, and opens its Share dialog */
export const SHARE_WHITEBOARD_URL = `${APP_ROUTES.edit}?whiteboard`;

const SIGNED_IN_KEY = "excalidraw-accounts-signed-in";

/**
 * Whether someone was signed in when an accounts page was last open. Lets `/`
 * go to the dashboard without loading Firebase to find out.
 */
export const setSignedInHint = (isSignedIn: boolean) => {
  try {
    if (isSignedIn) {
      localStorage.setItem(SIGNED_IN_KEY, "true");
    } else {
      localStorage.removeItem(SIGNED_IN_KEY);
    }
  } catch {
    // storage unavailable: `/` then just opens the whiteboard
  }
};

export const hasSignedInHint = () => {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === "true";
  } catch {
    return false;
  }
};

/** Links (`#room`, `#json`, `#addLibrary`, `?id`…) still open the whiteboard */
const shouldOpenDashboard = (location: {
  pathname: string;
  search: string;
  hash: string;
}) =>
  isAccountsEnabled &&
  location.pathname === "/" &&
  !location.search &&
  !location.hash &&
  hasSignedInHint();

/**
 * Called once as the app starts. Returns whether it should show the accounts
 * pages rather than the whiteboard, and corrects the address if needed.
 */
export const openAccountsPages = (): boolean => {
  if (shouldOpenDashboard(window.location)) {
    window.history.replaceState(null, "", APP_ROUTES.dashboard);
  }
  const { pathname } = window.location;
  const isAccountsRoute =
    pathname === APP_ROUTES.dashboard ||
    pathname === APP_ROUTES.edit ||
    pathname === APP_ROUTES.privacy ||
    pathname === APP_ROUTES.connect ||
    pathname === APP_ROUTES.shared ||
    pathname === APP_ROUTES.join;
  if (isAccountsRoute && !isAccountsEnabled) {
    window.history.replaceState(null, "", "/");
  }
  return isAccountsRoute && isAccountsEnabled;
};
