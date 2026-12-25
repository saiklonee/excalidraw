import { deleteApp, initializeApp } from "firebase/app";
import { initializeFirestore } from "firebase/firestore";

import { createStore } from "../accounts/store";

import type { Firestore, FirestoreSettings } from "firebase/firestore";

import type { AccountStore } from "../accounts/store";

export type FirebaseEnv = {
  config: Record<string, any>;
  useEmulator: boolean;
};

/** The person signed out everywhere, or their account is gone. */
export class SignInGoneError extends Error {}

/** Exchanges a refresh token of Firebase for a token of the next hour. */
export const refreshSignIn = async (
  { config, useEmulator }: FirebaseEnv,
  refreshToken: string,
) => {
  const host = useEmulator ? "http://127.0.0.1:9099/" : "https://";
  const response = await fetch(
    `${host}securetoken.googleapis.com/v1/token?key=${config.apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    },
  );
  const answer = await response.json().catch(() => null);
  if (response.status === 400) {
    throw new SignInGoneError(answer?.error?.message);
  }
  if (!response.ok || !answer?.id_token) {
    throw new Error(`Firebase answered ${response.status} to a token refresh`);
  }
  return {
    uid: answer.user_id as string,
    idToken: answer.id_token as string,
    refreshToken: answer.refresh_token as string,
    expiresIn: Number(answer.expires_in),
  };
};

let appCount = 0;

/**
 * Opens the account of someone, as them: Firestore's rules apply to it as they
 * do in the browser.
 */
export const withStore = async <T>(
  { config, useEmulator }: FirebaseEnv,
  { uid, idToken }: { uid: string; idToken: string },
  callback: (store: AccountStore, db: Firestore) => Promise<T>,
): Promise<T> => {
  const app = initializeApp(config, `mcp-${appCount++}`);
  const token = {
    type: "OAuth",
    user: { uid },
    headers: new Map([["Authorization", `Bearer ${idToken}`]]),
  };
  const settings = {
    ...(useEmulator && { host: "127.0.0.1:8085", ssl: false }),
    // not in the types: it's how the auth library passes on who's signed in
    credentials: {
      type: "provider",
      client: {
        getToken: async () => token,
        invalidateToken: () => {},
        start: () => {},
        shutdown: () => {},
      },
    },
  };
  try {
    const db = initializeFirestore(app, settings as FirestoreSettings);
    return await callback(createStore(db, uid), db);
  } finally {
    await deleteApp(app);
  }
};
