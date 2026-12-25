/**
 * The live part of a shared drawing, in the Realtime Database. What's below
 * `live/{uid}/{drawingId}` and who can do what with it is in
 * firebase-accounts/database.rules.json.
 *
 * Loaded only when a shared drawing is open.
 */
import {
  connectDatabaseEmulator,
  get,
  getDatabase,
  goOffline,
  goOnline,
  onChildAdded,
  onChildChanged,
  onChildRemoved,
  onDisconnect,
  onValue,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
} from "firebase/database";

import type { FirebaseApp } from "firebase/app";
import type { Database, DataSnapshot } from "firebase/database";

import type { Share } from "../types";

/** what database.rules.json knows */
export type LiveAccess = "view" | "edit";

/** Comments aren't here, so those who can add some only watch. */
export const getLiveAccess = (share: Share): LiveAccess =>
  share === "edit" ? "edit" : "view";

/** An element that isn't in the saved drawing yet. */
export type LiveEntry = {
  version: number;
  nonce: number;
  json: string;
};

export type LiveMember = {
  id: string;
  name: string;
  canEdit: boolean;
  isOwner: boolean;
  joinedAt: number;
};

export type LiveHandlers = {
  /** It's `true` once everything that was there has arrived. */
  onConnection: (isConnected: boolean) => void;
  onEntry: (key: string, entry: LiveEntry) => void;
  onEntryRemoved: (key: string, entry: LiveEntry) => void;
  onMembers: (members: LiveMember[]) => void;
  /** `null` once the member is gone */
  onPointer: (memberId: string, pointer: string | null) => void;
};

export type LiveChannel = {
  memberId: string;
  /** Fails if a newer version is there, or without the right to edit. */
  setEntry: (key: string, entry: LiveEntry) => Promise<void>;
  /** Unless it was replaced by one that isn't covered. */
  removeEntry: (
    key: string,
    isCovered: (entry: LiveEntry) => boolean,
  ) => Promise<void>;
  setPointer: (pointer: string) => void;
  setMember: (member: { name: string; canEdit: boolean }) => void;
  /** Lets go of the connection, for as long as nobody is looking. */
  pause: () => void;
  resume: () => void;
  close: () => void;
};

const REJOIN_DELAY = 1000;
/** a write without a connection waits for one, rather than fail */
const WRITE_TIMEOUT = 10_000;

/** after being shut out, e.g. as sharing isn't turned on all the way yet */
const REOPEN_DELAYS = [2000, 5000, 15_000, 60_000];
/** lets what was written last arrive */
const DISCONNECT_DELAY = 10_000;

const databases = new Map<FirebaseApp, Database>();

export const openDatabase = (app: FirebaseApp): Database => {
  let database = databases.get(app);
  if (!database) {
    database = getDatabase(app);
    if (import.meta.env.VITE_APP_ACCOUNTS_EMULATOR === "true") {
      connectDatabaseEmulator(database, "127.0.0.1", 9000);
    }
    databases.set(app, database);
  }
  return database;
};

let users = 0;

/** The free plan has a limited number of connections. */
const connect = (database: Database) => {
  users++;
  goOnline(database);
  return () => {
    setTimeout(() => {
      users--;
      if (!users) {
        goOffline(database);
      }
    }, DISCONNECT_DELAY);
  };
};

const getPath = (uid: string, drawingId?: string) =>
  drawingId ? `live/${uid}/${drawingId}` : `live/${uid}`;

const withTimeout = <T>(write: Promise<T>): Promise<T> =>
  Promise.race([
    write,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(Object.assign(new Error(), { code: "unavailable" })),
        WRITE_TIMEOUT,
      ),
    ),
  ]);

/** For the owner. `null` shuts others out, and removes what's there. */
export const setLiveAccess = (
  database: Database,
  uid: string,
  drawingId: string,
  access: LiveAccess | null,
): Promise<void> => {
  const disconnect = connect(database);
  const path = getPath(uid, drawingId);
  return withTimeout(
    access
      ? set(ref(database, `${path}/access`), access)
      : remove(ref(database, path)),
  ).finally(disconnect);
};

/** For the owner, when deleting the account. */
export const removeAllLive = (database: Database, uid: string) => {
  const disconnect = connect(database);
  return withTimeout(remove(ref(database, getPath(uid)))).finally(disconnect);
};

export const openChannel = (
  database: Database,
  {
    uid,
    drawingId,
    isOwner,
    access: ownAccess,
    memberId,
    member: initialMember,
  }: {
    uid: string;
    drawingId: string;
    memberId: string;
    isOwner: boolean;
    access: LiveAccess;
    member: { name: string; canEdit: boolean };
  },
  handlers: LiveHandlers,
): LiveChannel => {
  const path = getPath(uid, drawingId);
  const at = (place: string) => ref(database, `${path}/${place}`);
  const memberRef = at(`members/${memberId}`);
  const pointerRef = at(`pointers/${memberId}`);

  let member = initialMember;
  let connection = 0;
  let isConnected = false;
  let isClosed = false;
  let rejoinTimer: ReturnType<typeof setTimeout> | undefined;

  // whoever isn't allowed to hears so from Firestore
  const ignore = () => {};

  const join = () => {
    onDisconnect(memberRef).remove().catch(ignore);
    if (member.canEdit) {
      onDisconnect(pointerRef).remove().catch(ignore);
    }
    set(memberRef, {
      ...member,
      ...(isOwner && { isOwner: true }),
      joinedAt: serverTimestamp(),
    }).catch(ignore);
  };

  const disconnect = connect(database);

  let stops: (() => void)[] = [];
  let reopenTimer: ReturnType<typeof setTimeout> | undefined;
  let reopenings = 0;

  const setDisconnected = () => {
    connection++;
    clearTimeout(rejoinTimer);
    if (isConnected) {
      isConnected = false;
      handlers.onConnection(false);
    }
  };

  /** Shut out: from then on nothing arrives, so it has to start over. */
  const onCancel = () => {
    stops.forEach((stop) => stop());
    stops = [];
    setDisconnected();
    if (!isClosed) {
      clearTimeout(reopenTimer);
      reopenTimer = setTimeout(
        open,
        REOPEN_DELAYS[Math.min(reopenings++, REOPEN_DELAYS.length - 1)],
      );
    }
  };

  const listen = (
    place: string,
    onItem: (key: string, value: any) => void,
    onItemRemoved: (key: string, value: any) => void,
  ) => [
    onChildAdded(at(place), (item) => onItem(item.key!, item.val()), onCancel),
    onChildChanged(
      at(place),
      (item) => onItem(item.key!, item.val()),
      onCancel,
    ),
    onChildRemoved(
      at(place),
      (item) => onItemRemoved(item.key!, item.val()),
      onCancel,
    ),
  ];

  const onMembers = (snapshot: DataSnapshot) => {
    const members: LiveMember[] = [];
    snapshot.forEach((item) => {
      const { name, canEdit, isOwner = false, joinedAt } = item.val();
      members.push({ id: item.key!, name, canEdit, isOwner, joinedAt });
    });
    if (isConnected && !members.some(({ id }) => id === memberId)) {
      // e.g. the server noticed only now that an earlier connection ended
      clearTimeout(rejoinTimer);
      rejoinTimer = setTimeout(
        () => isConnected && !isClosed && join(),
        REJOIN_DELAY,
      );
    }
    handlers.onMembers(members);
  };

  const onServer = async (isServerThere: boolean) => {
    if (!isServerThere) {
      setDisconnected();
      return;
    }
    const current = ++connection;
    try {
      // answered after what's listened to has arrived
      const access = await get(at("access"));
      if (isOwner && access.val() !== ownAccess) {
        await set(at("access"), ownAccess);
      }
    } catch {
      // the listeners are cancelled as well
      return;
    }
    if (!isClosed && current === connection) {
      isConnected = true;
      reopenings = 0;
      join();
      handlers.onConnection(true);
    }
  };

  const open = () => {
    stops = [
      ...listen("elements", handlers.onEntry, handlers.onEntryRemoved),
      ...listen("pointers", handlers.onPointer, (key) =>
        handlers.onPointer(key, null),
      ),
      onValue(at("members"), onMembers, onCancel),
      onValue(ref(database, ".info/connected"), (snapshot) => {
        onServer(snapshot.val() === true);
      }),
    ];
  };

  open();

  return {
    memberId,

    setEntry: (key, entry) => set(at(`elements/${key}`), entry),

    removeEntry: async (key, isCovered) => {
      await runTransaction(
        at(`elements/${key}`),
        (entry: LiveEntry | null) =>
          entry === null || isCovered(entry) ? null : undefined,
        { applyLocally: false },
      );
    },

    setPointer: (pointer) => {
      set(pointerRef, pointer).catch(ignore);
    },

    setMember: (newMember) => {
      member = newMember;
      if (isConnected) {
        join();
      }
    },

    pause: () => goOffline(database),

    resume: () => goOnline(database),

    close: () => {
      isClosed = true;
      clearTimeout(rejoinTimer);
      clearTimeout(reopenTimer);
      stops.forEach((stop) => stop());
      if (isConnected) {
        remove(pointerRef).catch(ignore);
        remove(memberRef).catch(ignore);
      }
      disconnect();
    },
  };
};
