import { useEffect, useState } from "react";

import { getDashboardURL } from "./router";
import {
  ErrorText,
  getActionErrorMessage,
  LoadingPage,
  MessagePage,
  PageLink,
  useAction,
} from "./ui";

import { useTeams } from "./teams/useTeams";

import type { User } from "./firebaseAccounts";

class ServerError extends Error {}

const ask = async (path: string, body: object) => {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ServerError(answer?.error_description);
  }
  return answer;
};

const getErrorMessage = (error: any) =>
  (error instanceof ServerError && error.message) ||
  getActionErrorMessage(error);

/** Asks whether an AI app may use the account. See mcp/oauth.ts. */
export const ConnectPage = ({
  user,
  onSignOut,
}: {
  user: User;
  onSignOut: () => void;
}) => {
  const [query] = useState(() => window.location.search);
  const [app, setApp] = useState<{
    name: string;
    host: string;
    cancelUrl: string;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDone, setIsDone] = useState(false);
  const { isBusy, error, run } = useAction();
  const { teams, error: teamsError } = useTeams(user.uid);
  const [teamIds, setTeamIds] = useState<readonly string[]>([]);
  // another site could show it in a frame, disguised, to get a click on Allow
  const isFramed = window.top !== window.self;

  useEffect(() => {
    document.title = "Connect an app";
    ask("/oauth/request", { query }).then(setApp, (error) => {
      console.error(error);
      setLoadError(getErrorMessage(error));
    });
  }, [query]);

  if (isFramed || loadError) {
    return (
      <MessagePage title="Can't connect the app">
        <p>{isFramed ? "Open this page in a window of its own." : loadError}</p>
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }
  // all at once, so that nothing moves away from under the pointer
  if (!app || (!teams && !teamsError)) {
    return <LoadingPage />;
  }
  if (isDone) {
    return (
      <MessagePage title={`Go back to ${app.name}`}>
        <p>You can close this page.</p>
      </MessagePage>
    );
  }

  const leave = (url: string) => {
    window.location.assign(url);
    // an app on this device opens without leaving the page
    setIsDone(true);
  };

  return (
    <main className="accounts-connect">
      <h1>{app.name} wants to access your drawings</h1>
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
      <h2>It will be able to</h2>
      <ul>
        <li>See all your drawings and folders</li>
        <li>Create drawings and folders</li>
        <li>Change your drawings</li>
      </ul>
      {!!teams?.length && (
        <fieldset className="accounts-settings__themes">
          <legend className="accounts-label">
            Which teams may it use as well?
          </legend>
          {teams.map(({ id, name, role }) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={teamIds.includes(id)}
                onChange={(event) =>
                  setTeamIds(
                    event.target.checked
                      ? [...teamIds, id]
                      : teamIds.filter((teamId) => teamId !== id),
                  )
                }
              />
              {role === "viewer" ? `${name} (view only)` : name}
            </label>
          ))}
        </fieldset>
      )}
      <p>
        It can't delete drawings or folders. When it changes a drawing, you can
        go back to how it was before. You can disconnect it in the settings at
        any time.
      </p>
      <p className="accounts-notice">
        <span>
          Access goes to <strong>{app.host}</strong>. Only allow this if you
          started connecting from there yourself.
        </span>
      </p>
      <ErrorText>{error}</ErrorText>
      <div className="accounts-connect__actions">
        <button
          type="button"
          className="accounts-button"
          disabled={isBusy}
          onClick={() => leave(app.cancelUrl)}
        >
          Cancel
        </button>
        <button
          type="button"
          className="accounts-button accounts-button--primary"
          disabled={isBusy}
          onClick={() =>
            run(async () => {
              const { redirectUrl } = await ask("/oauth/approve", {
                query,
                firebaseToken: user.refreshToken,
                teamIds,
              });
              leave(redirectUrl);
            }, getErrorMessage)
          }
        >
          {isBusy ? "Please wait…" : "Allow"}
        </button>
      </div>
    </main>
  );
};
