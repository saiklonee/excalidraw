import { useId } from "react";

import {
  chevronDownIcon,
  LibraryIcon,
  pencilIcon,
  searchIcon,
  settingsIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";
import { isDarwin } from "@excalidraw/common";

import { WHITEBOARD_URL } from "./config";
import { Logo } from "./items";
import { getDashboardURL, getTrashURL, SETTINGS_URL } from "./router";
import { ThemeChoice } from "./Settings";
import { TeamsNav } from "./teams/TeamsUI";
import { Avatar, Menu, PageLink } from "./ui";

import type { AppTheme } from "./Settings";
import type { Team } from "./teams/teamData";
import type { Folder } from "./types";

/** The folders of what's open, along a thin line. */
const FolderLinks = ({
  folders,
  openFolderId,
  isOpenPage,
  teamId,
}: {
  /** those at the top level */
  folders: readonly Folder[];
  /** the one that's open, or has the open one in it */
  openFolderId: string | undefined;
  /** whether it's the page itself, and not one inside it */
  isOpenPage: boolean;
  teamId: string | null;
}) =>
  folders.length > 0 && (
    <ul className="accounts-sidebar__folders">
      {folders.map(({ id, name }) => (
        <li key={id}>
          <PageLink
            href={getDashboardURL(id, teamId)}
            aria-current={
              id === openFolderId ? (isOpenPage ? "page" : "true") : undefined
            }
          >
            <span>{name}</span>
          </PageLink>
        </li>
      ))}
    </ul>
  );

export const Sidebar = ({
  page,
  team,
  teams,
  isOnline,
  onCreateTeam,
  folders,
  openPath,
  onSearch,
  displayName,
  email,
  theme,
  onThemeChange,
  onSignOut,
}: {
  page: "drawings" | "trash" | "settings";
  /** the one that's open, or `null` for the account */
  team: Team | null;
  /** `null` leaves them out */
  teams: readonly Team[] | null;
  isOnline: boolean;
  onCreateTeam: (name: string) => Promise<string>;
  /** at the top level of what's open */
  folders: readonly Folder[];
  /** from the top level to the folder that's open */
  openPath: readonly Folder[];
  onSearch: () => void;
  displayName: string;
  email: string | null;
  theme: AppTheme;
  onThemeChange: (theme: AppTheme) => void;
  onSignOut: () => void;
}) => {
  const drawingsId = useId();
  const isDrawings = page === "drawings";
  const isTopLevel = isDrawings && !openPath.length;
  const folderLinks = isDrawings && (
    <FolderLinks
      folders={folders}
      openFolderId={openPath[0]?.id}
      isOpenPage={openPath.length === 1}
      teamId={team?.id ?? null}
    />
  );

  return (
    <>
      <PageLink className="accounts-sidebar__logo" href={getDashboardURL()}>
        <Logo />
        Online whiteboard
      </PageLink>
      <button
        type="button"
        className="accounts-button accounts-sidebar__search"
        aria-keyshortcuts="Control+K Meta+K /"
        onClick={onSearch}
      >
        {searchIcon}
        Search
        <kbd aria-hidden="true">{isDarwin ? "⌘ K" : "Ctrl K"}</kbd>
      </button>

      <div className="accounts-sidebar__links">
        <nav aria-label="Main">
          <PageLink
            href={getTrashURL()}
            aria-current={page === "trash" && !team ? "page" : undefined}
          >
            {TrashIcon}
            <span>Trash</span>
          </PageLink>
          <PageLink
            href={SETTINGS_URL}
            aria-current={page === "settings" ? "page" : undefined}
          >
            {settingsIcon}
            <span>Settings</span>
          </PageLink>
          <a href={WHITEBOARD_URL}>
            {pencilIcon}
            <span>Whiteboard</span>
          </a>
        </nav>

        <nav aria-labelledby={drawingsId}>
          <h2 id={drawingsId}>Drawings</h2>
          <PageLink
            href={getDashboardURL()}
            aria-current={
              team || !isDrawings ? undefined : isTopLevel ? "page" : "true"
            }
          >
            {LibraryIcon}
            <span>My drawings</span>
          </PageLink>
          {!team && folderLinks}
        </nav>

        {teams && (
          <TeamsNav
            teams={teams}
            currentId={team?.id ?? null}
            isCurrentPage={isTopLevel}
            isOnline={isOnline}
            onCreate={onCreateTeam}
          >
            {folderLinks}
          </TeamsNav>
        )}
      </div>

      <Menu
        className="accounts-user"
        buttonClassName="accounts-user__button"
        button={
          <>
            <Avatar name={displayName} />
            <span className="accounts-user__name">{displayName}</span>
            {chevronDownIcon}
          </>
        }
      >
        {(close) => (
          <>
            {email && <p className="accounts-hint">{email}</p>}
            <ThemeChoice theme={theme} onChange={onThemeChange} />
            <button
              type="button"
              onClick={() => {
                close();
                onSignOut();
              }}
            >
              Sign out
            </button>
          </>
        )}
      </Menu>
    </>
  );
};
