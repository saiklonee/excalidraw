import { useEffect, useState } from "react";

import { ErrorText, Modal, PlaceholderRows } from "./ui";

import type { AccountStore } from "./store";
import type { Team } from "./teams/teamData";
import type { Connection } from "./types";

const formatDate = (time: number) =>
  new Date(time).toLocaleDateString(undefined, { dateStyle: "medium" });

/** The settings for AI apps. */
export const AppConnections = ({
  store,
  teams,
}: {
  store: AccountStore;
  teams: readonly Team[];
}) => {
  const address = `${window.location.origin}/mcp`;
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [isCopied, setIsCopied] = useState(false);
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);

  useEffect(() => {
    setHasFailed(false);
    return store.watchConnections(setConnections, (error) => {
      console.error(error);
      setHasFailed(true);
    });
  }, [store, attempt]);

  return (
    <div className="accounts-settings__section">
      <h2>AI apps</h2>
      <p>
        Connect an AI app like Claude, and ask it to draw diagrams in your
        account or change the ones you have. When you connect it, you choose
        whether it can use your teams as well.
      </p>
      <label className="accounts-label" htmlFor="accounts-mcp-address">
        Address to connect to
      </label>
      <div className="accounts-settings__row">
        <input
          id="accounts-mcp-address"
          className="accounts-input"
          value={address}
          readOnly
          onFocus={(event) => event.target.select()}
        />
        <button
          type="button"
          className="accounts-button"
          onClick={() =>
            navigator.clipboard.writeText(address).then(
              () => setIsCopied(true),
              // the address can still be selected
              () => {},
            )
          }
        >
          {isCopied ? "Copied" : "Copy"}
        </button>
      </div>
      <details className="accounts-settings__steps">
        <summary>How to connect Claude</summary>
        <ol>
          <li>
            In Claude, open{" "}
            <a
              href="https://claude.ai/customize/connectors"
              target="_blank"
              rel="noreferrer"
            >
              Connectors
            </a>
            , and choose “Add custom connector”.
          </li>
          <li>Paste the address above and add it.</li>
          <li>
            Choose “Connect”. This site opens, where you sign in and choose
            “Allow”.
          </li>
          <li>
            Ask Claude something like “Draw how our sign-up works, in my
            Excalidraw account”.
          </li>
        </ol>
        <p>Other AI apps that support MCP connect with the same address.</p>
      </details>

      <h3>Connected apps</h3>
      {hasFailed ? (
        <>
          <ErrorText>The connected apps couldn't be loaded.</ErrorText>
          <button
            type="button"
            className="accounts-button"
            onClick={() => setAttempt(attempt + 1)}
          >
            Try again
          </button>
        </>
      ) : !connections ? (
        <PlaceholderRows count={1} />
      ) : (
        <ul className="accounts-connections">
          {connections
            .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
            .map((connection) => (
              <li key={connection.id}>
                <div>
                  <strong>{connection.name}</strong>
                  <span className="accounts-hint">
                    From {connection.host}, last used{" "}
                    {formatDate(connection.lastUsedAt)}
                    {teams
                      .filter(({ id }) => connection.teamIds.includes(id))
                      .map(({ name }) => `, also uses “${name}”`)}
                  </span>
                </div>
                <button
                  type="button"
                  className="accounts-button"
                  aria-label={`Disconnect ${connection.name}`}
                  onClick={() => setDisconnecting(connection)}
                >
                  Disconnect
                </button>
              </li>
            ))}
          {!connections.length && (
            <li className="accounts-hint">
              None yet. Apps show up here once you connect them.
            </li>
          )}
        </ul>
      )}

      {disconnecting && (
        <Modal
          title={`Disconnect ${disconnecting.name}?`}
          confirmLabel="Disconnect"
          onConfirm={() => store.deleteConnection(disconnecting.id)}
          onClose={() => setDisconnecting(null)}
        >
          <p>
            It loses access to your drawings right away. What it made stays in
            your account.
          </p>
        </Modal>
      )}
    </div>
  );
};
