import { useEffect, useState } from "react";

import { db } from "../firebaseAccounts";
import { getDashboardURL } from "../router";
import { SignInPage } from "../SignInPage";
import {
  ErrorText,
  getActionErrorMessage,
  LoadingPage,
  MessagePage,
  PageLink,
  useAction,
} from "../ui";

import { loadInvite } from "./teamStore";

import type { User } from "../firebaseAccounts";
import type { Invite, InvitedRole } from "./teamStore";

const ROLE_TEXTS: Record<InvitedRole, string> = {
  editor: "You'll be able to create, change and share the team's drawings.",
  viewer: "You'll be able to see the team's drawings and comment on them.",
};

/** What an invite link opens. */
export const JoinPage = ({
  teamId,
  code,
  user,
  onJoin,
  onSignOut,
}: {
  teamId: string | null;
  code: string | null;
  user: User | null;
  onJoin?: (teamId: string, invite: Invite) => Promise<void>;
  onSignOut?: () => void;
}) => {
  /** `null` if it doesn't work anymore, `undefined` until that's known */
  const [invite, setInvite] = useState<
    (Invite & { teamName: string }) | null | undefined
  >();
  const [loadError, setLoadError] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);
  const { isBusy, error, run } = useAction();

  useEffect(() => {
    document.title = "Join a team";
    let isCurrent = true;
    setLoadError(null);
    loadInvite(db, teamId ?? "", code ?? "").then(
      (invite) => isCurrent && setInvite(invite),
      (error) => {
        console.error(error);
        if (isCurrent) {
          setLoadError(error);
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [teamId, code, attempt]);

  // Another site could show it in a frame, disguised, to get a click on Join:
  // the team's owner then sees who they are.
  if (window.top !== window.self) {
    return (
      <MessagePage title="Can't open the invite">
        <p>Open this page in a window of its own.</p>
      </MessagePage>
    );
  }
  if (loadError) {
    return (
      <MessagePage title="Couldn't open the invite">
        <p>{getActionErrorMessage(loadError)}</p>
        <button
          type="button"
          className="accounts-button"
          onClick={() => setAttempt((attempt) => attempt + 1)}
        >
          Try again
        </button>
      </MessagePage>
    );
  }
  if (invite === undefined) {
    return <LoadingPage />;
  }
  if (!invite || !teamId) {
    return (
      <MessagePage title="This invite link doesn't work anymore">
        <p>
          The team's owner replaced it, or part of it is missing. Ask them for a
          new one.
        </p>
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }
  if (!user || !onJoin) {
    return (
      <SignInPage
        title={`Sign in to join “${invite.teamName}”`}
        description="You were invited to draw together in this team."
      />
    );
  }
  return (
    <main className="accounts-connect">
      <h1>Join “{invite.teamName}”?</h1>
      <p>
        You're signed in as <strong>{user.email}</strong>.{" "}
        <button
          type="button"
          className="accounts-link-button"
          onClick={onSignOut}
        >
          Use another account
        </button>
      </p>
      <p>
        {ROLE_TEXTS[invite.role]} The team's owner sees your name and email
        address. Your own drawings stay private.
      </p>
      <ErrorText>{error}</ErrorText>
      <div className="accounts-connect__actions">
        <PageLink className="accounts-button" href={getDashboardURL()}>
          Not now
        </PageLink>
        <button
          type="button"
          className="accounts-button accounts-button--primary"
          disabled={isBusy}
          onClick={() => run(() => onJoin(teamId, invite))}
        >
          {isBusy ? "Please wait…" : "Join team"}
        </button>
      </div>
    </main>
  );
};
