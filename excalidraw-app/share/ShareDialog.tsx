import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { LinkIcon, usersIcon } from "@excalidraw/excalidraw/components/icons";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import { useEffect } from "react";

import {
  hasSignedInHint,
  isSharingEnabled,
  SHARE_WHITEBOARD_URL,
} from "../accounts/config";
import { atom, useAtom } from "../app-jotai";

import "./ShareDialog.scss";

export const isShareDialogOpenAtom = atom(false);

/** Drawings are shared from an account: its pages add this one, and go on. */
const ShareTogether = () => {
  const { t } = useI18n();

  return (
    <>
      <div className="ShareDialog__picker__header">Draw together</div>
      <div className="ShareDialog__picker__description">
        Others open your drawing with a link, and you see each other's changes
        as you make them. They don't need an account.{" "}
        {hasSignedInHint()
          ? "Your drawing is saved to your account first."
          : "You sign in first, so that your drawing is saved."}
      </div>
      <div className="ShareDialog__picker__button">
        <FilledButton
          size="large"
          label={hasSignedInHint() ? "Share this drawing" : "Sign in to share"}
          icon={usersIcon}
          onClick={() => window.location.assign(SHARE_WHITEBOARD_URL)}
        />
      </div>
      <div className="ShareDialog__separator">
        <span>{t("shareDialog.or")}</span>
      </div>
    </>
  );
};

type ShareDialogProps = { onExportToBackend: () => Promise<void> };

const ShareDialogInner = ({
  onExportToBackend,
  onClose,
}: ShareDialogProps & { onClose: () => void }) => {
  const { t } = useI18n();

  return (
    <Dialog size="small" onCloseRequest={onClose} title={false}>
      <div className="ShareDialog">
        {isSharingEnabled && <ShareTogether />}
        <div className="ShareDialog__picker__header">
          {t("exportDialog.link_title")}
        </div>
        <div className="ShareDialog__picker__description">
          {t("exportDialog.link_details")}
        </div>
        <div className="ShareDialog__picker__button">
          <FilledButton
            size="large"
            variant={isSharingEnabled ? "outlined" : "filled"}
            label={t("exportDialog.link_button")}
            icon={LinkIcon}
            onClick={async () => {
              await onExportToBackend();
              onClose();
            }}
          />
        </div>
      </div>
    </Dialog>
  );
};

export const ShareDialog = (props: ShareDialogProps) => {
  const [isOpen, setIsOpen] = useAtom(isShareDialogOpenAtom);
  const { openDialog } = useUIAppState();

  useEffect(() => {
    if (openDialog) {
      setIsOpen(false);
    }
  }, [openDialog, setIsOpen]);

  return isOpen ? (
    <ShareDialogInner {...props} onClose={() => setIsOpen(false)} />
  ) : null;
};
