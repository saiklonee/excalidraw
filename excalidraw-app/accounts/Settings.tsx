import { useId, useState } from "react";

import { languages } from "@excalidraw/excalidraw/i18n";
import { THEME } from "@excalidraw/excalidraw";

import type { Theme } from "@excalidraw/element/types";

import { useAppLangCode } from "../app-language/language-state";

import { AppConnections } from "./AppConnections";
import { isSharingEnabled, setSignedInHint } from "./config";
import {
  confirmWithGoogle,
  deleteAuthUser,
  getAuthErrorMessage,
  isPopupClosed,
} from "./firebaseAccounts";
import { removeAllLive } from "./live/connect";
import { ErrorText, getActionErrorMessage, Modal, useAction } from "./ui";

import type { Drafts } from "./drafts";
import type { User } from "./firebaseAccounts";
import type { AccountStore } from "./store";
import type { Team } from "./teams/teamData";
import type { TeamStore } from "./teams/teamStore";

export type AppTheme = Theme | "system";

const THEMES: { value: AppTheme; label: string }[] = [
  { value: THEME.LIGHT, label: "Light" },
  { value: THEME.DARK, label: "Dark" },
  { value: "system", label: "Same as device" },
];

export const ThemeChoice = ({
  theme,
  onChange,
}: {
  theme: AppTheme;
  onChange: (theme: AppTheme) => void;
}) => {
  const id = useId();
  return (
    <fieldset className="accounts-themes">
      <legend className="accounts-label">Theme</legend>
      <div>
        {THEMES.map(({ value, label }) => (
          <label key={value}>
            <input
              type="radio"
              name={id}
              checked={theme === value}
              onChange={() => onChange(value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
};

export const Settings = ({
  user,
  store,
  teams,
  teamStore,
  drafts,
  displayName,
  onDisplayNameChange,
  theme,
  onThemeChange,
  onSignOut,
}: {
  user: User;
  store: AccountStore;
  teams: readonly Team[];
  teamStore: TeamStore;
  drafts: Drafts;
  displayName: string;
  onDisplayNameChange: (displayName: string) => Promise<void>;
  theme: AppTheme;
  onThemeChange: (theme: AppTheme) => void;
  onSignOut: () => void;
}) => {
  const [name, setName] = useState(displayName);
  const [langCode, setLangCode] = useAppLangCode();
  const ownTeams = teams.filter(({ role }) => role === "owner");
  const [isDeleting, setIsDeleting] = useState(false);
  const { isBusy, error, run } = useAction();

  const deleteAccount = async () => {
    // before anything is deleted: without it Firebase would refuse at the end
    await confirmWithGoogle(user);
    if (isSharingEnabled) {
      // no reason not to delete the rest
      await removeAllLive(user.uid).catch(console.error);
      await teamStore.leaveAll();
    }
    await store.deleteEverything();
    await drafts.clear();
    await deleteAuthUser(user);
    setSignedInHint(false);
    window.location.assign("/");
    // keep the dialog as it is until the page is gone
    await new Promise(() => {});
  };

  return (
    <div className="accounts-settings">
      <h1>Settings</h1>

      <form
        className="accounts-settings__section"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => onDisplayNameChange(name.trim()));
        }}
      >
        <h2>Account</h2>
        <p>{user.email}</p>
        <label className="accounts-label" htmlFor="accounts-display-name">
          Display name
        </label>
        <div className="accounts-settings__row">
          <input
            id="accounts-display-name"
            className="accounts-input"
            value={name}
            maxLength={100}
            onChange={(event) => setName(event.target.value)}
          />
          <button
            type="submit"
            className="accounts-button"
            disabled={isBusy || !name.trim() || name.trim() === displayName}
          >
            Save
          </button>
        </div>
        <ErrorText>{error}</ErrorText>
        <button
          type="button"
          className="accounts-button accounts-settings__sign-out"
          onClick={onSignOut}
        >
          Sign out
        </button>
      </form>

      <div className="accounts-settings__section">
        <h2>Appearance</h2>
        <ThemeChoice theme={theme} onChange={onThemeChange} />
        <label className="accounts-label" htmlFor="accounts-language">
          Editor language
        </label>
        <select
          id="accounts-language"
          className="accounts-input"
          value={langCode}
          onChange={(event) => setLangCode(event.target.value)}
        >
          {languages.map((language) => (
            <option key={language.code} value={language.code}>
              {language.label}
            </option>
          ))}
        </select>
      </div>

      <AppConnections store={store} teams={teams} />

      <div className="accounts-settings__section">
        <h2>Delete account</h2>
        <p>
          Deletes your account with all its drawings and folders. This can't be
          undone.
        </p>
        <button
          type="button"
          className="accounts-button accounts-button--danger"
          onClick={() => setIsDeleting(true)}
        >
          Delete account
        </button>
      </div>

      {isDeleting && (
        <Modal
          title="Delete your account?"
          confirmLabel="Delete everything"
          isDanger
          onConfirm={deleteAccount}
          onClose={() => setIsDeleting(false)}
          getErrorMessage={(error) =>
            isPopupClosed(error)
              ? "Nothing was deleted, because the Google window was closed."
              : String(error?.code).startsWith("auth/")
              ? getAuthErrorMessage(error)
              : getActionErrorMessage(error)
          }
        >
          <p>
            All your drawings, images and folders will be deleted for good.
            Google will ask you to confirm it's you.
          </p>
          {ownTeams.length > 0 && (
            <p>
              <strong>
                The teams you own are deleted as well, with all their drawings,
                for everyone in them:
              </strong>{" "}
              {ownTeams.map(({ name }) => `“${name}”`).join(", ")}.
            </p>
          )}
        </Modal>
      )}
    </div>
  );
};
