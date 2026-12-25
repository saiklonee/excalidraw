import { loginIcon } from "@excalidraw/excalidraw/components/icons";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import { WelcomeScreen } from "@excalidraw/excalidraw/index";
import React from "react";

import {
  hasSignedInHint,
  isAccountsEnabled,
  isSharingEnabled,
} from "../accounts/config";
import { APP_ROUTES } from "../app_routes";

export const AppWelcomeScreen: React.FC<{
  onShareDialogOpen: () => void;
  isShareAvailable: boolean;
}> = React.memo((props) => {
  const { t } = useI18n();
  return (
    <WelcomeScreen>
      <WelcomeScreen.Hints.MenuHint>
        {t("welcomeScreen.app.menuHint")}
      </WelcomeScreen.Hints.MenuHint>
      <WelcomeScreen.Hints.ToolbarHint />
      <WelcomeScreen.Hints.HelpHint />
      <WelcomeScreen.Center>
        <WelcomeScreen.Center.Logo />
        <WelcomeScreen.Center.Heading>
          {t("welcomeScreen.app.center_heading")}
          <br />
          {t("welcomeScreen.app.center_heading_line2")}
          <br />
          {t("welcomeScreen.app.center_heading_line3")}
        </WelcomeScreen.Center.Heading>
        <WelcomeScreen.Center.Menu>
          <WelcomeScreen.Center.MenuItemLoadScene />
          <WelcomeScreen.Center.MenuItemHelp />
          {props.isShareAvailable && isSharingEnabled && (
            <WelcomeScreen.Center.MenuItemLiveCollaborationTrigger
              onSelect={() => props.onShareDialogOpen()}
            />
          )}
          {isAccountsEnabled && (
            <WelcomeScreen.Center.MenuItem
              icon={loginIcon}
              onSelect={() => window.location.assign(APP_ROUTES.dashboard)}
            >
              {hasSignedInHint() ? "My drawings" : "Sign in"}
            </WelcomeScreen.Center.MenuItem>
          )}
        </WelcomeScreen.Center.Menu>
      </WelcomeScreen.Center>
    </WelcomeScreen>
  );
});
