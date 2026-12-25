import clsx from "clsx";
import { useCallback, useEffect, useMemo, useState } from "react";

import { THEME } from "@excalidraw/excalidraw";

import type { Theme } from "@excalidraw/element/types";

import { APP_ROUTES } from "../app_routes";
import { useHandleAppTheme } from "../useHandleAppTheme";

import { setSignedInHint } from "./config";
import { ConnectPage } from "./ConnectPage";
import { Dashboard } from "./Dashboard";
import { createDrafts } from "./drafts";
import { EditorPage } from "./EditorPage";
import { db, signOutUser, watchUser } from "./firebaseAccounts";
import { createAccountLibrary } from "./library";
import { PrivacyPage } from "./PrivacyPage";
import {
  getDashboardURL,
  getEditURL,
  getOwnPresentationURL,
  navigate,
  useRoute,
} from "./router";
import { SharedPage } from "./SharedPage";
import { ShareWhiteboardPage } from "./ShareWhiteboardPage";
import { SignInPage } from "./SignInPage";
import { createStore } from "./store";
import { LoadingPage, MessagePage, PageLink } from "./ui";

import "./accounts.scss";

import type { User } from "./firebaseAccounts";

const Redirect = ({ href }: { href: string }) => {
  useEffect(() => navigate(href, { replace: true }), [href]);
  return <LoadingPage />;
};

const SignedInPages = ({
  user,
  theme,
  editorTheme,
  onThemeChange,
}: {
  user: User;
  theme: Theme | "system";
  editorTheme: Theme;
  onThemeChange: (theme: Theme | "system") => void;
}) => {
  const route = useRoute();
  const store = useMemo(() => createStore(db, user.uid), [user.uid]);
  const drafts = useMemo(() => createDrafts(user.uid), [user.uid]);
  const library = useMemo(() => createAccountLibrary(store), [store]);
  useEffect(() => {
    const retry = () => {
      library.retry().catch(console.error);
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [library]);

  const [displayName, setDisplayName] = useState(
    user.displayName ?? user.email ?? "",
  );
  useEffect(() => {
    store.getDisplayName().then(
      (name) => name && setDisplayName(name),
      // offline: the name from Google will do
      () => {},
    );
  }, [store]);

  // When the open drawing goes on as a copy, the address changes, but the
  // editor has to stay as it is.
  const [openedIds] = useState(() => new Map<string, string>());
  const onDrawingMoved = useCallback(
    (openedId: string, id: string) => {
      openedIds.set(id, openedId);
      navigate(`${APP_ROUTES.edit}?file=${id}`, { replace: true });
    },
    [openedIds],
  );

  if (route.pathname === APP_ROUTES.shared && route.drawingId) {
    return (
      <Redirect
        href={
          route.isPresentation
            ? getOwnPresentationURL(route.drawingId)
            : getEditURL(route.drawingId)
        }
      />
    );
  }
  if (route.pathname === APP_ROUTES.edit && route.isWhiteboard) {
    return <ShareWhiteboardPage store={store} />;
  }
  if (route.pathname === APP_ROUTES.edit) {
    return route.drawingId ? (
      <EditorPage
        key={openedIds.get(route.drawingId) ?? route.drawingId}
        store={store}
        drafts={drafts}
        library={library}
        initialDrawingId={route.drawingId}
        onMoved={onDrawingMoved}
        memberName={displayName || "Owner"}
        isShareDialogOpen={route.isShareDialog}
        isPresentation={route.isPresentation}
        theme={theme}
        editorTheme={editorTheme}
        onThemeChange={onThemeChange}
      />
    ) : (
      <MessagePage title="File not found">
        <PageLink href={getDashboardURL()}>Go to your dashboard</PageLink>
      </MessagePage>
    );
  }

  return (
    <Dashboard
      user={user}
      store={store}
      drafts={drafts}
      library={library}
      folderId={route.folderId}
      isSettings={route.isSettings}
      isTrash={route.isTrash}
      displayName={displayName}
      onDisplayNameChange={async (name) => {
        await store.setDisplayName(name);
        setDisplayName(name);
      }}
      theme={theme}
      onThemeChange={onThemeChange}
    />
  );
};

const AccountsApp = () => {
  const { editorTheme, appTheme, setAppTheme } = useHandleAppTheme();
  const { pathname, ownerId, drawingId, isWhiteboard, isPresentation } =
    useRoute();
  /** `undefined` until known */
  const [user, setUser] = useState<User | null | undefined>();

  useEffect(
    () =>
      watchUser((user) => {
        setSignedInHint(!!user);
        setUser(user);
      }),
    [],
  );

  let page;
  if (pathname === APP_ROUTES.privacy) {
    page = <PrivacyPage />;
  } else if (user === undefined) {
    page = <LoadingPage />;
  } else if (pathname === APP_ROUTES.shared && user?.uid !== ownerId) {
    page = (
      <SharedPage
        key={`${ownerId}/${drawingId}`}
        ownerId={ownerId}
        drawingId={drawingId}
        isPresentation={isPresentation}
        theme={appTheme}
        editorTheme={editorTheme}
        onThemeChange={setAppTheme}
      />
    );
  } else if (user === null) {
    page = (
      <SignInPage isSharing={pathname === APP_ROUTES.edit && isWhiteboard} />
    );
  } else if (pathname === APP_ROUTES.connect) {
    page = <ConnectPage key={user.uid} user={user} onSignOut={signOutUser} />;
  } else {
    page = (
      <SignedInPages
        key={user.uid}
        user={user}
        theme={appTheme}
        editorTheme={editorTheme}
        onThemeChange={setAppTheme}
      />
    );
  }

  return (
    <div
      className={clsx("accounts", {
        "accounts--dark": editorTheme === THEME.DARK,
      })}
    >
      {page}
    </div>
  );
};

export default AccountsApp;
