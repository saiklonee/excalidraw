import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { THEME } from "@excalidraw/excalidraw";

import type { Theme } from "@excalidraw/element/types";

import { APP_ROUTES } from "../app_routes";
import { useHandleAppTheme } from "../useHandleAppTheme";

import { setSignedInHint } from "./config";
import { ConnectPage } from "./ConnectPage";
import { Dashboard } from "./Dashboard";
import { createDrafts } from "./drafts";
import { EditorPage } from "./EditorPage";
import { db, signOutUser, watchUser } from "./firebaseAccounts";
import { createAccountLibrary } from "./library";
import { PrivacyPage } from "./PrivacyPage";
import {
  getDashboardURL,
  getEditURL,
  getOwnPresentationURL,
  navigate,
  useRoute,
} from "./router";
import { SharedPage } from "./SharedPage";
import { ShareWhiteboardPage } from "./ShareWhiteboardPage";
import { SignInPage } from "./SignInPage";
import { createStore } from "./store";
import { JoinPage } from "./teams/JoinPage";
import { canWriteIn } from "./teams/teamData";
import { useTeams } from "./teams/useTeams";
import {
  getActionErrorMessage,
  LoadingPage,
  MessagePage,
  PageLink,
} from "./ui";

import "./accounts.scss";

import type { User } from "./firebaseAccounts";

const Redirect = ({ href }: { href: string }) => {
  useEffect(() => navigate(href, { replace: true }), [href]);
  return <LoadingPage />;
};

const SignedInPages = ({
  user,
  theme,
  editorTheme,
  onThemeChange,
}: {
  user: User;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const route = useRoute();
  const { teamId } = route;
  const store = useMemo(() => createStore(db, user.uid), [user.uid]);
  const drafts = useMemo(() => createDrafts(user.uid), [user.uid]);
  const library = useMemo(() => createAccountLibrary(store), [store]);
  useEffect(() => {
    const retry = () => {
      library.retry().catch(console.error);
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [library]);

  const [displayName, setDisplayName] = useState(
    user.displayName ?? user.email ?? "",
  );
  useEffect(() => {
    store.getDisplayName().then(
      (name) => name && setDisplayName(name),
      // offline: the name from Google will do
      () => {},
    );
  }, [store]);

  const teamUser = {
    id: user.uid,
    name: displayName || user.email || "",
    email: user.email ?? "",
  };

  // When the open drawing goes on as a copy, the address changes, but the
  // editor has to stay as it is.
  const [openedIds] = useState(() => new Map<string, string>());
  const onDrawingMoved = useCallback(
    (openedId: string, id: string) => {
      openedIds.set(id, openedId);
      navigate(getEditURL(id, teamId), { replace: true });
    },
    [openedIds, teamId],
  );

  const { teamStore, teams, error: teamsError } = useTeams(user.uid);
  const team = teams?.find(({ id }) => id === teamId) ?? null;
  const teamContent = useMemo(
    () => (teamId ? createStore(db, teamId, "teams") : null),
    [teamId],
  );
  const teamDrafts = useMemo(
    () => (teamId ? createDrafts(`${user.uid}/${teamId}`) : null),
    [user.uid, teamId],
  );
  /** one they've just joined, until it's on the list */
  const [newTeamId, setNewTeamId] = useState<string | null>(null);
  const isNewTeamListed = !!teams?.some(({ id }) => id === newTeamId);
  useEffect(() => {
    if (isNewTeamListed) {
      setNewTeamId(null);
    }
  }, [isNewTeamListed]);

  const ownedTeamId = team?.role === "owner" ? team.id : null;
  const syncedTeamIds = useRef(new Set<string>());
  useEffect(() => {
    if (team && ownedTeamId && !syncedTeamIds.current.has(ownedTeamId)) {
      syncedTeamIds.current.add(ownedTeamId);
      teamStore.syncAccess(team).catch((error) => {
        syncedTeamIds.current.delete(ownedTeamId);
        console.error(error);
      });
    }
  }, [team, ownedTeamId, teamStore]);

  useEffect(() => {
    if (!teams || teamsError || newTeamId) {
      return;
    }
    // what wasn't saved in a team they aren't in anymore can't be opened
    drafts
      .list()
      .then((ids) =>
        Promise.all(
          ids
            .filter(
              (id) =>
                id.includes("/") &&
                !teams.some((team) => id.startsWith(`${team.id}/`)),
            )
            .map((id) => drafts.delete(id)),
        ),
      )
      .catch(console.error);
  }, [drafts, teams, teamsError, newTeamId]);

  if (route.pathname === APP_ROUTES.join) {
    return (
      <JoinPage
        key={`${teamId}/${route.inviteCode}`}
        teamId={teamId}
        code={route.inviteCode}
        user={user}
        onJoin={async (teamId, invite) => {
          await teamStore.join(teamId, invite, teamUser);
          setNewTeamId(teamId);
          navigate(getDashboardURL(null, teamId), { replace: true });
        }}
        onSignOut={signOutUser}
      />
    );
  }
  if (teamId && !team) {
    if (!teamsError && (!teams || newTeamId === teamId)) {
      return <LoadingPage />;
    }
    if (route.pathname === APP_ROUTES.shared) {
      return (
        <SharedPage
          key={`${teamId}/${route.drawingId}`}
          ownerId={null}
          teamId={teamId}
          drawingId={route.drawingId}
          isPresentation={route.isPresentation}
          theme={theme}
          editorTheme={editorTheme}
          onThemeChange={onThemeChange}
        />
      );
    }
    return (
      <MessagePage
        title={
          teamsError ? "Couldn't open the team" : "You aren't in this team"
        }
      >
        <p>
          {teamsError
            ? getActionErrorMessage(teamsError)
            : "Its owner deleted it or removed you, or you signed in with another account."}
        </p>
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }

  const canWrite = !team || canWriteIn(team);
  if (route.pathname === APP_ROUTES.shared && route.drawingId) {
    return (
      <Redirect
        href={
          route.isPresentation
            ? getOwnPresentationURL(route.drawingId, teamId)
            : getEditURL(route.drawingId, teamId)
        }
      />
    );
  }
  if (route.pathname === APP_ROUTES.edit && route.isWhiteboard) {
    return <ShareWhiteboardPage store={store} />;
  }
  if (route.pathname === APP_ROUTES.edit) {
    return route.drawingId ? (
      <EditorPage
        // another one if what they can do in the team changes
        key={`${canWrite} ${openedIds.get(route.drawingId) ?? route.drawingId}`}
        store={teamContent ?? store}
        accountStore={store}
        canWrite={canWrite}
        drafts={teamDrafts ?? drafts}
        library={library}
        initialDrawingId={route.drawingId}
        onMoved={onDrawingMoved}
        memberName={displayName || "Owner"}
        isShareDialogOpen={route.isShareDialog}
        isPresentation={route.isPresentation}
        theme={theme}
        editorTheme={editorTheme}
        onThemeChange={onThemeChange}
      />
    ) : (
      <MessagePage title="File not found">
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }

  return (
    <Dashboard
      key={teamId}
      user={user}
      store={teamContent ?? store}
      accountStore={store}
      team={team}
      // the row of teams is left out if it can't be known
      teams={teamsError ? null : teams}
      teamStore={teamStore}
      onCreateTeam={async (name) => {
        const id = await teamStore.create(name, teamUser);
        setNewTeamId(id);
        return id;
      }}
      drafts={teamDrafts ?? drafts}
      accountDrafts={drafts}
      library={library}
      folderId={route.folderId}
      isSettings={route.isSettings}
      isTrash={route.isTrash}
      displayName={displayName}
      onDisplayNameChange={async (name) => {
        await store.setDisplayName(name);
        setDisplayName(name);
      }}
      theme={theme}
      onThemeChange={onThemeChange}
    />
  );
};

const AccountsApp = () => {
  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();
  const {
    pathname,
    ownerId,
    teamId,
    inviteCode,
    drawingId,
    isWhiteboard,
    isPresentation,
  } = useRoute();
  /** `undefined` until known */
  const [user, setUser] = useState<User | null | undefined>();

  useEffect(
    () =>
      watchUser((user) => {
        setSignedInHint(!!user);
        setUser(user);
      }),
    [],
  );

  let page;
  if (pathname === APP_ROUTES.privacy) {
    page = <PrivacyPage />;
  } else if (user === undefined) {
    page = <LoadingPage />;
  } else if (
    pathname === APP_ROUTES.shared &&
    // whether they're in the team is looked up below
    (teamId ? !user : user?.uid !== ownerId)
  ) {
    page = (
      <SharedPage
        key={`${teamId ?? ownerId}/${drawingId}`}
        ownerId={ownerId}
        teamId={teamId}
        drawingId={drawingId}
        isPresentation={isPresentation}
        theme={appTheme}
        editorTheme={editorTheme}
        onThemeChange={setAppTheme}
      />
    );
  } else if (user === null && pathname === APP_ROUTES.join) {
    page = <JoinPage teamId={teamId} code={inviteCode} user={null} />;
  } else if (user === null) {
    page =
      pathname === APP_ROUTES.edit && isWhiteboard ? (
        <SignInPage
          title="Sign in to share your drawing"
          description="It's saved to your account first. Those you share it with don't need one."
        />
      ) : (
        <SignInPage />
      );
  } else if (pathname === APP_ROUTES.connect) {
    page = <ConnectPage key={user.uid} user={user} onSignOut={signOutUser} />;
  } else {
    page = (
      <SignedInPages
        key={user.uid}
        user={user}
        theme={appTheme}
        editorTheme={editorTheme}
        onThemeChange={setAppTheme}
      />
    );
  }

  return (
    <div
      className={clsx("accounts", {
        "accounts--dark": editorTheme === THEME.DARK,
      })}
    >
      {page}
    </div>
  );
};

export default AccountsApp;
