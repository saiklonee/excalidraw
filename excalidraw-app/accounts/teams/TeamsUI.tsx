import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { useEffect, useState } from "react";

import { getDashboardURL, getJoinURL, getTrashURL, navigate } from "../router";
import {
  Dialog,
  ErrorText,
  Modal,
  NameModal,
  PageLink,
  useAction,
} from "../ui";

import { canWriteIn } from "./teamData";

import type { Team } from "./teamData";
import type { Invite, InvitedRole, TeamMember, TeamStore } from "./teamStore";

export const ROLE_LABELS: Record<InvitedRole, string> = {
  editor: "Editor",
  viewer: "Viewer",
};

const ROLE_HINTS: Record<InvitedRole, string> = {
  editor: "Editors create, change and share the team's drawings.",
  viewer: "Viewers see the team's drawings and comment on them.",
};

const RoleSelect = ({
  label,
  role,
  isDisabled,
  onChange,
}: {
  label: string;
  role: InvitedRole;
  isDisabled: boolean;
  onChange: (role: InvitedRole) => void;
}) => (
  <select
    className="accounts-input accounts-team__role"
    aria-label={label}
    value={role}
    disabled={isDisabled}
    onChange={(event) => onChange(event.target.value as InvitedRole)}
  >
    {Object.entries(ROLE_LABELS).map(([value, label]) => (
      <option key={value} value={value}>
        {label}
      </option>
    ))}
  </select>
);

const InviteLink = ({
  team,
  invite,
  teamStore,
}: {
  team: Team;
  invite: Invite | null;
  teamStore: TeamStore;
}) => {
  const [newRole, setNewRole] = useState<InvitedRole>("editor");
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [wasReplaced, setWasReplaced] = useState(false);
  const { isBusy, error, run } = useAction();
  const role = invite?.role ?? newRole;
  const link =
    invite && `${window.location.origin}${getJoinURL(team.id, invite.code)}`;

  const replace = (role: InvitedRole) =>
    run(async () => {
      await teamStore.replaceInvite(team, role);
      setWasReplaced(!!invite);
    });

  return (
    <section className="accounts-team__invite">
      <h3>Invite people</h3>
      <div className="accounts-settings__row">
        <label className="accounts-label">
          They join as{" "}
          <RoleSelect
            label="They join as"
            role={role}
            isDisabled={isBusy}
            onChange={(role) => (invite ? replace(role) : setNewRole(role))}
          />
        </label>
        {!invite && (
          <button
            type="button"
            className="accounts-button accounts-button--primary"
            disabled={isBusy}
            onClick={() => replace(role)}
          >
            {isBusy ? "Please wait…" : "Create invite link"}
          </button>
        )}
      </div>
      <p className="accounts-hint">{ROLE_HINTS[role]}</p>
      {invite && link && (
        <>
          <div className="accounts-settings__row">
            <input
              className="accounts-input"
              aria-label="Invite link"
              readOnly
              value={link}
              onFocus={(event) => event.target.select()}
            />
            <button
              type="button"
              className="accounts-button accounts-button--primary"
              disabled={isBusy}
              onClick={() =>
                run(async () => {
                  await copyTextToSystemClipboard(link);
                  setCopiedCode(invite.code);
                })
              }
            >
              {copiedCode === invite.code ? "Copied" : "Copy link"}
            </button>
          </div>
          <p className="accounts-hint" role="status">
            {wasReplaced && !isBusy
              ? "This is a new link. Earlier ones don't work anymore."
              : "Anyone who has the link can join, after signing in."}{" "}
            <button
              type="button"
              className="accounts-link-button"
              disabled={isBusy}
              onClick={() => replace(role)}
            >
              Replace the link
            </button>
          </p>
        </>
      )}
      <ErrorText>{error}</ErrorText>
    </section>
  );
};

const MembersModal = ({
  team,
  teamStore,
  onClose,
}: {
  team: Team;
  teamStore: TeamStore;
  onClose: () => void;
}) => {
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const { isBusy, error, run } = useAction();

  useEffect(() => {
    const onError = (error: Error) => {
      console.error(error);
      setHasFailed(true);
    };
    const stops = [
      teamStore.watchMembers(team.id, setMembers, onError),
      teamStore.watchInvites(team.id, setInvites, onError),
    ];
    return () => stops.forEach((stop) => stop());
  }, [teamStore, team.id]);

  if (removing) {
    return (
      <Modal
        title={`Remove ${removing.name} from “${team.name}”?`}
        confirmLabel="Remove"
        isDanger
        onConfirm={() => teamStore.removeMember(team, removing.id)}
        onClose={() => setRemoving(null)}
      >
        <p>
          They lose access right away. What they made stays in the team. The
          invite link is replaced, so that they can't join with it again.
        </p>
      </Modal>
    );
  }

  return (
    <Dialog
      title={`Members of “${team.name}”`}
      isBusy={isBusy}
      onClose={onClose}
    >
      {hasFailed ? (
        <ErrorText>
          The members couldn't be loaded. Reload the page to try again.
        </ErrorText>
      ) : !members || !invites ? (
        <p role="status">Loading…</p>
      ) : (
        <>
          <ul className="accounts-connections">
            {members
              .sort((a, b) => a.joinedAt - b.joinedAt)
              .map((member) => (
                <li key={member.id}>
                  <div className="accounts-team__member">
                    <strong>{member.name}</strong>
                    <span className="accounts-hint">{member.email}</span>
                  </div>
                  {member.role === "owner" ? (
                    <span>Owner</span>
                  ) : (
                    <>
                      <RoleSelect
                        label={`Role of ${member.name}`}
                        role={member.role}
                        isDisabled={isBusy}
                        onChange={(role) =>
                          run(() => teamStore.setRole(team, member.id, role))
                        }
                      />
                      <button
                        type="button"
                        className="accounts-button"
                        aria-label={`Remove ${member.name}`}
                        disabled={isBusy}
                        onClick={() => setRemoving(member)}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </li>
              ))}
          </ul>
          <ErrorText>{error}</ErrorText>
          <InviteLink
            team={team}
            invite={invites[0] ?? null}
            teamStore={teamStore}
          />
        </>
      )}
      <div className="accounts-modal__actions">
        <button
          type="button"
          className="accounts-button"
          disabled={isBusy}
          onClick={onClose}
        >
          Done
        </button>
      </div>
    </Dialog>
  );
};

const ROLE_TEXTS: Record<Team["role"], string> = {
  owner: "You own this team.",
  editor: "You're an editor in this team.",
  viewer: "You can view and comment in this team.",
};

/** What can be done with a team as a whole. */
export const TeamBar = ({
  team,
  teamStore,
  isOnline,
}: {
  team: Team;
  teamStore: TeamStore;
  isOnline: boolean;
}) => {
  const [modal, setModal] = useState<
    "members" | "rename" | "delete" | "leave" | null
  >(null);
  const close = () => setModal(null);

  const renderButton = (
    label: string,
    type: NonNullable<typeof modal>,
    className = "",
  ) => (
    <button
      type="button"
      className={`accounts-button ${className}`}
      disabled={!isOnline}
      onClick={() => setModal(type)}
    >
      {label}
    </button>
  );

  return (
    <div className="accounts-team__bar">
      <p>{ROLE_TEXTS[team.role]}</p>
      {team.role === "owner" && renderButton("Members", "members")}
      {canWriteIn(team) && (
        <PageLink className="accounts-button" href={getTrashURL(team.id)}>
          Team trash
        </PageLink>
      )}
      {team.role === "owner" ? (
        <>
          {renderButton("Rename team", "rename")}
          {renderButton(
            "Delete team",
            "delete",
            "accounts-button--quiet-danger",
          )}
        </>
      ) : (
        renderButton("Leave team", "leave", "accounts-button--quiet-danger")
      )}

      {modal === "members" && (
        <MembersModal team={team} teamStore={teamStore} onClose={close} />
      )}
      {modal === "rename" && (
        <NameModal
          title="Rename team"
          confirmLabel="Rename"
          initialName={team.name}
          onSubmit={(name) => teamStore.rename(team, name)}
          onClose={close}
        />
      )}
      {modal === "delete" && (
        <Modal
          title={`Delete “${team.name}”?`}
          confirmLabel="Delete team"
          isDanger
          onConfirm={async () => {
            await teamStore.delete(team.id);
            navigate(getDashboardURL(), { replace: true });
          }}
          onClose={close}
        >
          <p>
            All its drawings and folders are deleted, for everyone in it. This
            can't be undone. To keep a drawing, move it to your own first.
          </p>
        </Modal>
      )}
      {modal === "leave" && (
        <Modal
          title={`Leave “${team.name}”?`}
          confirmLabel="Leave team"
          isDanger
          onConfirm={async () => {
            await teamStore.leave(team.id);
            navigate(getDashboardURL(), { replace: true });
          }}
          onClose={close}
        >
          <p>
            You won't see its drawings anymore, and those you made stay in it.
            To come back, you need an invite link.
          </p>
        </Modal>
      )}
    </div>
  );
};

/** Goes to other teams, or makes one. */
export const TeamsNav = ({
  teams,
  currentId,
  isOnline,
  onCreate,
}: {
  teams: readonly Team[];
  currentId: string | null;
  isOnline: boolean;
  /** returns its id */
  onCreate: (name: string) => Promise<string>;
}) => {
  const [isCreating, setIsCreating] = useState(false);
  return (
    <nav className="accounts-teams" aria-label="Teams">
      <span>Teams</span>
      {teams.map(({ id, name }) => (
        <PageLink
          key={id}
          href={getDashboardURL(null, id)}
          aria-current={id === currentId ? "page" : undefined}
        >
          {name}
        </PageLink>
      ))}
      <button
        type="button"
        className="accounts-teams__new"
        disabled={!isOnline}
        onClick={() => setIsCreating(true)}
      >
        New team
      </button>
      {isCreating && (
        <NameModal
          title="New team"
          confirmLabel="Create team"
          onSubmit={async (name) =>
            navigate(getDashboardURL(null, await onCreate(name)))
          }
          onClose={() => setIsCreating(false)}
        />
      )}
    </nav>
  );
};
