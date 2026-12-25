/**
 * Teams, and who's in them. In Firestore:
 *
 *     teams/{id}                name, ownerId
 *     teams/{id}/members/{uid}  role, name, email
 *     teams/{id}/invites/{code} role: whoever has the code can join as that
 *     users/{uid}/teams/{id}    which teams someone is in
 *
 * and folders, drawings and images as an account has them, see ../store.ts.
 * The Realtime Database has its own list of members, see ../live/teamAccess.ts.
 * When someone loses something, it's there first: if that fails nothing has
 * changed, rather than that they still see others draw.
 */
import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";

import { createStore } from "../store";

import type {
  CollectionReference,
  DocumentData,
  Firestore,
  Transaction,
} from "firebase/firestore";

import type { LiveTeamMember } from "../live/teamAccess";
import type { Team, TeamRole } from "./teamData";

export type InvitedRole = Exclude<TeamRole, "owner">;

export type TeamMember = {
  id: string;
  role: TeamRole;
  name: string;
  email: string;
  joinedAt: number;
};

export type Invite = { code: string; role: InvitedRole };

/** In the Realtime Database, which isn't loaded until it's needed. */
export type TeamAccess = {
  claim: (teamId: string, uid: string) => Promise<void>;
  /** Makes it have the same members. */
  sync: (
    teamId: string,
    ownerId: string,
    loadMembers: () => Promise<readonly LiveTeamMember[]>,
  ) => Promise<void>;
  /** `null` takes the member's access. */
  update: (
    teamId: string,
    changes: {
      member?: { id: string; role: InvitedRole | null };
      invite?: Invite | null;
    },
  ) => Promise<void>;
  join: (teamId: string, uid: string, invite: Invite) => Promise<void>;
  leave: (teamId: string, uid: string) => Promise<void>;
  remove: (teamId: string) => Promise<void>;
};

export type TeamUser = { id: string; name: string; email: string };

const CODE_LENGTH = 24;
const CODE_CHARACTERS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const MEMBER_NAME_MAX_LENGTH = 100;

/** what the rules allow, and a path can have */
export const isTeamId = (id: string) => /^[A-Za-z0-9]{20}$/.test(id);
export const isInviteCode = (code: string) => /^[A-Za-z0-9]{20,40}$/.test(code);

const createCode = () => {
  let code = "";
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // else the first characters would come up more often
    if (byte < 248) {
      code += CODE_CHARACTERS[byte % CODE_CHARACTERS.length];
    }
  }
  return code;
};

const toMillis = (value: unknown) =>
  value instanceof Timestamp ? value.toMillis() : Date.now();

/** `null` if it was replaced. Anyone can look it up. */
export const loadInvite = async (
  db: Firestore,
  teamId: string,
  code: string,
): Promise<(Invite & { teamName: string }) | null> => {
  if (!isTeamId(teamId) || !isInviteCode(code)) {
    return null;
  }
  const data = (
    await getDocFromServer(doc(db, "teams", teamId, "invites", code))
  ).data();
  return data ? { code, role: data.role, teamName: data.teamName } : null;
};

export type TeamStore = ReturnType<typeof createTeamStore>;

export const createTeamStore = (
  db: Firestore,
  uid: string,
  access: TeamAccess,
) => {
  const teamRef = (teamId: string) => doc(db, "teams", teamId);
  const membersRef = (teamId: string) => collection(teamRef(teamId), "members");
  const invitesRef = (teamId: string) => collection(teamRef(teamId), "invites");
  const ownTeamsRef = collection(db, "users", uid, "teams");

  const write = (update: (transaction: Transaction) => void) =>
    runTransaction(db, async (transaction) => update(transaction));

  const list = async <T>(
    ref: CollectionReference,
    convert: (id: string, data: DocumentData) => T,
  ) =>
    (await getDocsFromServer(ref)).docs.map((item) =>
      convert(item.id, item.data()),
    );

  const watchList = <T>(
    ref: CollectionReference,
    convert: (id: string, data: DocumentData) => T,
    onItems: (items: T[]) => void,
    onError: (error: Error) => void,
  ) =>
    onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (snapshot) => {
        if (!snapshot.metadata.fromCache) {
          onItems(snapshot.docs.map((item) => convert(item.id, item.data())));
        }
      },
      onError,
    );

  const toMember = (id: string, data: DocumentData): TeamMember => ({
    id,
    role: data.role,
    name: data.name,
    email: data.email,
    joinedAt: toMillis(data.joinedAt),
  });

  const toInvite = (code: string, data: DocumentData): Invite => ({
    code,
    role: data.role,
  });

  /** The previous codes stop working. */
  const replaceInvites = (
    transaction: Transaction,
    team: Team,
    previous: readonly Invite[],
    invite: Invite | null,
  ) => {
    for (const { code } of previous) {
      transaction.delete(doc(invitesRef(team.id), code));
    }
    if (invite) {
      transaction.set(doc(invitesRef(team.id), invite.code), {
        role: invite.role,
        teamName: team.name,
        createdAt: serverTimestamp(),
      });
    }
  };

  /**
   * Takes something from a member, `role` being what's left. With the invite
   * they had they could get it back, so that's replaced as well.
   */
  const limitMember = async (
    team: Team,
    memberId: string,
    role: InvitedRole | null,
  ) => {
    const invites = await list(invitesRef(team.id), toInvite);
    const invite = invites.length
      ? { code: createCode(), role: invites[0].role }
      : null;
    await access.update(team.id, { member: { id: memberId, role }, invite });
    await write((transaction) => {
      const ref = doc(membersRef(team.id), memberId);
      if (role) {
        transaction.update(ref, { role });
      } else {
        transaction.delete(ref);
      }
      replaceInvites(transaction, team, invites, invite);
    });
  };

  const leave = async (teamId: string) => {
    await access.leave(teamId, uid);
    await write((transaction) => {
      transaction.delete(doc(membersRef(teamId), uid));
      transaction.delete(doc(ownTeamsRef, teamId));
    });
  };

  const deleteTeam = async (teamId: string) => {
    await access.remove(teamId);
    const [members, invites] = await Promise.all([
      list(membersRef(teamId), toMember),
      list(invitesRef(teamId), toInvite),
    ]);
    // first, so that nobody adds anything meanwhile
    await write((transaction) => {
      for (const { code } of invites) {
        transaction.delete(doc(invitesRef(teamId), code));
      }
    });
    for (const { id } of members) {
      if (id !== uid) {
        await write((transaction) => {
          transaction.delete(doc(membersRef(teamId), id));
        });
      }
    }
    await createStore(db, teamId, "teams").deleteContents();
    await write((transaction) => {
      transaction.delete(teamRef(teamId));
      transaction.delete(doc(membersRef(teamId), uid));
      transaction.delete(doc(ownTeamsRef, teamId));
    });
  };

  return {
    /** Those they're in, by name. Only once all of them are there. */
    watchTeams(
      onTeams: (teams: Team[]) => void,
      onError: (error: Error) => void,
    ) {
      type Entry = {
        /** `null` if they aren't in it anymore */
        role?: TeamRole | null;
        data?: DocumentData;
        stops: (() => void)[];
      };
      const entries = new Map<string, Entry>();
      let isListed = false;

      const update = () => {
        const all = [...entries];
        if (
          isListed &&
          all.every(([, { role, data }]) => role === null || (role && data))
        ) {
          onTeams(
            all
              .flatMap(([id, { role, data }]) =>
                role && data
                  ? [{ id, role, name: data.name, ownerId: data.ownerId }]
                  : [],
              )
              .sort((a, b) => a.name.localeCompare(b.name)),
          );
        }
      };

      const close = (id: string) => {
        entries.get(id)?.stops.forEach((stop) => stop());
        entries.delete(id);
      };

      const setGone = (id: string, entry: Entry) => {
        entry.role = null;
        update();
        // no reason to look there again
        write((transaction) => {
          transaction.delete(doc(ownTeamsRef, id));
        }).catch(console.error);
      };

      const open = (id: string) => {
        const entry: Entry = { stops: [] };
        entries.set(id, entry);
        const watchTeam = () => {
          entry.stops.push(
            onSnapshot(
              teamRef(id),
              (snapshot) => {
                if (snapshot.exists()) {
                  entry.data = snapshot.data();
                  update();
                }
              },
              (error) => {
                // e.g. as they aren't in it anymore
                console.error(error);
                entry.role = null;
                update();
              },
            ),
          );
        };
        entry.stops.push(
          onSnapshot(
            doc(membersRef(id), uid),
            { includeMetadataChanges: true },
            (snapshot) => {
              if (snapshot.exists()) {
                const isFirst = !entry.role;
                entry.role = snapshot.data().role;
                if (isFirst) {
                  watchTeam();
                }
                update();
              } else if (!snapshot.metadata.fromCache) {
                setGone(id, entry);
              }
            },
            onError,
          ),
        );
      };

      const stop = watchList(
        ownTeamsRef,
        (id) => id,
        (ids) => {
          isListed = true;
          for (const id of entries.keys()) {
            if (!ids.includes(id)) {
              close(id);
            }
          }
          ids.filter((id) => !entries.has(id)).forEach(open);
          update();
        },
        onError,
      );
      return () => {
        stop();
        [...entries.keys()].forEach(close);
      };
    },

    /** Returns its id. */
    async create(name: string, { id, name: userName, email }: TeamUser) {
      const ref = doc(collection(db, "teams"));
      await access.claim(ref.id, id);
      await write((transaction) => {
        transaction.set(ref, {
          name,
          ownerId: id,
          createdAt: serverTimestamp(),
        });
        transaction.set(doc(membersRef(ref.id), id), {
          role: "owner",
          name: userName.slice(0, MEMBER_NAME_MAX_LENGTH),
          email,
          joinedAt: serverTimestamp(),
        });
        transaction.set(doc(ownTeamsRef, ref.id), {
          joinedAt: serverTimestamp(),
        });
      });
      return ref.id;
    },

    async join(teamId: string, invite: Invite, user: TeamUser) {
      const memberRef = doc(membersRef(teamId), user.id);
      if ((await getDocFromServer(memberRef)).exists()) {
        // the list of their teams may have been left without it
        await write((transaction) => {
          transaction.set(doc(ownTeamsRef, teamId), {
            joinedAt: serverTimestamp(),
          });
        });
        return;
      }
      await access.join(teamId, user.id, invite);
      await write((transaction) => {
        transaction.set(memberRef, {
          role: invite.role,
          name: user.name.slice(0, MEMBER_NAME_MAX_LENGTH),
          email: user.email,
          inviteCode: invite.code,
          joinedAt: serverTimestamp(),
        });
        transaction.set(doc(ownTeamsRef, teamId), {
          joinedAt: serverTimestamp(),
        });
      });
    },

    leave,

    // --- for the owner ---------------------------------------------------------

    watchMembers: (
      teamId: string,
      onMembers: (members: TeamMember[]) => void,
      onError: (error: Error) => void,
    ) => watchList(membersRef(teamId), toMember, onMembers, onError),

    watchInvites: (
      teamId: string,
      onInvites: (invites: Invite[]) => void,
      onError: (error: Error) => void,
    ) => watchList(invitesRef(teamId), toInvite, onInvites, onError),

    async rename(team: Team, name: string) {
      const invites = await list(invitesRef(team.id), toInvite);
      await write((transaction) => {
        transaction.update(teamRef(team.id), { name });
        for (const { code } of invites) {
          transaction.update(doc(invitesRef(team.id), code), {
            teamName: name,
          });
        }
      });
    },

    /** Makes a new link to join with. The one before stops working. */
    async replaceInvite(team: Team, role: InvitedRole) {
      const invites = await list(invitesRef(team.id), toInvite);
      const invite = { code: createCode(), role };
      await access.update(team.id, { invite });
      await write((transaction) =>
        replaceInvites(transaction, team, invites, invite),
      );
    },

    async setRole(team: Team, memberId: string, role: InvitedRole) {
      if (role === "viewer") {
        await limitMember(team, memberId, role);
        return;
      }
      await write((transaction) => {
        transaction.update(doc(membersRef(team.id), memberId), { role });
      });
      await access.update(team.id, { member: { id: memberId, role } });
    },

    removeMember: (team: Team, memberId: string) =>
      limitMember(team, memberId, null),

    /** In case the Realtime Database wasn't told about a change. */
    syncAccess: ({ id, ownerId }: Team) =>
      access.sync(id, ownerId, async () =>
        (await list(membersRef(id), toMember)).flatMap(({ id, role }) =>
          role === "owner" ? [] : [{ id, role }],
        ),
      ),

    /** With all that's in it. If it's cut short, it can be done again. */
    delete: deleteTeam,

    /** Before the account is deleted: its teams go with it. */
    async leaveAll() {
      const ids = await list(ownTeamsRef, (id) => id);
      for (const id of ids) {
        const member = await getDocFromServer(doc(membersRef(id), uid));
        if (member.data()?.role === "owner") {
          await deleteTeam(id);
        } else if (member.exists()) {
          await leave(id);
        }
      }
    },
  };
};
