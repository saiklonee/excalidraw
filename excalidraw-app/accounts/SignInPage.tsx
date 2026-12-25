import { APP_ROUTES } from "../app_routes";

import { WHITEBOARD_URL } from "./config";
import {
  getAuthErrorMessage,
  isPopupClosed,
  signInWithGoogle,
} from "./firebaseAccounts";
import { ErrorText, PageLink, useAction } from "./ui";

const GoogleIcon = () => (
  <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

export const SignInPage = ({
  isSharing,
}: {
  /** they want to share the drawing on the whiteboard */
  isSharing: boolean;
}) => {
  const { isBusy, error, run } = useAction();
  return (
    <main className="accounts-sign-in">
      <h1>
        {isSharing
          ? "Sign in to share your drawing"
          : "Sign in to keep your drawings"}
      </h1>
      <p>
        {isSharing
          ? "It's saved to your account first. Those you share it with don't need one."
          : "Your drawings are saved to your account, sorted into folders, and there on every device you use."}
      </p>
      <button
        type="button"
        className="accounts-button accounts-sign-in__google"
        disabled={isBusy}
        onClick={() =>
          run(signInWithGoogle, (error) =>
            isPopupClosed(error) ? null : getAuthErrorMessage(error),
          )
        }
      >
        <GoogleIcon />
        Continue with Google
      </button>
      <ErrorText>{error}</ErrorText>
      <a href={WHITEBOARD_URL}>Draw without an account</a>
      <p className="accounts-hint">
        Only you can open your drawings here, unless you share them. They aren't
        end-to-end encrypted, though. See what's stored in the{" "}
        <PageLink href={APP_ROUTES.privacy}>privacy notes</PageLink>.
      </p>
    </main>
  );
};
