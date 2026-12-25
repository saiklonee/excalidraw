/** What the server for AI apps needs of teams as well: no browser code here. */
import { doc, getDocFromServer } from "firebase/firestore";

import type { Firestore } from "firebase/firestore";

export type TeamRole = "owner" | "editor" | "viewer";

export type Team = {
  id: string;
  name: string;
  ownerId: string;
  /** of whoever's signed in */
  role: TeamRole;
};

/** Whether they can change, create and share its drawings. */
export const canWriteIn = ({ role }: Team) => role !== "viewer";

/** `null` for whoever isn't in it. */
export const loadTeam = async (
  db: Firestore,
  teamId: string,
  uid: string,
): Promise<Team | null> => {
  const member = (
    await getDocFromServer(doc(db, "teams", teamId, "members", uid))
  ).data();
  if (!member) {
    return null;
  }
  const team = (await getDocFromServer(doc(db, "teams", teamId))).data();
  return (
    (team && {
      id: teamId,
      name: team.name,
      ownerId: team.ownerId,
      role: member.role,
    }) ??
    null
  );
};
