import { WHITEBOARD_URL } from "../accounts/config";

/** Links to live drawing on Excalidraw's servers, as this site made before. */
export const isOldRoomLink = (hash: string) =>
  /^#room=[a-zA-Z0-9_-]+,[a-zA-Z0-9_-]+$/.test(hash);

export const OldRoomLinkPage = () => (
  <main
    style={{
      height: "100%",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "1rem",
      fontFamily: "Assistant, system-ui, sans-serif",
      textAlign: "center",
      padding: "1rem",
    }}
  >
    <h1>This link doesn't work anymore</h1>
    <p style={{ maxWidth: "28rem", lineHeight: 1.5 }}>
      Drawing together works differently on this site now. Ask whoever sent you
      the link to open their drawing, press “Share”, and send you the new link.
    </p>
    <button
      type="button"
      onClick={() => window.location.assign(WHITEBOARD_URL)}
    >
      Open the whiteboard
    </button>
  </main>
);
