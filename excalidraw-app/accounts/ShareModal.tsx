import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { useState } from "react";

import { Dialog, ErrorText, getActionErrorMessage, useAction } from "./ui";

import type { KeptVersion, Share } from "./types";

const CHOICES: { share: Share | null; label: string }[] = [
  { share: null, label: "Only you" },
  { share: "view", label: "Anyone with the link can view" },
  { share: "edit", label: "Anyone with the link can edit" },
];

const formatDate = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

export const ShareModal = ({
  share,
  link,
  beforeSharing,
  onShareChange,
  onGoBack,
  onClose,
}: {
  share: Share | null;
  link: string;
  /** from when others could last start to edit */
  beforeSharing: KeptVersion | null;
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
            {choice.label}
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
          <p className="accounts-hint">
            {share === "edit"
              ? "They don't need to sign in, and can change or delete anything in this drawing, but see none of your others."
              : "They don't need to sign in, and see none of your other drawings."}
          </p>
        </div>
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
