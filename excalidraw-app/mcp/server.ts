/** What runs on Vercel: bundled by scripts/buildMcpServer.mjs. */
import { ACCOUNTS_FIREBASE_CONFIG } from "../accounts/config";

import { handleRequest } from "./handler";
import { createIconLibrary } from "./iconLibrary";

// from dist/server.mjs
const icons = createIconLibrary(new URL("../build/icons/", import.meta.url));

// ahead of the first search, and to show in the log if they're missing
icons.getCatalog().then(
  (catalog) => console.info(`${catalog.icons.length} icons ready`),
  (error) => console.error("There are no icons", error),
);

export default {
  fetch: (request: Request) =>
    handleRequest(request, {
      secret: process.env.MCP_SECRET ?? "",
      icons,
      firebase: ACCOUNTS_FIREBASE_CONFIG && {
        config: ACCOUNTS_FIREBASE_CONFIG,
        useEmulator: import.meta.env.VITE_APP_ACCOUNTS_EMULATOR === "true",
      },
    }),
};
