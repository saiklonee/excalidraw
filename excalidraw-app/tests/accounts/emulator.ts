/** For tests that run against the Firebase emulators. */
import { initializeApp, setLogLevel as setAppLogLevel } from "firebase/app";
import { connectDatabaseEmulator, getDatabase } from "firebase/database";
import {
  connectFirestoreEmulator,
  getFirestore,
  setLogLevel,
} from "firebase/firestore";

import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

// refused writes are what's tested, no need to log them
setLogLevel("silent");
setAppLogLevel("silent");

export const FIRESTORE_EMULATOR = process.env.FIRESTORE_EMULATOR_HOST;
export const DATABASE_EMULATOR = process.env.FIREBASE_DATABASE_EMULATOR_HOST;

const splitHost = (address: string): [string, number] => {
  const [host, port] = address.split(":");
  return [host, Number(port)];
};

const getOptions = (uid: string | null) =>
  uid ? { mockUserToken: { sub: uid } } : {};

let appCount = 0;
const createApp = () =>
  initializeApp(
    {
      projectId: "demo-excalidraw",
      // the only one the emulator has our rules for
      databaseURL: `http://${DATABASE_EMULATOR}?ns=demo-excalidraw-default-rtdb`,
    },
    `test-${appCount++}`,
  );

export const connectFirestore = (uid: string | null) => {
  const db = getFirestore(createApp());
  connectFirestoreEmulator(
    db,
    ...splitHost(FIRESTORE_EMULATOR!),
    getOptions(uid),
  );
  return db;
};

export const connectDatabase = (uid: string | null) => {
  const db = getDatabase(createApp());
  connectDatabaseEmulator(
    db,
    ...splitHost(DATABASE_EMULATOR!),
    getOptions(uid),
  );
  return db;
};

export const newUid = () => `user-${Math.random().toString(36).slice(2)}`;

export const createImage = (id: string, bytes = 10): BinaryFileData => ({
  id: id as FileId,
  mimeType: "image/png",
  dataURL: `data:image/png;base64,${Buffer.alloc(bytes, id).toString(
    "base64",
  )}` as DataURL,
  created: 1,
});
