/** What runs on Vercel: bundled by scripts/buildMcpServer.mjs. */
import { ACCOUNTS_FIREBASE_CONFIG } from "../accounts/config";

import { handleRequest } from "./handler";

export default {
  fetch: (request: Request) =>
    handleRequest(request, {
      secret: process.env.MCP_SECRET ?? "",
      firebase: ACCOUNTS_FIREBASE_CONFIG && {
        config: ACCOUNTS_FIREBASE_CONFIG,
        useEmulator: import.meta.env.VITE_APP_ACCOUNTS_EMULATOR === "true",
      },
    }),
};
