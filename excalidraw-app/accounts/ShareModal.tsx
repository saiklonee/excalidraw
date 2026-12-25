import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { useState } from "react";

import { Dialog, ErrorText, getActionErrorMessage, useAction } from "./ui";

import type { KeptVersion, Share } from "./types";

/** what firestore.rules allows */
const CALL_URL_MAX_LENGTH = 500;

const CHOICES: { share: Share | null; label: string }[] = [
  { share: null, label: "Only you" },
  { share: "view", label: "Anyone with the link can view" },
  { share: "comment", label: "Anyone with the link can comment" },
  { share: "edit", label: "Anyone with the link can edit" },
];

const HINTS: Record<Share, string> = {
  view: "They don't need to sign in, and see none of your other drawings.",
  comment:
    "They don't need to sign in. They see each other's comments, and none of your other drawings.",
  edit: "They don't need to sign in, and can change or delete anything in this drawing, but see none of your others.",
};

/** `null` if it isn't a link that others can safely open. */
export const parseCallURL = (text: string): string | null => {
  const trimmed = text.trim();
  try {
    const url = new URL(
      /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
    return url.protocol === "https:" &&
      url.hostname.includes(".") &&
      url.href.length <= CALL_URL_MAX_LENGTH
      ? url.href
      : null;
  } catch {
    return null;
  }
};

/** Voice and screen sharing happen elsewhere, e.g. in Google Meet. */
const CallLink = ({
  callURL,
  onChange,
}: {
  callURL: string | null;
  onChange: (callURL: string | null) => Promise<void>;
}) => {
  const [text, setText] = useState(callURL ?? "");
  const [isInvalid, setIsInvalid] = useState(false);
  const { isBusy, error, run } = useAction();
  const isRemoving = callURL !== null && text.trim() === "";
  return (
    <form
      className="accounts-share__link"
      onSubmit={(event) => {
        event.preventDefault();
        const url = isRemoving ? null : parseCallURL(text);
        setIsInvalid(!isRemoving && !url);
        if (isRemoving || url) {
          run(async () => {
            await onChange(url);
            setText(url ?? "");
          });
        }
      }}
    >
      <label className="accounts-label" htmlFor="accounts-share-call">
        Call link
      </label>
      <div className="accounts-settings__row">
        <input
          id="accounts-share-call"
          className="accounts-input"
          placeholder="Paste a Google Meet or Zoom link"
          autoComplete="off"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setIsInvalid(false);
          }}
        />
        <button
          type="submit"
          className="accounts-button"
          disabled={isBusy || text.trim() === (callURL ?? "")}
        >
          {isRemoving ? "Remove" : "Save"}
        </button>
      </div>
      <ErrorText>
        {isInvalid ? "That isn't a link. Copy it from your call." : error}
      </ErrorText>
      <p className="accounts-hint">
        Everyone who opens the drawing gets a “Join call” button.
      </p>
    </form>
  );
};

const formatDate = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export const ShareModal = ({
  isTeam,
  share,
  link,
  beforeSharing,
  callURL,
  onCallURLChange,
  onShareChange,
  onGoBack,
  onClose,
}: {
  /** its members can open it anyway */
  isTeam: boolean;
  share: Share | null;
  link: string;
  /** from when others could last start to edit */
  beforeSharing: KeptVersion | null;
  callURL: string | null;
  onCallURLChange: (callURL: string | null) => Promise<void>;
  onShareChange: (share: Share | null) => Promise<void>;
  onGoBack: (version: KeptVersion) => Promise<void>;
  onClose: () => void;
}) => {
  /** chosen, and being applied */
  const [pending, setPending] = useState<{ share: Share | null } | null>(null);
  const [isCopied, setIsCopied] = useState(false);
  const [isGoingBack, setIsGoingBack] = useState(false);
  const { isBusy, error, run } = useAction();

  const choose = async (newShare: Share | null) => {
    setPending({ share: newShare });
    setIsCopied(false);
    await run(
      () => onShareChange(newShare),
      (error) => `Sharing hasn't changed. ${getActionErrorMessage(error)}`,
    );
    setPending(null);
  };

  if (isGoingBack && beforeSharing) {
    return (
      <Dialog
        title="Go back to before sharing?"
        isBusy={isBusy}
        onClose={() => setIsGoingBack(false)}
      >
        <p>
          The drawing will be as it was on {formatDate(beforeSharing.createdAt)}
          , for everyone who has it open. You can undo this.
        </p>
        <ErrorText>{error}</ErrorText>
        <div className="accounts-modal__actions">
          <button
            type="button"
            className="accounts-button"
            disabled={isBusy}
            onClick={() => setIsGoingBack(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="accounts-button accounts-button--primary"
            disabled={isBusy}
            onClick={() =>
              run(async () => {
                await onGoBack(beforeSharing);
                onClose();
              })
            }
          >
            {isBusy ? "Please wait…" : "Go back"}
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Share this drawing" isBusy={isBusy} onClose={onClose}>
      <fieldset className="accounts-share__choices" disabled={isBusy}>
        <legend className="accounts-label">Who can open it</legend>
        {CHOICES.map((choice) => (
          <label key={choice.label}>
            <input
              type="radio"
              name="share"
              checked={(pending ?? { share }).share === choice.share}
              onChange={() => choose(choice.share)}
            />
            {!choice.share && isTeam ? "Only the team" : choice.label}
          </label>
        ))}
      </fieldset>
      <div role="status">
        {pending && (
          <p className="accounts-hint">
            {pending.share ? "Turning on sharing…" : "Turning off sharing…"}
          </p>
        )}
      </div>
      <ErrorText>{error}</ErrorText>

      {share && !pending && (
        <div className="accounts-share__link">
          <label className="accounts-label" htmlFor="accounts-share-link">
            Link
          </label>
          <div className="accounts-settings__row">
            <input
              id="accounts-share-link"
              className="accounts-input"
              readOnly
              value={link}
              onFocus={(event) => event.target.select()}
            />
            <button
              type="button"
              className="accounts-button accounts-button--primary"
              onClick={() =>
                run(async () => {
                  await copyTextToSystemClipboard(link);
                  setIsCopied(true);
                })
              }
            >
              {isCopied ? "Copied" : "Copy link"}
            </button>
          </div>
          <p className="accounts-hint">{HINTS[share]}</p>
        </div>
      )}
      {(share || isTeam) && !pending && (
        <CallLink callURL={callURL} onChange={onCallURLChange} />
      )}

      <div className="accounts-modal__actions">
        {beforeSharing && !pending && (
          <button
            type="button"
            className="accounts-button accounts-share__go-back"
            onClick={() => setIsGoingBack(true)}
          >
            Go back to before sharing
          </button>
        )}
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
