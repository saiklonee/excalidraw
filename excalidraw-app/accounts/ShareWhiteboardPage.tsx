import { useCallback, useEffect, useState } from "react";

import { getShareDialogURL, navigate } from "./router";
import { addBrowserDrawing, EMPTY_SCENE } from "./scene";
import { getActionErrorMessage, LoadingPage, MessagePage } from "./ui";

import type { AccountStore } from "./store";

/** set while the drawing is being added, so that it isn't added twice */
let adding: Promise<string> | null = null;

const addDrawing = (store: AccountStore) => {
  adding ??= (async () =>
    (await addBrowserDrawing(store, "From the whiteboard", null)) ??
    store.createDrawing("Untitled", null, EMPTY_SCENE()))().finally(() => {
    adding = null;
  });
  return adding;
};

/**
 * Only drawings of an account can be shared, so this adds the one on the
 * whiteboard, and opens it with the Share dialog.
 */
export const ShareWhiteboardPage = ({ store }: { store: AccountStore }) => {
  const [error, setError] = useState<any>(null);

  const add = useCallback(() => {
    setError(null);
    addDrawing(store).then(
      (id) => navigate(getShareDialogURL(id), { replace: true }),
      (error) => {
        console.error(error);
        setError(error);
      },
    );
  }, [store]);
  useEffect(add, [add]);

  return error ? (
    <MessagePage title="Couldn't save your drawing">
      <p>{getActionErrorMessage(error)}</p>
      <button type="button" className="accounts-button" onClick={add}>
        Try again
      </button>
    </MessagePage>
  ) : (
    <LoadingPage />
  );
};
