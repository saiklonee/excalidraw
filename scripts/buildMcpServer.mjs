/**
 * Bundles the server AI apps connect to (excalidraw-app/mcp), which api/server.mjs
 * runs on Vercel.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const { parseEnvVariables } = createRequire(import.meta.url)(
  "../packages/excalidraw/env.cjs",
);

const root = fileURLToPath(new URL("..", import.meta.url));
const app = path.join(root, "excalidraw-app");

// as Vite does it for the app
const env = {
  ...parseEnvVariables(path.join(root, ".env.production")),
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name.startsWith("VITE_")),
  ),
  MODE: "production",
  PROD: true,
  DEV: false,
};

await build({
  entryPoints: [path.join(app, "mcp/server.ts")],
  outfile: path.join(app, "dist/server.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  conditions: ["excalidraw-source"],
  define: { "import.meta.env": JSON.stringify(env) },
  // some dependencies are CommonJS, and load Node's modules with `require`
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  plugins: [
    {
      name: "firestore-lite",
      setup: ({ onResolve }) =>
        onResolve({ filter: /^firebase\/firestore$/ }, () => ({
          path: path.join(app, "mcp/firestoreLite.ts"),
        })),
    },
  ],
  logLevel: "info",
});
