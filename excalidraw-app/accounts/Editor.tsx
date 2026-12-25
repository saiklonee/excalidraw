import {
  CaptureUpdateAction,
  Excalidraw,
  MainMenu,
  Region,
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
  share as shareIcon,
} from "@excalidraw/excalidraw/components/icons";
import { OverwriteConfirmDialog } from "@excalidraw/excalidraw/components/OverwriteConfirm/OverwriteConfirm";
import { ShareableLinkDialog } from "@excalidraw/excalidraw/components/ShareableLinkDialog";
import { useHandleLibrary } from "@excalidraw/excalidraw/data/library";
import { t } from "@excalidraw/excalidraw/i18n";
import { hashElementsVersion, isElementLink } from "@excalidraw/element";
import clsx from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  FileId,
  OrderedExcalidrawElement,
  Theme,
} from "@excalidraw/element/types";
import type {
  BinaryFileData,
  Collaborator,
  ExcalidrawImperativeAPI,
  ExcalidrawProps,
  SocketId,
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
import { Slides, SLIDES_SIDEBAR, slidesIcon } from "../slides/SlidesPanel";
import { usePresentation } from "../slides/usePresentation";

import { CommentsMenuItem, CommentsUI } from "./comments/CommentsUI";
import { useComments } from "./comments/useComments";
import { isSharingEnabled } from "./config";
import { LibraryOffer, useLibraryOffer } from "./LibraryOffer";
import { setLiveAccess } from "./live/connect";
import { getVersions, revertElements } from "./live/merge";
import { parseScene, useLive } from "./live/useLive";
import {
  getDashboardURL,
  getEditURL,
  getPresentationURL,
  getSharedURL,
  navigate,
} from "./router";
import { SceneSaver } from "./saver";
import { serializeScene } from "./scene";
import { ShareModal } from "./ShareModal";
import { DrawingMissingError } from "./store";
import { TRASH_DAYS } from "./tree";
import {
  ErrorText,
  getActionErrorMessage,
  Modal,
  NameModal,
  useAction,
} from "./ui";

import type { Drafts } from "./drafts";
import type { OpenDrawing } from "./saver";
import type { AccountLibrary } from "./library";
import type { AccountStore } from "./store";
import type {
  Backup,
  Drawing,
  KeptVersion,
  SaveStatus,
  Scene,
  Share,
} from "./types";

export type LoadedDrawing = {
  drawing: OpenDrawing;
  json: string;
  /** images that are only in the draft */
  images: BinaryFileData[];
  /** images to load from the account */
  accountImageIds: string[];
  /** it's from a draft */
  hasUnsavedChanges: boolean;
  /** `null` if it isn't shared, or that isn't known yet */
  share: Share | null;
};

/** what database.rules.json allows */
export const MEMBER_NAME_MAX_LENGTH = 50;

/** how long leaving waits for the last changes to be saved */
const LEAVE_TIMEOUT = 4000;
/** how soon to look again whether someone's done with what they're drawing */
const BUSY_DELAY = 1000;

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

/**
 * `owner` for one's own drawings, and a team's for those who can change them.
 * `viewer` for the team's other members, and `guest` for whoever has the link:
 * they can change the drawing as well if it's shared for editing.
 */
type EditorProps = {
  loaded: LoadedDrawing;
  /** of the account or team that has the drawing */
  store: AccountStore;
  /** what others see, if the drawing is shared */
  memberName: string;
  /** the link was one that opens straight into the slides */
  isPresentation: boolean;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
} & (
  | {
      role: "owner";
      /** of whoever's signed in */
      accountStore: AccountStore;
      drafts: Drafts;
      library: AccountLibrary;
      onMoved: (id: string) => void;
      isShareDialogOpen: boolean;
    }
  | {
      role: "viewer";
      accountStore: AccountStore;
      library: AccountLibrary;
      /** it was deleted */
      onClosed: () => void;
    }
  | {
      role: "guest";
      onMemberNameChange: (name: string) => void;
      /** it was deleted, or isn't shared anymore */
      onClosed: () => void;
    }
);

export const Editor = (props: EditorProps) => {
  const { loaded, store, memberName, theme, editorTheme, onThemeChange } =
    props;
  const isOwner = props.role === "owner";
  /** they signed in, and it's theirs or their team's */
  const isMember = props.role !== "guest";
  const accountStore = props.role === "guest" ? null : props.accountStore;
  const teamId = store.space === "teams" ? store.id : null;
  // as of the latest render, for what's set up once
  const propsRef = useRef(props);
  propsRef.current = props;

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
  const [dialog, setDialog] = useState<
    "rename" | "leave" | "share" | "memberName" | null
  >(isOwner && props.isShareDialogOpen && isSharingEnabled ? "share" : null);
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

  /** `null` until the editor shows the drawing */
  const sceneRef = useRef<Scene | null>(null);
  const hasChangedRef = useRef(false);
  const [isReady, setIsReady] = useState(false);
  const signatureRef = useRef<string | null>(null);
  const saverRef = useRef<SceneSaver | null>(null);
  /** images that are in the account */
  const savedImageIdsRef = useRef(loaded.accountImageIds);

  /** the drawing as it is in the account, maybe changed elsewhere */
  const [latest, setLatest] = useState<Drawing | null>(null);
  const [handledBackup, setHandledBackup] = useState<number | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const untrash = useAction();

  const isLatest = latest?.id === drawing.id;
  const share = isLatest
    ? latest.share
    : drawing.id === loaded.drawing.id
    ? loaded.share
    : null;
  const canEdit = isOwner || share === "edit";
  const canComment = isMember || share === "edit" || share === "comment";
  /** others may have it open, too */
  const isShared = share !== null || teamId !== null;
  const callURL = isLatest && isShared ? latest.callURL : null;
  /** with a link; also while that is being turned on */
  const isSharedRef = useRef(share !== null);
  isSharedRef.current ||= share !== null;

  const loadImages = useCallback(
    async (ids: readonly string[]) => {
      const loadedIds = excalidrawAPI?.getFiles() ?? {};
      const images = await Promise.all(
        ids
          .filter((id) => !(id in loadedIds))
          .map((id) =>
            (isMember
              ? store.loadImage(id as FileId, drawing.id)
              : store.loadSharedImage(id as FileId, drawing.id)
            ).catch((error) => {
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
    [excalidrawAPI, store, isMember, drawing.id],
  );

  const applyScene = useCallback(
    (
      {
        elements,
        viewBackgroundColor,
      }: {
        elements?: OrderedExcalidrawElement[];
        viewBackgroundColor?: string;
      },
      {
        captureUpdate = CaptureUpdateAction.NEVER,
        animateTransforms,
      }: Pick<
        Parameters<ExcalidrawImperativeAPI["updateScene"]>[0],
        "captureUpdate" | "animateTransforms"
      > = {},
    ) => {
      if (!sceneRef.current) {
        return;
      }
      hasChangedRef.current = true;
      // the editor tells about it only a moment later
      sceneRef.current = {
        ...sceneRef.current,
        ...(elements && { elements }),
        ...(viewBackgroundColor !== undefined && {
          appState: { ...sceneRef.current.appState, viewBackgroundColor },
        }),
      };
      if (excalidrawAPI && !excalidrawAPI.isDestroyed) {
        excalidrawAPI.updateScene({
          elements,
          appState:
            viewBackgroundColor === undefined
              ? undefined
              : { viewBackgroundColor },
          captureUpdate,
          animateTransforms,
        });
        if (elements) {
          sceneRef.current.elements =
            excalidrawAPI.getSceneElementsIncludingDeleted();
        }
      }
    },
    [excalidrawAPI],
  );

  const addSavedImages = (imageIds: readonly string[]) => {
    saverRef.current?.addUploadedImages(imageIds);
    savedImageIdsRef.current = [...savedImageIdsRef.current, ...imageIds];
    loadImages(imageIds);
  };

  const collaboratorsRef = useRef(new Map<SocketId, Collaborator>());
  const live = useLive({
    store,
    drawingId: drawing.id,
    share,
    latest: isLatest ? latest : null,
    isOwner,
    memberName,
    isReady,
    loaded: {
      json: loaded.json,
      revision: loaded.drawing.revision,
      isDraft: loaded.hasUnsavedChanges,
    },
    getSaver: () => saverRef.current,
    getScene: () => sceneRef.current!,
    applyScene,
    onMerged: ({ revision, imageIds }, hasUnsaved) => {
      const saver = saverRef.current;
      if (saver && revision > saver.getRevision()) {
        saver.setSaved(revision, imageIds);
      }
      addSavedImages(imageIds);
      if (!hasUnsaved) {
        // what the editor has next is what's saved, and not a change
        signatureRef.current = null;
      } else if (canEdit) {
        saver?.change();
      }
    },
    onImages: addSavedImages,
    onCollaborators: (collaborators) => {
      collaboratorsRef.current = collaborators;
      if (excalidrawAPI && !excalidrawAPI.isDestroyed) {
        excalidrawAPI.updateScene({ collaborators });
      }
    },
    // straight to the canvas, which plays the movement back smoothly
    onPointer: (id, update) => {
      if (!excalidrawAPI || excalidrawAPI.isDestroyed) {
        return;
      }
      const collaborators = collaboratorsRef.current;
      if (excalidrawAPI.getAppState().collaborators !== collaborators) {
        // e.g. after opening a file, the editor starts over without them
        excalidrawAPI.updateScene({ collaborators });
      }
      excalidrawAPI.updateCollaboratorPointer(id, update);
    },
  });
  const { sessionRef, saverOptions, setSynced } = live;

  useEffect(() => {
    const saver = new SceneSaver({
      drawing: loaded.drawing,
      store: isOwner
        ? store
        : {
            ...store,
            // others can't have one, and are told that it's gone
            createDrawing: () => Promise.reject(new DrawingMissingError()),
          },
      drafts:
        propsRef.current.role === "owner" ? propsRef.current.drafts : null,
      ...saverOptions,
      getImageDrawingId: () =>
        isSharedRef.current ? loaded.drawing.id : undefined,
      // until there's a change in the editor, what was loaded is the latest
      serialize: () => {
        if (sceneRef.current && hasChangedRef.current) {
          return serializeScene(sceneRef.current);
        }
        const { elements, viewBackgroundColor } = parseScene(loaded.json);
        return {
          json: loaded.json,
          versions: getVersions(elements),
          viewBackgroundColor,
          imageIds: [
            ...loaded.accountImageIds,
            ...loaded.images.map(({ id }) => id),
          ],
          images: loaded.images,
        };
      },
      onStatus: setStatus,
      onCopied: ({ id, name, reason }) => {
        isSharedRef.current = false;
        setDrawing({ id, name });
        setNotice(
          reason === "changed"
            ? `This drawing was changed on another device, so your version is now a separate file: “${name}”.`
            : "This drawing was deleted on another device, so your version was saved as a new file.",
        );
        if (propsRef.current.role === "owner") {
          propsRef.current.onMoved(id);
        }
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
        // whoever opens the drawing next gets what others have live
        if (!sessionRef.current?.isListed()) {
          event.preventDefault();
        }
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
      if (hasChangedRef.current) {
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
    ...(props.role !== "guest"
      ? { adapter: props.library }
      : {
          adapter: LibraryIndexedDBAdapter,
          migrationAdapter: LibraryLocalStorageMigrationAdapter,
        }),
  });
  const libraryOffer = useLibraryOffer(
    isOwner && accountStore ? accountStore.id : null,
  );

  useEffect(() => {
    if (excalidrawAPI && loaded.accountImageIds.length) {
      loadImages(loaded.accountImageIds);
    }
  }, [excalidrawAPI, loadImages, loaded]);

  useEffect(
    () =>
      store.watchDrawing(
        drawing.id,
        (latest) => {
          setLatest(latest);
          const { current: props } = propsRef;
          if (
            (props.role === "guest" && !latest?.share) ||
            (props.role === "viewer" && !latest)
          ) {
            props.onClosed();
          }
        },
        (error: any) => {
          console.error(error);
          if (
            propsRef.current.role !== "owner" &&
            error?.code === "permission-denied"
          ) {
            propsRef.current.onClosed();
          }
        },
      ),
    [store, drawing.id],
  );

  // others may rename it
  const latestName = isLatest && (!isOwner || teamId) ? latest.name : null;
  useEffect(() => {
    if (latestName) {
      saverRef.current?.setName(latestName);
      setDrawing((drawing) => ({ ...drawing, name: latestName }));
    }
  }, [latestName]);

  // Shows changes that were saved elsewhere, e.g. by an AI app. If there are
  // changes here that aren't saved yet, saving them sorts it out. For drawings
  // that others may have open it's done in `useLive`.
  const isSaved = status.type === "saved";
  useEffect(() => {
    if (!excalidrawAPI || !isSaved || latest?.id !== drawing.id || isShared) {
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
      const saved = parseScene(scene.json);
      saverRef.current!.setSaved(revision, imageIds);
      setSynced(revision, {
        versions: getVersions(saved.elements),
        viewBackgroundColor: saved.viewBackgroundColor,
      });
      savedImageIdsRef.current = [...savedImageIdsRef.current, ...imageIds];
      // what the editor has next is what's saved, and not a change
      signatureRef.current = null;
      applyScene(saved);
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
  }, [
    excalidrawAPI,
    store,
    drawing.id,
    isSaved,
    isShared,
    latest,
    loadImages,
    applyScene,
    setSynced,
  ]);

  const comments = useComments({
    store,
    drawingId: drawing.id,
    isOn: canComment,
    authorName: memberName,
    commentedAt: isLatest ? latest.commentedAt : null,
    seenStore: accountStore,
  });

  const containerRef = useRef<HTMLDivElement>(null);
  const { isPresenting, present, presentation } = usePresentation(
    excalidrawAPI,
    containerRef,
  );
  useEffect(() => {
    if (isReady && propsRef.current.isPresentation) {
      // full screen takes a click
      present(null, { fullscreen: false });
    }
  }, [isReady, present]);
  /** The buttons in a notice go away once clicked, and the focus with them. */
  const focusEditor = () =>
    containerRef.current?.querySelector<HTMLElement>(".excalidraw")?.focus();

  const wasDialogOpenRef = useRef(false);
  useEffect(() => {
    if (!dialog && wasDialogOpenRef.current) {
      // else shortcuts like copying don't work until the next click
      focusEditor();
    }
    wasDialogOpenRef.current = dialog !== null;
  }, [dialog]);

  /** As a change of theirs, so that it can be undone as well. */
  const goBackTo = (json: string, version: KeptVersion) => {
    if (!sceneRef.current) {
      return;
    }
    applyScene(
      {
        elements: revertElements(
          sceneRef.current.elements as readonly OrderedExcalidrawElement[],
          parseScene(json).elements,
        ),
      },
      { captureUpdate: CaptureUpdateAction.IMMEDIATELY },
    );
    loadImages(version.imageIds);
  };

  const restoreBackup = async (backup: Backup) => {
    setIsRestoring(true);
    try {
      const json = await store.loadBackup(drawing.id, backup.revision);
      goBackTo(json, backup);
      setHandledBackup(backup.revision);
      focusEditor();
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
    sceneRef.current = scene;
    if (!isReady) {
      setIsReady(true);
    }
    sessionRef.current?.syncLocal({ elements, appState });
    const signature = getSignature(scene, savedImageIdsRef.current);
    if (signatureRef.current === null) {
      signatureRef.current = signature;
    } else if (signature !== signatureRef.current && canEdit) {
      signatureRef.current = signature;
      hasChangedRef.current = true;
      setStatus((status) =>
        status.type === "saved" ? { type: "saving" } : status,
      );
      saverRef.current?.change();
    }
  };

  const goBack = useCallback(async () => {
    const saver = saverRef.current;
    if (saver?.hasUnsavedChanges()) {
      const save = async () => {
        await sessionRef.current?.settle();
        await saver.flush();
        if (saver.hasUnsavedChanges()) {
          // it was another's turn, but that takes too long
          await saver.flush({ force: true });
        }
      };
      await Promise.race([
        save(),
        new Promise((resolve) => setTimeout(resolve, LEAVE_TIMEOUT)),
      ]);
      if (saver.hasUnsavedChanges()) {
        setDialog("leave");
        return;
      }
    }
    navigate(getDashboardURL(loaded.drawing.parentId, teamId));
  }, [loaded, teamId, sessionRef]);

  const changeShare = async (newShare: Share | null) => {
    const saver = saverRef.current;
    const session = sessionRef.current;
    if (!saver) {
      return;
    }
    if (newShare) {
      if (newShare !== "edit" && share === "edit") {
        // first where others could still change something
        await setLiveAccess(store, drawing.id, newShare);
      }
      isSharedRef.current = true;
      await saver.flush();
      await store.setShare(drawing.id, newShare);
      // connecting does it as well, but the owner may leave before that
      await setLiveAccess(store, drawing.id, newShare).catch(console.error);
      return;
    }
    if (!teamId) {
      // What others did last has to be in the account before they're shut out.
      // In a team, it stays where the other members have it, too.
      const revision = saver.getRevision();
      await session?.settle();
      await saver.flush({ force: true });
      if (saver.getRevision() === revision) {
        throw new Error("The drawing couldn't be saved");
      }
    }
    // Without a connection to it, sharing can still be turned off: nobody then
    // takes over what's changed there, and the saved drawing is closed.
    await setLiveAccess(store, drawing.id, null).catch(console.error);
    await store.setShare(drawing.id, null);
    isSharedRef.current = false;
  };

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

  const url = isMember
    ? getEditURL(drawing.id, teamId)
    : getSharedURL(store, drawing.id);
  const backup = isOwner && isLatest ? latest.backup : null;
  const isTrashed = isMember && isLatest && latest.trashedAt !== null;
  const shownBackup = backup?.revision !== handledBackup ? backup : null;

  return (
    <div
      className={clsx("accounts-editor", { "is-presenting": isPresenting })}
      ref={containerRef}
    >
      <Excalidraw
        fontProviders={fontProviders}
        initialData={initialData}
        onChange={onChange}
        onPointerUpdate={({ pointer, button, pointersMap }) => {
          // two fingers move the canvas
          if (pointersMap.size < 2) {
            sessionRef.current?.setPointer(pointer, button);
          }
        }}
        isCollaborating={isShared}
        viewModeEnabled={!canEdit || isPresenting}
        name={drawing.name}
        // the default leaves out which file is open
        libraryReturnUrl={encodeURIComponent(`${window.location.origin}${url}`)}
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
        {isMember && (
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
        )}
        <Region area="top-right">
          <Region.Item mobile="hide" collapse="shrink" minWidth={80}>
            <div className="accounts-editor__name">
              {isOwner ? (
                <button
                  type="button"
                  className="accounts-editor__button"
                  title="Rename"
                  onClick={() => setDialog("rename")}
                >
                  <span>{drawing.name}</span>
                </button>
              ) : (
                <span className="accounts-editor__status">
                  <span>{drawing.name}</span>
                </span>
              )}
            </div>
          </Region.Item>
          <Region.Item priority={10}>
            <span className="accounts-editor__status" role="status">
              {canEdit
                ? STATUS_LABELS[status.type]
                : canComment
                ? "View and comment"
                : "View only"}
            </span>
          </Region.Item>
          {callURL && (
            <Region.Item priority={15}>
              <a
                className="accounts-editor__button accounts-editor__call"
                href={callURL}
                title={new URL(callURL).hostname}
                target="_blank"
                rel="noopener noreferrer"
              >
                Join call
              </a>
            </Region.Item>
          )}
          {isOwner && isSharingEnabled && (
            <Region.Item mobile="hide" priority={20}>
              <button
                type="button"
                className="accounts-editor__button accounts-editor__share"
                onClick={() => setDialog("share")}
              >
                {share ? "Shared" : "Share"}
              </button>
            </Region.Item>
          )}
        </Region>
        {excalidrawAPI && canEdit && <Icons excalidrawAPI={excalidrawAPI} />}
        {excalidrawAPI && canComment && (
          <CommentsUI
            excalidrawAPI={excalidrawAPI}
            comments={comments}
            ownerId={store.space === "users" ? store.id : null}
            canModerate={isOwner}
          />
        )}
        {excalidrawAPI && (
          <Slides
            excalidrawAPI={excalidrawAPI}
            canEdit={canEdit}
            getName={() => drawing.name}
            onPresent={present}
            link={
              isSharingEnabled
                ? {
                    url: share
                      ? `${window.location.origin}${getPresentationURL(
                          store,
                          drawing.id,
                        )}`
                      : null,
                    onShare: isOwner ? () => setDialog("share") : undefined,
                  }
                : undefined
            }
          />
        )}
        <MainMenu>
          {isMember && (
            <MainMenu.Item icon={chevronLeftIcon} onSelect={goBack}>
              Back to dashboard
            </MainMenu.Item>
          )}
          {isOwner && (
            <>
              <MainMenu.Item
                icon={pencilIcon}
                onSelect={() => setDialog("rename")}
              >
                Rename file
              </MainMenu.Item>
              {isSharingEnabled && (
                <MainMenu.Item
                  icon={shareIcon}
                  onSelect={() => setDialog("share")}
                >
                  Share
                </MainMenu.Item>
              )}
            </>
          )}
          {!isMember && (
            <MainMenu.Item
              icon={pencilIcon}
              onSelect={() => setDialog("memberName")}
            >
              Change your name
            </MainMenu.Item>
          )}
          <MainMenu.Separator />
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          {canEdit && (
            <MainMenu.Item
              icon={iconsIcon}
              onSelect={() =>
                excalidrawAPI?.toggleSidebar({
                  name: ICONS_SIDEBAR,
                  force: true,
                })
              }
            >
              Icons
            </MainMenu.Item>
          )}
          {excalidrawAPI && canComment && (
            <CommentsMenuItem excalidrawAPI={excalidrawAPI} />
          )}
          <MainMenu.Item
            icon={slidesIcon}
            onSelect={() =>
              excalidrawAPI?.toggleSidebar({
                name: SLIDES_SIDEBAR,
                force: true,
              })
            }
          >
            Slides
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
        {excalidrawAPI && canEdit && (
          <AIComponents excalidrawAPI={excalidrawAPI} />
        )}
        {canEdit && <TTDDialogTrigger />}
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
      {presentation}

      {(status.type === "error" ||
        status.type === "offline" ||
        live.isUnavailable ||
        notice ||
        isTrashed ||
        libraryOffer.items ||
        shownBackup) && (
        <div className="accounts-editor__notices">
          {isTrashed && (
            <div className="accounts-notice" role="status">
              <p>
                This drawing was put in the trash, where it's deleted after{" "}
                {TRASH_DAYS} days.
              </p>
              {isOwner && (
                <button
                  type="button"
                  className="accounts-button"
                  disabled={untrash.isBusy}
                  onClick={() =>
                    untrash.run(() => store.restore("drawing", drawing.id))
                  }
                >
                  Restore
                </button>
              )}
              <ErrorText>{untrash.error}</ErrorText>
            </div>
          )}
          {libraryOffer.items && excalidrawAPI && (
            <LibraryOffer
              items={libraryOffer.items}
              // the editor shows them, and saves them as other changes
              onAdd={(libraryItems) =>
                excalidrawAPI.updateLibrary({ libraryItems, merge: true })
              }
              onClose={() => {
                libraryOffer.close();
                focusEditor();
              }}
            />
          )}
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
                  : isOwner
                  ? "You're offline. Your changes are kept in this browser and will be saved once you're connected."
                  : "You're offline. Keep this page open: your changes will be saved once you're connected."}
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
          {live.isUnavailable && status.type !== "offline" && (
            <div className="accounts-notice" role="status">
              <p>
                {canEdit
                  ? "Live updates aren't available right now. The drawing is still saved, and changes by others show up once they're saved."
                  : "Live updates aren't available right now. Changes show up once they're saved."}
              </p>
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
      {props.role === "guest" && dialog === "memberName" && (
        <NameModal
          title="Your name"
          confirmLabel="Save"
          initialName={memberName}
          maxLength={MEMBER_NAME_MAX_LENGTH}
          onSubmit={async (name) => props.onMemberNameChange(name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "share" && (
        <ShareModal
          share={share}
          isTeam={teamId !== null}
          link={`${window.location.origin}${getSharedURL(store, drawing.id)}`}
          beforeSharing={isLatest ? latest.beforeSharing : null}
          callURL={callURL}
          onCallURLChange={(callURL) => store.setCallURL(drawing.id, callURL)}
          onShareChange={changeShare}
          onGoBack={async (version) => {
            goBackTo(
              await store.loadBeforeSharing(drawing.id, version.revision),
              version,
            );
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "leave" && (
        <Modal
          title="Leave with unsaved changes?"
          confirmLabel="Leave"
          onConfirm={async () =>
            navigate(getDashboardURL(loaded.drawing.parentId, teamId))
          }
          onClose={() => setDialog(null)}
        >
          <p>
            Your latest changes couldn't be saved. They're kept in this browser,
            and saved when you open this file here again.
          </p>
        </Modal>
      )}
    </div>
  );
};
