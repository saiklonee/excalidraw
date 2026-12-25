/**
 * Who's in a team, for the rules of the Realtime Database: they can't look it
 * up in Firestore. See firebase-accounts/database.rules.json.
 */
import { get, ref, remove, set, update } from "firebase/database";

import type { Database } from "firebase/database";

import type { TeamAccess } from "../teams/teamStore";

export type LiveTeamMember = { id: string; role: "editor" | "viewer" };

const isDenied = (error: any) =>
  String(error?.code ?? error?.message)
    .toUpperCase()
    .replace(/[ -]/g, "_")
    .includes("PERMISSION_DENIED");

export const createTeamAccess = (database: Database): TeamAccess => {
  const at = (teamId: string, place?: string) =>
    ref(database, `teams/${teamId}${place ? `/${place}` : ""}`);

  const claim = (teamId: string, uid: string) =>
    set(at(teamId, "ownerId"), uid);

  return {
    claim,

    async sync(teamId, ownerId, loadMembers) {
      const read = () => get(at(teamId, "members"));
      const snapshot = await read().catch(async (error) => {
        if (!isDenied(error)) {
          throw error;
        }
        // deleting the team was cut short
        await claim(teamId, ownerId);
        return read();
      });
      // after the above, as joining starts there
      const members = await loadMembers();
      const roles = new Map(members.map(({ id, role }) => [id, role]));
      const changes: Record<string, { role: string } | null> = {};
      snapshot.forEach((item) => {
        if (!roles.has(item.key!)) {
          changes[item.key!] = null;
        }
      });
      for (const [id, role] of roles) {
        if (snapshot.child(`${id}/role`).val() !== role) {
          changes[id] = { role };
        }
      }
      if (Object.keys(changes).length) {
        await update(at(teamId, "members"), changes);
      }
    },

    update: (teamId, { member, invite }) =>
      update(at(teamId), {
        ...(member && {
          [`members/${member.id}`]: member.role && { role: member.role },
        }),
        ...(invite !== undefined && { invite }),
      }),

    async join(teamId, uid, { code, role }) {
      const memberRef = at(teamId, `members/${uid}`);
      // from a try that was cut short, and can't be changed
      await remove(memberRef);
      await set(memberRef, { code, role });
    },

    leave: (teamId, uid) => remove(at(teamId, `members/${uid}`)),

    remove: (teamId) =>
      remove(at(teamId)).catch((error) => {
        // it's gone if deleting was cut short before
        if (!isDenied(error)) {
          throw error;
        }
      }),
  };
};
