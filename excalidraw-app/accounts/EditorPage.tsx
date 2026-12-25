import {
  CaptureUpdateAction,
  Excalidraw,
  ExcalidrawAPIProvider,
  MainMenu,
  Region,
  restoreElements,
  TTDDialogTrigger,
  useExcalidrawAPI,
} from "@excalidraw/excalidraw";
import {
  clearAppStateForDatabase,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";
import { CommandPalette } from "@excalidraw/excalidraw/components/CommandPalette/CommandPalette";
import {
  chevronLeftIcon,
  pencilIcon,
} from "@excalidraw/excalidraw/components/icons";
import { OverwriteConfirmDialog } from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirm";
import { ShareableLinkDialog } from "@excalidraw/excalidraw/components/ShareableLinkDialog";
import { useHandleLibrary } from "@excalidraw/excalidraw/data/library";
import { t } from "@excalidraw/excalidraw/i18n";
import { hashElementsVersion, isElementLink } from "@excalidraw/element";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { FileId, Theme } from "@excalidraw/element/types";
import type {
  BinaryFileData,
  ExcalidrawProps,
} from "@excalidraw/excalidraw/types";

import { useAppLangCode } from "../app-language/language-state";
import { LanguageList } from "../app-language/LanguageList";
import { AIComponents } from "../components/AI";
import { exportToBackend } from "../data";
import { fontProviders } from "../data/googleFonts";
import {
  LibraryIndexedDBAdapter,
  LibraryLocalStorageMigrationAdapter,
} from "../data/LocalData";
import { Icons, ICONS_SIDEBAR, iconsIcon } from "../icons/IconPanel";

import { getDashboardURL, navigate } from "./router";
import { SceneSaver } from "./saver";
import { serializeScene } from "./scene";
import { DrawingMissingError } from "./store";
import {
  getActionErrorMessage,
  LoadingPage,
  MessagePage,
  Modal,
  NameModal,
  PageLink,
} from "./ui";

import type { Drafts } from "./drafts";
import type { OpenDrawing } from "./saver";
import type { AccountStore } from "./store";
import type { Backup, Drawing, SaveStatus, Scene } from "./types";

/** how long leaving waits for the last changes to be saved */
const LEAVE_TIMEOUT = 4000;
/** how soon to look again whether someone's done with what they're drawing */
const BUSY_DELAY = 1000;

type LoadedDrawing = {
  drawing: OpenDrawing;
  json: string;
  /** images that are only in the draft */
  images: BinaryFileData[];
  /** images to load from the account */
  accountImageIds: string[];
  hasUnsavedChanges: boolean;
};

const loadDrawing = async (
  store: AccountStore,
  drafts: Drafts,
  id: string,
): Promise<LoadedDrawing> => {
  // Changes that didn't make it into the account come first. Saving them sorts
  // out whether the drawing was changed elsewhere since.
  const draft = await drafts.get(id).catch(() => undefined);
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
    };
  }
  const { drawing, json } = await store.loadScene(id);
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
  };
};

/** Differs if there's something to save. */
const getSignature = (
  { elements, appState, files }: Scene,
  savedImageIds: readonly string[],
) =>
  JSON.stringify([
    hashElementsVersion(elements),
    clearAppStateForDatabase(appState),
    // an image's data may arrive after its element
    Object.keys(files).filter((id) => !savedImageIds.includes(id)).length,
  ]);

const STATUS_LABELS: Record<SaveStatus["type"], string> = {
  saved: "Saved",
  saving: "Saving…",
  offline: "Offline",
  error: "Couldn't save",
};

const Editor = ({
  loaded,
  store,
  drafts,
  onMoved,
  theme,
  editorTheme,
  onThemeChange,
}: {
  loaded: LoadedDrawing;
  store: AccountStore;
  drafts: Drafts;
  onMoved: (id: string) => void;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const excalidrawAPI = useExcalidrawAPI();
  const [langCode] = useAppLangCode();
  const [drawing, setDrawing] = useState({
    id: loaded.drawing.id,
    name: loaded.drawing.name,
  });
  const [status, setStatus] = useState<SaveStatus>({
    type: loaded.hasUnsavedChanges ? "saving" : "saved",
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"rename" | "leave" | null>(null);
  const [shareableLink, setShareableLink] = useState<string | null>(null);

  const [initialData] = useState(() => {
    const { elements, appState } = JSON.parse(loaded.json);
    return {
      elements,
      appState,
      files: Object.fromEntries(
        loaded.images.map((image) => [image.id, image]),
      ),
      scrollToContent: true,
    };
  });

  const sceneRef = useRef<Scene | null>(null);
  const signatureRef = useRef<string | null>(null);
  const saverRef = useRef<SceneSaver | null>(null);
  /** images that are in the account */
  const savedImageIdsRef = useRef(loaded.accountImageIds);

  /** the drawing as it is in the account, maybe changed elsewhere */
  const [latest, setLatest] = useState<Drawing | null>(null);
  const [handledBackup, setHandledBackup] = useState<number | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  const loadImages = useCallback(
    async (ids: readonly string[]) => {
      const loadedIds = excalidrawAPI?.getFiles() ?? {};
      const images = await Promise.all(
        ids
          .filter((id) => !(id in loadedIds))
          .map((id) =>
            store.loadImage(id as FileId).catch((error) => {
              console.error(error);
              return null;
            }),
          ),
      );
      if (!excalidrawAPI || excalidrawAPI.isDestroyed) {
        return;
      }
      const loadedImages = images.filter((image) => image !== null);
      excalidrawAPI.addFiles(loadedImages);
      if (loadedImages.length < images.length) {
        setNotice(
          "Some images couldn't be loaded. Reload the page to try again.",
        );
      }
    },
    [excalidrawAPI, store],
  );

  useEffect(() => {
    const saver = new SceneSaver({
      drawing: loaded.drawing,
      store,
      drafts,
      // until there's a change in the editor, what was loaded is the latest
      serialize: () =>
        sceneRef.current
          ? serializeScene(sceneRef.current)
          : {
              json: loaded.json,
              imageIds: [
                ...loaded.accountImageIds,
                ...loaded.images.map(({ id }) => id),
              ],
              images: loaded.images,
            },
      onStatus: setStatus,
      onCopied: ({ id, name, reason }) => {
        setDrawing({ id, name });
        setNotice(
          reason === "changed"
            ? `This drawing was changed on another device, so your version is now a separate file: “${name}”.`
            : "This drawing was deleted on another device, so your version was saved as a new file.",
        );
        onMoved(id);
      },
    });
    saverRef.current = saver;
    if (loaded.hasUnsavedChanges) {
      saver.change();
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        saver.flush();
      }
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (saver.hasUnsavedChanges()) {
        saver.flush();
        event.preventDefault();
      }
    };
    window.addEventListener("online", saver.retry);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", saver.retry);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      saver.dispose();
      if (sceneRef.current) {
        saver.flush();
      }
    };
    // the editor is made anew for another drawing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    document.title = drawing.name;
  }, [drawing.name]);

  useHandleLibrary({
    excalidrawAPI,
    adapter: LibraryIndexedDBAdapter,
    migrationAdapter: LibraryLocalStorageMigrationAdapter,
  });

  useEffect(() => {
    if (excalidrawAPI && loaded.accountImageIds.length) {
      loadImages(loaded.accountImageIds);
    }
  }, [excalidrawAPI, loadImages, loaded]);

  useEffect(
    () =>
      store.watchDrawing(drawing.id, setLatest, (error) =>
        console.error(error),
      ),
    [store, drawing.id],
  );

  // Shows changes that were saved elsewhere, e.g. by an AI app. If there are
  // changes here that aren't saved yet, saving them sorts it out.
  const isSaved = status.type === "saved";
  useEffect(() => {
    if (!excalidrawAPI || !isSaved || latest?.id !== drawing.id) {
      return;
    }
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const isOutdated = () => {
      const saver = saverRef.current;
      return (
        isCurrent &&
        !!saver &&
        !saver.hasUnsavedChanges() &&
        latest.revision > saver.getRevision()
      );
    };
    const isDrawing = () => {
      const appState = excalidrawAPI.getAppState();
      return !!(
        appState.editingTextElement ||
        appState.newElement ||
        appState.multiElement ||
        appState.resizingElement ||
        appState.selectedElementsAreBeingDragged ||
        appState.cursorButton === "down"
      );
    };

    const update = async () => {
      if (!isOutdated()) {
        return;
      }
      const scene = await store.loadScene(drawing.id);
      if (!isOutdated()) {
        return;
      }
      if (isDrawing()) {
        timer = setTimeout(tryUpdate, BUSY_DELAY);
        return;
      }
      const { revision, imageIds } = scene.drawing;
      const { elements, appState } = JSON.parse(scene.json);
      saverRef.current!.setSaved(revision, imageIds);
      savedImageIdsRef.current = [...savedImageIdsRef.current, ...imageIds];
      // what the editor has next is what's saved, and not a change
      signatureRef.current = null;
      excalidrawAPI.updateScene({
        elements: restoreElements(elements, null),
        appState: {
          viewBackgroundColor:
            appState?.viewBackgroundColor ??
            getDefaultAppState().viewBackgroundColor,
        },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
      loadImages(imageIds);
    };
    const tryUpdate = () =>
      update().catch((error) => {
        // the next save notices that the drawing was changed
        console.error(error);
      });

    tryUpdate();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [excalidrawAPI, store, drawing.id, isSaved, latest, loadImages]);

  const containerRef = useRef<HTMLDivElement>(null);
  /** The buttons in a notice go away once clicked, and the focus with them. */
  const focusEditor = () =>
    containerRef.current?.querySelector<HTMLElement>(".excalidraw")?.focus();

  const restoreBackup = async (backup: Backup) => {
    if (!excalidrawAPI) {
      return;
    }
    setIsRestoring(true);
    try {
      const json = await store.loadBackup(drawing.id, backup.revision);
      // as a change of theirs, so that it can be undone as well
      excalidrawAPI.updateScene({
        elements: restoreElements(JSON.parse(json).elements, null),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      setHandledBackup(backup.revision);
      focusEditor();
      loadImages(backup.imageIds);
      // the editor tells about the change once it's drawn
      await new Promise((resolve) => setTimeout(resolve, 100));
      await saverRef.current?.flush();
      if (!saverRef.current?.hasUnsavedChanges()) {
        await store.clearBackup(drawing.id, backup.revision);
      }
    } catch (error) {
      console.error(error);
      setNotice(
        `Your version couldn't be restored. ${getActionErrorMessage(error)}`,
      );
    } finally {
      setIsRestoring(false);
    }
  };

  const keepChanges = (backup: Backup) => {
    setHandledBackup(backup.revision);
    focusEditor();
    // if it fails, they're asked again next time
    store
      .clearBackup(drawing.id, backup.revision)
      .catch((error) => console.error(error));
  };

  const onChange: ExcalidrawProps["onChange"] = (elements, appState, files) => {
    if (appState.isLoading) {
      return;
    }
    const scene = { elements, appState, files };
    const signature = getSignature(scene, savedImageIdsRef.current);
    if (signatureRef.current === null) {
      signatureRef.current = signature;
    } else if (signature !== signatureRef.current) {
      signatureRef.current = signature;
      sceneRef.current = scene;
      setStatus((status) =>
        status.type === "saved" ? { type: "saving" } : status,
      );
      saverRef.current?.change();
    }
  };

  const goBack = useCallback(async () => {
    const saver = saverRef.current;
    if (saver?.hasUnsavedChanges()) {
      await Promise.race([
        saver.flush(),
        new Promise((resolve) => setTimeout(resolve, LEAVE_TIMEOUT)),
      ]);
      if (saver.hasUnsavedChanges()) {
        setDialog("leave");
        return;
      }
    }
    navigate(getDashboardURL(loaded.drawing.parentId));
  }, [loaded]);

  const UIOptions = useMemo(
    (): ExcalidrawProps["UIOptions"] => ({
      canvasActions: {
        toggleTheme: true,
        export: {
          onExportToBackend: async (elements, appState, files) => {
            if (!elements.length) {
              throw new Error(t("alerts.cannotExportEmptyCanvas"));
            }
            const { url, errorMessage } = await exportToBackend(
              elements,
              {
                ...appState,
                viewBackgroundColor: appState.exportBackground
                  ? appState.viewBackgroundColor
                  : getDefaultAppState().viewBackgroundColor,
              },
              files,
            );
            if (!url) {
              throw new Error(
                errorMessage ?? t("alerts.couldNotCreateShareableLink"),
              );
            }
            // the link opens on the whiteboard, not in this account
            setShareableLink(`${window.location.origin}/${new URL(url).hash}`);
          },
        },
      },
    }),
    [],
  );

  const backup = latest?.id === drawing.id ? latest.backup : null;
  const shownBackup = backup?.revision !== handledBackup ? backup : null;

  return (
    <div className="accounts-editor" ref={containerRef}>
      <Excalidraw
        fontProviders={fontProviders}
        initialData={initialData}
        onChange={onChange}
        name={drawing.name}
        // the default leaves out which file is open
        libraryReturnUrl={encodeURIComponent(
          `${window.location.origin}/edit?file=${drawing.id}`,
        )}
        UIOptions={UIOptions}
        langCode={langCode}
        detectScroll={false}
        handleKeyboardGlobally={true}
        autoFocus={true}
        theme={editorTheme}
        onThemeChange={onThemeChange}
        onLinkOpen={(element, event) => {
          if (element.link && isElementLink(element.link)) {
            event.preventDefault();
            excalidrawAPI?.setViewport({
              target: element.link,
              fit: "scale-down",
              animation: true,
            });
          }
        }}
      >
        <Region area="top-left">
          <Region.Item mobile="hide">
            <button
              type="button"
              className="accounts-editor__button"
              onClick={goBack}
            >
              {chevronLeftIcon}
              Back to dashboard
            </button>
          </Region.Item>
        </Region>
        <Region area="top-right">
          <Region.Item mobile="hide" collapse="shrink" minWidth={80}>
            <div className="accounts-editor__name">
              <button
                type="button"
                className="accounts-editor__button"
                title="Rename"
                onClick={() => setDialog("rename")}
              >
                <span>{drawing.name}</span>
              </button>
            </div>
          </Region.Item>
          <Region.Item priority={10}>
            <span className="accounts-editor__status" role="status">
              {STATUS_LABELS[status.type]}
            </span>
          </Region.Item>
        </Region>
        {excalidrawAPI && <Icons excalidrawAPI={excalidrawAPI} />}
        <MainMenu>
          <MainMenu.Item icon={chevronLeftIcon} onSelect={goBack}>
            Back to dashboard
          </MainMenu.Item>
          <MainMenu.Item icon={pencilIcon} onSelect={() => setDialog("rename")}>
            Rename file
          </MainMenu.Item>
          <MainMenu.Separator />
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.Item
            icon={iconsIcon}
            onSelect={() =>
              excalidrawAPI?.toggleSidebar({ name: ICONS_SIDEBAR, force: true })
            }
          >
            Icons
          </MainMenu.Item>
          <MainMenu.DefaultItems.CommandPalette className="highlighted" />
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.Preferences />
          <MainMenu.DefaultItems.ToggleTheme allowSystemTheme theme={theme} />
          <MainMenu.ItemCustom>
            <LanguageList style={{ width: "100%" }} />
          </MainMenu.ItemCustom>
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <OverwriteConfirmDialog>
          <OverwriteConfirmDialog.Actions.ExportToImage />
          <OverwriteConfirmDialog.Actions.SaveToDisk />
        </OverwriteConfirmDialog>
        <CommandPalette />
        {excalidrawAPI && <AIComponents excalidrawAPI={excalidrawAPI} />}
        <TTDDialogTrigger />
        {shareableLink && (
          <ShareableLinkDialog
            link={shareableLink}
            onCloseRequest={() => setShareableLink(null)}
            setErrorMessage={(message) =>
              excalidrawAPI?.setToast({ message, closable: true })
            }
          />
        )}
      </Excalidraw>

      {(status.type === "error" ||
        status.type === "offline" ||
        notice ||
        shownBackup) && (
        <div className="accounts-editor__notices">
          {shownBackup && (
            <div className="accounts-notice" role="status">
              <p>{shownBackup.appName} changed this drawing.</p>
              <button
                type="button"
                className="accounts-button"
                disabled={isRestoring}
                onClick={() => restoreBackup(shownBackup)}
              >
                {isRestoring ? "Restoring…" : "Restore my version"}
              </button>
              <button
                type="button"
                className="accounts-button"
                disabled={isRestoring}
                onClick={() => keepChanges(shownBackup)}
              >
                Keep changes
              </button>
            </div>
          )}
          {(status.type === "error" || status.type === "offline") && (
            <div className="accounts-notice" role="alert">
              <p>
                {status.type === "error"
                  ? status.message
                  : "You're offline. Your changes are kept in this browser and will be saved once you're connected."}
              </p>
              <button
                type="button"
                className="accounts-button"
                onClick={() => saverRef.current?.retry()}
              >
                Try again
              </button>
            </div>
          )}
          {notice && (
            <div className="accounts-notice" role="alert">
              <p>{notice}</p>
              <button
                type="button"
                className="accounts-button"
                onClick={() => setNotice(null)}
              >
                OK
              </button>
            </div>
          )}
        </div>
      )}

      {dialog === "rename" && (
        <NameModal
          title="Rename drawing"
          confirmLabel="Rename"
          initialName={drawing.name}
          onSubmit={async (name) => {
            await store.rename("drawing", drawing.id, name);
            saverRef.current?.setName(name);
            setDrawing((drawing) => ({ ...drawing, name }));
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "leave" && (
        <Modal
          title="Leave with unsaved changes?"
          confirmLabel="Leave"
          onConfirm={async () =>
            navigate(getDashboardURL(loaded.drawing.parentId))
          }
          onClose={() => setDialog(null)}
        >
          <p>
            Your latest changes couldn't be saved to your account. They're kept
            in this browser, and saved when you open this file here again.
          </p>
        </Modal>
      )}
    </div>
  );
};

export const EditorPage = ({
  store,
  drafts,
  initialDrawingId,
  onMoved,
  ...editorProps
}: {
  store: AccountStore;
  drafts: Drafts;
  initialDrawingId: string;
  /** the drawing goes on as another file */
  onMoved: (initialDrawingId: string, id: string) => void;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const [drawingId] = useState(initialDrawingId);
  const [loaded, setLoaded] = useState<LoadedDrawing | null>(null);
  const [error, setError] = useState<any>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    setError(null);
    loadDrawing(store, drafts, drawingId).then(
      (loaded) => isCurrent && setLoaded(loaded),
      (error) => isCurrent && setError(error),
    );
    return () => {
      isCurrent = false;
    };
  }, [store, drafts, drawingId, attempt]);

  if (error) {
    const isMissing = error instanceof DrawingMissingError;
    return (
      <MessagePage
        title={isMissing ? "File not found" : "Couldn't open this file"}
      >
        <p>
          {isMissing
            ? "It was deleted, or it belongs to another account."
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
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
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
        drafts={drafts}
        onMoved={(id) => onMoved(drawingId, id)}
      />
    </ExcalidrawAPIProvider>
  );
};
