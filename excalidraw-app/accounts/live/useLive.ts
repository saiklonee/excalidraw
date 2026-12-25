/**
 * Connects the editor of a shared drawing, or a team's, with others who have it
 * open.
 */
import { restoreElements } from "@excalidraw/excalidraw";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type { CollaboratorPointerUpdate } from "@excalidraw/excalidraw/remoteCursors";
import type {
  AppState,
  Collaborator,
  SocketId,
} from "@excalidraw/excalidraw/types";

import { openChannel } from "./connect";
import { getVersions } from "./merge";
import { LIVE_SAVE_ID_PREFIX, LiveSession, MIN_SAVE_INTERVAL } from "./session";

import type { SceneSaver, SerializedScene } from "../saver";
import type { AccountStore } from "../store";
import type { Drawing, Scene, Share } from "../types";
import type { Versions } from "./merge";

/** how long to wait for a connection before telling that there's none */
const CONNECT_TIMEOUT = 10_000;
/** in a tab in the background, as there's a limited number of connections */
const PAUSE_DELAY = 5 * 60_000;
const RETRY_DELAY = 10_000;
/** how long a draft waits to hear whether its drawing is shared */
const MAX_WAIT_FOR_SHARE = 5000;

/** revision that's older than any */
const NOT_SYNCED = -1;

type SavedScene = { drawing: Drawing; json: string };

export const parseScene = (json: string) => {
  const { elements, appState } = JSON.parse(json);
  return {
    elements: restoreElements(elements, null),
    viewBackgroundColor: (appState?.viewBackgroundColor ??
      getDefaultAppState().viewBackgroundColor) as string,
  };
};

type LiveOptions = {
  store: AccountStore;
  drawingId: string;
  /** `null` if it isn't shared */
  share: Share | null;
  /** the drawing as it is in the account */
  latest: Drawing | null;
  /** the owner, or those of a team who can change its drawings */
  isOwner: boolean;
  memberName: string;
  /** the editor shows the drawing */
  isReady: boolean;
  loaded: { json: string; revision: number; isDraft: boolean };
  getSaver: () => SceneSaver | null;
  getScene: () => Scene;
  applyScene: (
    changes: {
      elements?: OrderedExcalidrawElement[];
      viewBackgroundColor?: string;
    },
    options?: { animateTransforms?: boolean | { collaboratorId: SocketId } },
  ) => void;
  /** a version that was saved elsewhere is now part of the drawing here */
  onMerged: (drawing: Drawing, hasUnsaved: boolean) => void;
  /** others use these images */
  onImages: (ids: FileId[]) => void;
  onCollaborators: (collaborators: Map<SocketId, Collaborator>) => void;
  onPointer: (id: SocketId, update: CollaboratorPointerUpdate) => void;
};

export const useLive = (options: LiveOptions) => {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { store, drawingId, share, latest, isReady, memberName } = options;
  // those in a team draw together without a link
  const isShared = share !== null || store.space === "teams";

  const sessionRef = useRef<LiveSession | null>(null);
  const [openedAt] = useState(Date.now);
  const [isConnected, setIsConnected] = useState(false);
  const [isUnavailable, setIsUnavailable] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  /** what's in the account, as far as it's part of the drawing here */
  const savedRef = useRef<{
    versions: Versions;
    viewBackgroundColor: string | undefined;
  } | null>(null);
  if (!savedRef.current) {
    if (options.loaded.isDraft) {
      savedRef.current = {
        versions: new Map(),
        viewBackgroundColor: undefined,
      };
    } else {
      const { elements, viewBackgroundColor } = parseScene(options.loaded.json);
      savedRef.current = {
        versions: getVersions(elements),
        viewBackgroundColor,
      };
    }
  }
  const syncedRevisionRef = useRef(
    options.loaded.isDraft ? NOT_SYNCED : options.loaded.revision,
  );

  const setSynced = useCallback(
    (
      revision: number,
      saved: { versions: Versions; viewBackgroundColor: string | undefined },
    ) => {
      savedRef.current = saved;
      syncedRevisionRef.current = Math.max(syncedRevisionRef.current, revision);
    },
    [],
  );

  const merge = useCallback(
    (session: LiveSession, { drawing, json }: SavedScene) => {
      const { getSaver, onMerged } = optionsRef.current;
      const saved = parseScene(json);
      const isBaseOfDraft =
        syncedRevisionRef.current === NOT_SYNCED &&
        drawing.revision === getSaver()?.getRevision();
      let hasUnsaved = true;
      if (isBaseOfDraft) {
        session.buildOn(saved);
      } else {
        hasUnsaved = session.mergeLatest(saved);
      }
      setSynced(drawing.revision, session.getSaved());
      onMerged(drawing, hasUnsaved);
    },
    [setSynced],
  );

  const mergingRef = useRef<Promise<void> | null>(null);
  /** Loads the latest version, and merges it if it's new here. */
  const mergeLatest = useCallback((): Promise<void> => {
    const load = async () => {
      const { store, drawingId } = optionsRef.current;
      do {
        const scene = await store.loadScene(drawingId);
        const session = sessionRef.current;
        if (!session || optionsRef.current.drawingId !== drawingId) {
          return;
        }
        if (scene.drawing.revision > syncedRevisionRef.current) {
          merge(session, scene);
        }
        // it may have been saved again meanwhile
      } while (
        (optionsRef.current.latest?.revision ?? 0) > syncedRevisionRef.current
      );
    };
    mergingRef.current ??= load().finally(() => {
      mergingRef.current = null;
    });
    return mergingRef.current;
  }, [merge]);

  // Declared before the effect that ends the saver: on leaving, the last
  // changes are handed over before the saver looks whose turn it is.
  useEffect(() => {
    if (!isReady || !isShared) {
      sessionRef.current = null;
      return;
    }
    const { store, isOwner, memberName, getSaver, getScene } =
      optionsRef.current;
    const canEdit = isOwner || share === "edit";

    const session: LiveSession = new LiveSession({
      openChannel: (handlers) =>
        openChannel(
          {
            place: store,
            drawingId,
            canShare: isOwner,
            share,
            member: { name: memberName, canEdit },
          },
          handlers,
        ),
      canEdit,
      saved: savedRef.current!,
      getScene: () => {
        const { elements, appState } = getScene();
        return {
          elements: elements as readonly OrderedExcalidrawElement[],
          appState: appState as AppState,
        };
      },
      applyElements: (elements, animateTransforms) =>
        optionsRef.current.applyScene({ elements }, { animateTransforms }),
      applyBackground: (viewBackgroundColor) =>
        optionsRef.current.applyScene({ viewBackgroundColor }),
      isImageUploaded: (id) => getSaver()?.isUploaded(id) ?? false,
      uploadImage: async (id) => {
        const image = getScene().files[id];
        const saver = getSaver();
        if (!image || !saver) {
          throw new Error("The image isn't there yet");
        }
        await saver.uploadImage(image);
      },
      onImages: (ids) => optionsRef.current.onImages(ids),
      onSaveNeeded: () => getSaver()?.change(),
      onConnected: async () => {
        setIsConnected(true);
        const drawing = await store.loadDrawing(drawingId);
        if (drawing.revision > syncedRevisionRef.current) {
          await mergeLatest();
        }
      },
      onDisconnected: () => setIsConnected(false),
      onCollaborators: (collaborators) =>
        optionsRef.current.onCollaborators(collaborators),
      onPointer: (id, update) => optionsRef.current.onPointer(id, update),
    });
    sessionRef.current = session;

    return () => {
      session.close();
      setIsConnected(false);
      savedRef.current = session.getSaved();
      // the next one, if any, has to look at what's saved by then
      syncedRevisionRef.current = Math.max(
        NOT_SYNCED,
        syncedRevisionRef.current - 1,
      );
      optionsRef.current.onCollaborators(new Map());
    };
  }, [isReady, isShared, share, drawingId, mergeLatest]);

  useEffect(() => {
    sessionRef.current?.setName(memberName);
  }, [memberName]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session || latest?.id !== drawingId) {
      return;
    }
    const { revision, saveId } = latest;
    if (revision <= syncedRevisionRef.current) {
      return;
    }
    if (
      session.isCaughtUp() &&
      saveId.startsWith(LIVE_SAVE_ID_PREFIX) &&
      revision === syncedRevisionRef.current + 1
    ) {
      // all of it was here already
      syncedRevisionRef.current = revision;
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const tryMerge = () =>
      mergeLatest().catch((error) => {
        console.error(error);
        timer = setTimeout(tryMerge, RETRY_DELAY);
      });
    tryMerge();
    return () => clearTimeout(timer);
  }, [latest, drawingId, isReady, share, mergeLatest]);

  useEffect(() => {
    if (!isShared || !isReady || isConnected || isPaused) {
      setIsUnavailable(false);
      return;
    }
    const timer = setTimeout(() => setIsUnavailable(true), CONNECT_TIMEOUT);
    return () => clearTimeout(timer);
  }, [isShared, isReady, isConnected, isPaused]);

  useEffect(() => {
    if (!isShared) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onVisibilityChange = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") {
        sessionRef.current?.restPointer();
        timer = setTimeout(async () => {
          await optionsRef.current.getSaver()?.flush();
          if (document.visibilityState === "hidden") {
            setIsPaused(true);
            sessionRef.current?.pause();
          }
        }, PAUSE_DELAY);
      } else {
        setIsPaused(false);
        sessionRef.current?.resume();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isShared]);

  /** What the saver needs to know about others. */
  const [saverOptions] = useState(() => ({
    getTurn: () => {
      const { loaded, latest, isOwner, share } = optionsRef.current;
      if (
        loaded.isDraft &&
        !latest &&
        Date.now() - openedAt < MAX_WAIT_FOR_SHARE
      ) {
        return "wait" as const;
      }
      if (!isOwner && share !== "edit") {
        return "saved" as const;
      }
      return sessionRef.current?.getTurn() ?? ("save" as const);
    },
    getMinInterval: () => (sessionRef.current ? MIN_SAVE_INTERVAL : 0),
    createSaveId: () =>
      `${
        sessionRef.current?.isLive() ? LIVE_SAVE_ID_PREFIX : ""
      }${crypto.randomUUID()}`,
    onSaved: (scene: SerializedScene, revision: number) => {
      setSynced(revision, {
        versions: new Map(
          [...scene.versions].filter(([, { isDeleted }]) => !isDeleted),
        ),
        viewBackgroundColor: scene.viewBackgroundColor,
      });
      sessionRef.current?.onSaved(scene);
    },
    onConflict: (saved: SavedScene) => {
      const { store } = optionsRef.current;
      if (!saved.drawing.share && store.space !== "teams") {
        return false;
      }
      if (!sessionRef.current) {
        throw new Error("The drawing was only shared a moment ago");
      }
      merge(sessionRef.current, saved);
      return true;
    },
  }));

  return { sessionRef, isConnected, isUnavailable, saverOptions, setSynced };
};
