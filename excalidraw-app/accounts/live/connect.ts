/** Loads the live part, and Firebase's Realtime Database, once it's needed. */
import { isSharingEnabled } from "../config";
import { app } from "../firebaseAccounts";

import type { Share } from "../types";
import type { TeamAccess } from "../teams/teamStore";
import type { LiveChannel, LiveHandlers, LivePlace } from "./channel";

const load = async () => {
  if (!isSharingEnabled) {
    throw new Error("Sharing is off");
  }
  const channel = await import("./channel");
  return { ...channel, database: channel.openDatabase(app) };
};

export const setLiveAccess = async (
  place: LivePlace,
  drawingId: string,
  share: Share | null,
) => {
  const live = await load();
  await live.setLiveAccess(
    live.database,
    place,
    drawingId,
    share && live.getLiveAccess(share),
  );
};

export const removeLive = async (place: LivePlace, drawingId: string) => {
  const live = await load();
  await live.removeLive(live.database, place, drawingId);
};

export const removeAllLive = async (uid: string) => {
  const live = await load();
  await live.removeAllLive(live.database, uid);
};

/**
 * Until it's loaded, and if that fails, it's as if there was no connection.
 */
export const openChannel = (
  {
    share,
    ...options
  }: {
    place: LivePlace;
    drawingId: string;
    canShare: boolean;
    share: Share | null;
    member: { name: string; canEdit: boolean };
  },
  handlers: LiveHandlers,
): LiveChannel => {
  const memberId = crypto.randomUUID();
  let { member } = options;
  let channel: LiveChannel | null = null;
  let isPaused = false;
  let isClosed = false;

  load().then(
    (live) => {
      if (!isClosed) {
        channel = live.openChannel(
          live.database,
          {
            ...options,
            access: share && live.getLiveAccess(share),
            member,
            memberId,
          },
          handlers,
        );
        if (isPaused) {
          channel.pause();
        }
      }
    },
    (error) => console.error(error),
  );

  const notConnected = () => Promise.reject(new Error("Not connected"));

  return {
    memberId,
    setEntry: (...args) => channel?.setEntry(...args) ?? notConnected(),
    removeEntry: (...args) => channel?.removeEntry(...args) ?? notConnected(),
    setPointer: (pointer) => channel?.setPointer(pointer),
    setMember: (newMember) => {
      member = newMember;
      channel?.setMember(newMember);
    },
    pause: () => {
      isPaused = true;
      channel?.pause();
    },
    resume: () => {
      isPaused = false;
      channel?.resume();
    },
    close: () => {
      isClosed = true;
      channel?.close();
    },
  };
};

const withTeamAccess = async <T>(
  use: (access: TeamAccess) => Promise<T>,
): Promise<T> => {
  const [live, { createTeamAccess }] = await Promise.all([
    load(),
    import("./teamAccess"),
  ]);
  const disconnect = live.connect(live.database);
  return live
    .withTimeout(use(createTeamAccess(live.database)))
    .finally(disconnect);
};

export const teamAccess: TeamAccess = {
  claim: (...args) => withTeamAccess((access) => access.claim(...args)),
  sync: (...args) => withTeamAccess((access) => access.sync(...args)),
  update: (...args) => withTeamAccess((access) => access.update(...args)),
  join: (...args) => withTeamAccess((access) => access.join(...args)),
  leave: (...args) => withTeamAccess((access) => access.leave(...args)),
  remove: (...args) => withTeamAccess((access) => access.remove(...args)),
};
