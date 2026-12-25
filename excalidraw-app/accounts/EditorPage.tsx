import { ExcalidrawAPIProvider } from "@excalidraw/excalidraw";
import { useEffect, useState } from "react";

import type { Theme } from "@excalidraw/element/types";

import { Editor } from "./Editor";
import { getDashboardURL } from "./router";
import { DrawingMissingError } from "./store";
import {
  getActionErrorMessage,
  ErrorText,
  LoadingPage,
  MessagePage,
  PageLink,
  useAction,
} from "./ui";

import type { Drafts } from "./drafts";
import type { LoadedDrawing } from "./Editor";
import type { AccountLibrary } from "./library";
import type { AccountStore } from "./store";
import type { Drawing } from "./types";

class InTrashError extends Error {
  constructor() {
    super("The drawing is in the trash");
    this.name = "InTrashError";
  }
}

const loadDrawing = async (
  store: AccountStore,
  /** `null` for those who can't change it */
  drafts: Drafts | null,
  id: string,
): Promise<LoadedDrawing> => {
  // Changes that didn't make it into the account come first. Saving them sorts
  // out whether the drawing was changed elsewhere since.
  const draft = await drafts?.get(id).catch(() => undefined);
  if (draft) {
    const draftImageIds = new Set<string>(draft.images.map(({ id }) => id));
    const otherImageIds = draft.imageIds.filter(
      (imageId) => !draftImageIds.has(imageId),
    );
    return {
      drawing: {
        id,
        name: draft.name,
        parentId: draft.parentId,
        revision: draft.baseRevision,
        previousSaveIds: draft.previousSaveIds,
        uploadedImageIds: otherImageIds,
      },
      json: draft.json,
      images: draft.images,
      accountImageIds: otherImageIds,
      hasUnsavedChanges: true,
      share: null,
    };
  }
  const { drawing, json } = await store.loadScene(id);
  if (await store.isInTrash(drawing)) {
    throw new InTrashError();
  }
  return toLoadedDrawing(drawing, json);
};

export const loadSavedDrawing = async (
  store: AccountStore,
  id: string,
): Promise<LoadedDrawing> => {
  const { drawing, json } = await store.loadScene(id);
  return toLoadedDrawing(drawing, json);
};

const toLoadedDrawing = (drawing: Drawing, json: string): LoadedDrawing => {
  const { id } = drawing;
  return {
    drawing: {
      id,
      name: drawing.name,
      parentId: drawing.parentId,
      revision: drawing.revision,
      previousSaveIds: [],
      uploadedImageIds: drawing.imageIds,
    },
    json,
    images: [],
    accountImageIds: drawing.imageIds,
    hasUnsavedChanges: false,
    share: drawing.share,
  };
};

const InTrashPage = ({
  onRestore,
  dashboardURL,
}: {
  /** for those who can */
  onRestore: (() => Promise<unknown>) | null;
  dashboardURL: string;
}) => {
  const { isBusy, error, run } = useAction();
  return (
    <MessagePage title="This file is in the trash">
      {onRestore ? (
        <>
          <p>Restore it to open it.</p>
          <button
            type="button"
            className="accounts-button accounts-button--primary"
            disabled={isBusy}
            onClick={() => run(onRestore)}
          >
            Restore
          </button>
        </>
      ) : (
        <p>The team's editors can restore it.</p>
      )}
      <ErrorText>{error}</ErrorText>
      <PageLink href={dashboardURL}>Go to your dashboard</PageLink>
    </MessagePage>
  );
};

export const EditorPage = ({
  store,
  accountStore,
  canWrite,
  drafts,
  library,
  isShareDialogOpen,
  initialDrawingId,
  onMoved,
  ...editorProps
}: {
  /** of the account or team that has the drawing */
  store: AccountStore;
  accountStore: AccountStore;
  /** always, but for a team's viewers */
  canWrite: boolean;
  drafts: Drafts;
  library: AccountLibrary;
  initialDrawingId: string;
  /** the drawing goes on as another file */
  onMoved: (initialDrawingId: string, id: string) => void;
  /** what others see if the drawing is shared */
  memberName: string;
  isShareDialogOpen: boolean;
  isPresentation: boolean;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const [drawingId] = useState(initialDrawingId);
  const [loaded, setLoaded] = useState<LoadedDrawing | null>(null);
  const [error, setError] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);
  const dashboardURL = getDashboardURL(
    null,
    store.space === "teams" ? store.id : null,
  );

  useEffect(() => {
    let isCurrent = true;
    setError(null);
    loadDrawing(store, canWrite ? drafts : null, drawingId).then(
      (loaded) => isCurrent && setLoaded(loaded),
      (error) => isCurrent && setError(error),
    );
    return () => {
      isCurrent = false;
    };
  }, [store, canWrite, drafts, drawingId, attempt]);

  if (error instanceof InTrashError) {
    return (
      <InTrashPage
        dashboardURL={dashboardURL}
        onRestore={
          canWrite
            ? async () => {
                await store.restore("drawing", drawingId);
                setAttempt((attempt) => attempt + 1);
              }
            : null
        }
      />
    );
  }
  if (error) {
    const isMissing = error instanceof DrawingMissingError;
    return (
      <MessagePage
        title={isMissing ? "File not found" : "Couldn't open this file"}
      >
        <p>
          {isMissing
            ? "It was deleted, was moved, or belongs to another account."
            : getActionErrorMessage(error)}
        </p>
        {!isMissing && (
          <button
            type="button"
            className="accounts-button"
            onClick={() => setAttempt((attempt) => attempt + 1)}
          >
            Try again
          </button>
        )}
        <PageLink href={dashboardURL}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }
  if (!loaded) {
    return <LoadingPage />;
  }
  return (
    <ExcalidrawAPIProvider>
      <Editor
        {...editorProps}
        loaded={loaded}
        store={store}
        accountStore={accountStore}
        library={library}
        {...(canWrite
          ? {
              role: "owner",
              drafts,
              isShareDialogOpen,
              onMoved: (id) => onMoved(drawingId, id),
            }
          : {
              role: "viewer",
              onClosed: () => setError(new DrawingMissingError()),
            })}
      />
    </ExcalidrawAPIProvider>
  );
};
