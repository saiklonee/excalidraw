import { ExcalidrawAPIProvider } from "@excalidraw/excalidraw";
import { useEffect, useMemo, useState } from "react";

import type { Theme } from "@excalidraw/element/types";

import {
  importUsernameFromLocalStorage,
  saveUsernameToLocalStorage,
} from "../data/localStorage";

import { WHITEBOARD_URL } from "./config";
import { Editor, MEMBER_NAME_MAX_LENGTH } from "./Editor";
import { loadSavedDrawing } from "./EditorPage";
import { db } from "./firebaseAccounts";
import { createStore, DrawingMissingError } from "./store";
import {
  getActionErrorMessage,
  LoadingPage,
  MessagePage,
  NameModal,
} from "./ui";

import type { LoadedDrawing } from "./Editor";

const GUEST_NAME = "Guest";

const NotSharedPage = () => (
  <MessagePage title="This drawing isn't shared anymore">
    <p>
      Its owner turned sharing off or deleted it, or part of the link is
      missing. Ask them for a new link.
    </p>
    <a href={WHITEBOARD_URL}>Open an empty whiteboard</a>
  </MessagePage>
);

const isNotShared = (error: any) =>
  error?.code === "permission-denied" || error instanceof DrawingMissingError;

/** Someone else's drawing, opened with the link they gave. */
export const SharedPage = ({
  ownerId,
  teamId,
  drawingId,
  isPresentation,
  ...themeProps
}: {
  ownerId: string | null;
  /** instead of `ownerId`, for a team's */
  teamId: string | null;
  drawingId: string | null;
  isPresentation: boolean;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const store = useMemo(() => {
    const id = teamId ?? ownerId;
    // Firestore doesn't take a path with "/" in an id
    return id && drawingId && !`${id}${drawingId}`.includes("/")
      ? createStore(db, id, teamId ? "teams" : "users")
      : null;
  }, [ownerId, teamId, drawingId]);
  const [loaded, setLoaded] = useState<LoadedDrawing | null>(null);
  const [error, setError] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);
  const [isClosed, setIsClosed] = useState(false);
  /** `null` until they were asked */
  const [name, setName] = useState(
    () =>
      importUsernameFromLocalStorage()?.slice(0, MEMBER_NAME_MAX_LENGTH) ||
      // nothing in the way of the slides
      (isPresentation ? GUEST_NAME : null),
  );

  useEffect(() => {
    if (!store || !drawingId) {
      return;
    }
    let isCurrent = true;
    setError(null);
    loadSavedDrawing(store, drawingId).then(
      (loaded) => isCurrent && setLoaded(loaded),
      (error) => isCurrent && setError(error),
    );
    return () => {
      isCurrent = false;
    };
  }, [store, drawingId, attempt]);

  if (!store || isClosed || (error && isNotShared(error))) {
    return <NotSharedPage />;
  }
  if (error) {
    return (
      <MessagePage title="Couldn't open this drawing">
        <p>{getActionErrorMessage(error)}</p>
        <button
          type="button"
          className="accounts-button"
          onClick={() => setAttempt((attempt) => attempt + 1)}
        >
          Try again
        </button>
      </MessagePage>
    );
  }
  if (!loaded) {
    return <LoadingPage />;
  }

  const changeName = (name: string) => {
    saveUsernameToLocalStorage(name);
    setName(name);
  };

  if (name === null) {
    return (
      <>
        <LoadingPage />
        <NameModal
          title="What's your name?"
          confirmLabel="Open drawing"
          cancelLabel="Skip"
          maxLength={MEMBER_NAME_MAX_LENGTH}
          onSubmit={async (name) => changeName(name)}
          onClose={() => setName((name) => name ?? GUEST_NAME)}
        />
      </>
    );
  }
  return (
    <ExcalidrawAPIProvider>
      <Editor
        {...themeProps}
        role="guest"
        isPresentation={isPresentation}
        loaded={loaded}
        store={store}
        memberName={name}
        onMemberNameChange={changeName}
        onClosed={() => setIsClosed(true)}
      />
    </ExcalidrawAPIProvider>
  );
};
