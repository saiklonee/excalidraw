import { useCallback, useEffect, useState } from "react";

import type { LibraryItems } from "@excalidraw/excalidraw/types";

import { pluralize } from "./items";
import { getLibraryToOffer, setLibraryOffered } from "./library";
import { ErrorText, useAction } from "./ui";

/** `uid` is null where there's nothing to offer it to. */
export const useLibraryOffer = (uid: string | null) => {
  const [items, setItems] = useState<LibraryItems | null>(null);
  useEffect(() => {
    let isCurrent = true;
    if (uid) {
      getLibraryToOffer(uid).then(
        (items) => isCurrent && setItems(items),
        console.error,
      );
    }
    return () => {
      isCurrent = false;
    };
  }, [uid]);

  const close = useCallback(() => {
    if (uid) {
      setLibraryOffered(uid);
    }
    setItems(null);
  }, [uid]);

  return { items, close };
};

/** The browser may be someone else's, so its library isn't just taken over. */
export const LibraryOffer = ({
  items,
  onAdd,
  onClose,
}: {
  items: LibraryItems;
  onAdd: (items: LibraryItems) => Promise<unknown>;
  onClose: () => void;
}) => {
  const { isBusy, error, run } = useAction();
  return (
    <section className="accounts-notice" aria-label="Shape library">
      <p>
        This browser's library has {pluralize(items.length, "item")}. Add{" "}
        {items.length === 1 ? "it" : "them"} to your account, to have your
        library on all your devices?
      </p>
      <button
        type="button"
        className="accounts-button accounts-button--primary"
        disabled={isBusy}
        onClick={() =>
          run(async () => {
            await onAdd(items);
            onClose();
          })
        }
      >
        Add to my account
      </button>
      <button
        type="button"
        className="accounts-button"
        disabled={isBusy}
        onClick={onClose}
      >
        No thanks
      </button>
      <ErrorText>{error}</ErrorText>
    </section>
  );
};
