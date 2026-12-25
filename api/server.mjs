// The server for AI apps, as a Vercel function. vercel.json sends /mcp and what
// signs apps in here. `pnpm build:mcp` makes the bundle.
export { default } from "../excalidraw-app/dist/server.mjs";
