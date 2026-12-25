/**
 * Firebase of the accounts feature. Loaded only with the accounts pages.
 */
import { initializeApp } from "firebase/app";
import {
  connectAuthEmulator,
  deleteUser,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInAnonymously,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";

import { ACCOUNTS_FIREBASE_CONFIG } from "./config";

import type { User } from "firebase/auth";

export type { User };

// named, as collaboration has the default app
export const app = initializeApp(ACCOUNTS_FIREBASE_CONFIG ?? {}, "accounts");
const auth = getAuth(app);

export const db = getFirestore(app);

if (import.meta.env.VITE_APP_ACCOUNTS_EMULATOR === "true") {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8085);
}

const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: "select_account" });

/** Those who commented without an account aren't signed in. */
export const watchUser = (onUser: (user: User | null) => void) =>
  onAuthStateChanged(auth, (user) => onUser(user?.isAnonymous ? null : user));

/**
 * Who comments are by: an account, or what `identify` gave someone without one.
 * This browser then remembers it.
 */
export const watchAuthorId = (onAuthorId: (id: string | null) => void) =>
  onAuthStateChanged(auth, (user) => onAuthorId(user?.uid ?? null));

/** Nobody notices: it's only so that they can change their own comments. */
export const identify = async (): Promise<string> => {
  await auth.authStateReady();
  return (auth.currentUser ?? (await signInAnonymously(auth)).user).uid;
};

/** The site's owner hasn't turned it on in Firebase. */
export const isIdentifyingOff = (error: any) =>
  error?.code === "auth/admin-restricted-operation" ||
  error?.code === "auth/operation-not-allowed";

export const signInWithGoogle = () => signInWithPopup(auth, provider);

export const signOutUser = () => signOut(auth);

/** Firebase only deletes an account after a recent sign-in. */
export const confirmWithGoogle = (user: User) =>
  reauthenticateWithPopup(user, provider);

export const deleteAuthUser = (user: User) => deleteUser(user);

/** Closing the pop-up isn't an error. */
export const isPopupClosed = (error: any) =>
  error?.code === "auth/popup-closed-by-user" ||
  error?.code === "auth/cancelled-popup-request" ||
  error?.code === "auth/user-cancelled";

export const getAuthErrorMessage = (error: any) => {
  switch (error?.code) {
    case "auth/popup-blocked":
      return "Your browser blocked the Google sign-in window. Allow pop-ups for this site and try again.";
    case "auth/network-request-failed":
      return "Couldn't reach Google. Check your connection and try again.";
    case "auth/user-mismatch":
      return "That's a different Google account. Choose the one you're signed in with.";
    case "auth/unauthorized-domain":
      return "This web address isn't allowed to sign in yet. Its owner needs to add it to the authorized domains in Firebase.";
    default:
      return "Sign-in didn't work. Please try again.";
  }
};
