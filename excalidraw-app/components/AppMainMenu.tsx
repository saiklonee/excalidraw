import { eyeIcon, loginIcon } from "@excalidraw/excalidraw/components/icons";
import { MainMenu } from "@excalidraw/excalidraw/index";
import React from "react";

import { isDevEnv } from "@excalidraw/common";

import type { Theme } from "@excalidraw/element/types";

import {
  hasSignedInHint,
  isAccountsEnabled,
  isSharingEnabled,
} from "../accounts/config";
import { APP_ROUTES } from "../app_routes";
import { LanguageList } from "../app-language/LanguageList";
import { iconsIcon } from "../icons/IconPanel";
import { slidesIcon } from "../slides/SlidesPanel";

import { saveDebugState } from "./DebugCanvas";

export const AppMainMenu: React.FC<{
  onIconsOpen: () => void;
  onSlidesOpen: () => void;
  onShareDialogOpen: () => void;
  isShareAvailable: boolean;
  theme: Theme | "system";
  refresh: () => void;
}> = React.memo((props) => {
  return (
    <MainMenu>
      {isAccountsEnabled && (
        <MainMenu.Item
          icon={loginIcon}
          onSelect={() => window.location.assign(APP_ROUTES.dashboard)}
        >
          {hasSignedInHint() ? "My drawings" : "Sign in"}
        </MainMenu.Item>
      )}
      <MainMenu.DefaultItems.LoadScene />
      <MainMenu.DefaultItems.SaveToActiveFile />
      <MainMenu.DefaultItems.Export />
      <MainMenu.DefaultItems.SaveAsImage />
      {props.isShareAvailable && isSharingEnabled && (
        <MainMenu.DefaultItems.LiveCollaborationTrigger
          isCollaborating={false}
          onSelect={() => props.onShareDialogOpen()}
        />
      )}
      <MainMenu.Item icon={iconsIcon} onSelect={() => props.onIconsOpen()}>
        Icons
      </MainMenu.Item>
      <MainMenu.Item icon={slidesIcon} onSelect={() => props.onSlidesOpen()}>
        Slides
      </MainMenu.Item>
      <MainMenu.DefaultItems.CommandPalette className="highlighted" />
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.Separator />
      <MainMenu.DefaultItems.Socials />
      {isDevEnv() && (
        <MainMenu.Item
          icon={eyeIcon}
          onSelect={() => {
            if (window.visualDebug) {
              delete window.visualDebug;
              saveDebugState({ enabled: false });
            } else {
              window.visualDebug = { data: [] };
              saveDebugState({ enabled: true });
            }
            props?.refresh();
          }}
        >
          Visual Debug
        </MainMenu.Item>
      )}
      <MainMenu.Separator />
      <MainMenu.DefaultItems.Preferences />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme theme={props.theme} />
      <MainMenu.ItemCustom>
        <LanguageList style={{ width: "100%" }} />
      </MainMenu.ItemCustom>
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
});
