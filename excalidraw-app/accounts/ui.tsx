import React, { useEffect, useId, useRef, useState } from "react";

import { navigate } from "./router";

/** A link between accounts pages, that opens in a new tab when asked to. */
export const PageLink = ({
  href,
  children,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
  <a
    {...props}
    href={href}
    onClick={(event) => {
      if (
        event.button === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        navigate(href);
      }
    }}
  >
    {children}
  </a>
);

const isConnectionError = (error: any) =>
  !navigator.onLine || error?.code === "unavailable";

export const getActionErrorMessage = (error: any) => {
  if (isConnectionError(error)) {
    return "You're offline. Connect to the internet and try again.";
  }
  if (error?.code === "resource-exhausted") {
    return "This site has reached its limit for today. Please try again tomorrow.";
  }
  return "That didn't work. Please try again.";
};

/** Runs `action` and keeps track of whether it's busy or has failed. */
export const useAction = () => {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (
    action: () => Promise<unknown>,
    getMessage: (error: any) => string | null = getActionErrorMessage,
  ) => {
    if (isBusy) {
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      await action();
    } catch (error: any) {
      const message = getMessage(error);
      if (message) {
        console.error(error);
      }
      setError(message);
    } finally {
      setIsBusy(false);
    }
  };

  return { isBusy, error, run };
};

export const ErrorText = ({ children }: { children: string | null }) =>
  children ? (
    <p className="accounts-error" role="alert">
      {children}
    </p>
  ) : null;

/** What dialogs have in common. */
export const Dialog = ({
  title,
  isBusy,
  onClose,
  children,
}: {
  title: string;
  /** it can't be closed meanwhile */
  isBusy: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="accounts-modal"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!isBusy) {
          onClose();
        }
      }}
      // the editor has shortcuts for most keys
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
    </dialog>
  );
};

export const Modal = ({
  title,
  confirmLabel,
  cancelLabel = "Cancel",
  isDanger = false,
  canConfirm = true,
  onConfirm,
  onClose,
  getErrorMessage,
  children,
}: {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  isDanger?: boolean;
  canConfirm?: boolean;
  /** the dialog closes once done, and stays open with a message if it fails */
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
  getErrorMessage?: (error: any) => string | null;
  children: React.ReactNode;
}) => {
  const { isBusy, error, run } = useAction();
  return (
    <Dialog title={title} isBusy={isBusy} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canConfirm) {
            run(async () => {
              await onConfirm();
              onClose();
            }, getErrorMessage);
          }
        }}
      >
        {children}
        <ErrorText>{error}</ErrorText>
        <div className="accounts-modal__actions">
          <button
            type="button"
            className="accounts-button"
            disabled={isBusy}
            onClick={onClose}
          >
            {cancelLabel}
          </button>
          <button
            type="submit"
            className={`accounts-button accounts-button--${
              isDanger ? "danger" : "primary"
            }`}
            disabled={isBusy || !canConfirm}
          >
            {isBusy ? "Please wait…" : confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  );
};

export const NAME_MAX_LENGTH = 200;

export const NameModal = ({
  title,
  confirmLabel,
  cancelLabel,
  initialName = "",
  maxLength = NAME_MAX_LENGTH,
  onSubmit,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  initialName?: string;
  maxLength?: number;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}) => {
  const [name, setName] = useState(initialName);
  const id = useId();
  return (
    <Modal
      title={title}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      canConfirm={!!name.trim()}
      onConfirm={() => onSubmit(name.trim())}
      onClose={onClose}
    >
      <label className="accounts-label" htmlFor={id}>
        Name
      </label>
      <input
        id={id}
        className="accounts-input"
        value={name}
        maxLength={maxLength}
        autoComplete="off"
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        onFocus={(event) => event.target.select()}
        onChange={(event) => setName(event.target.value)}
      />
    </Modal>
  );
};

/** A page with nothing but a message, e.g. "File not found". */
export const MessagePage = ({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) => (
  <main className="accounts-message">
    <h1>{title}</h1>
    {children}
  </main>
);

export const LoadingPage = () => (
  <main className="accounts-message" role="status">
    <p>Loading…</p>
  </main>
);
