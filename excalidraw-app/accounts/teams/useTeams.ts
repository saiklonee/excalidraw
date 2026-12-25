import { useEffect, useMemo, useState } from "react";

import { isSharingEnabled } from "../config";
import { db } from "../firebaseAccounts";
import { teamAccess } from "../live/connect";

import { createTeamStore } from "./teamStore";

import type { Team } from "./teamData";

/** The teams someone is in. `teams` is `null` until that's known. */
export const useTeams = (uid: string) => {
  const teamStore = useMemo(() => createTeamStore(db, uid, teamAccess), [uid]);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [error, setError] = useState<any>(null);

  useEffect(() => {
    // members draw together as those with a link do
    if (isSharingEnabled) {
      return teamStore.watchTeams(setTeams, (error) => {
        console.error(error);
        setError(error);
      });
    }
    setTeams([]);
  }, [teamStore]);

  return { teamStore, teams, error };
};
