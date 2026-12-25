/**
 * Serves the built app, and the server for AI apps, as Vercel does: for the
 * browser test (e2e.mjs). `node firebase-accounts/serve.mjs [port]`
 */
/* eslint-disable no-console */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.MCP_SECRET ??= "only for tests";
const { default: server } = await import("../api/server.mjs");

const root = fileURLToPath(new URL("..", import.meta.url));
const build = path.join(root, "excalidraw-app/build");
const { rewrites } = JSON.parse(
  fs.readFileSync(path.join(root, "vercel.json"), "utf8"),
);
const port = Number(process.argv[2] ?? 3000);

const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};

const getDestination = (pathname) =>
  rewrites.find(({ source }) =>
    source.endsWith("/:path*")
      ? pathname.startsWith(source.slice(0, -"/:path*".length))
      : pathname === source,
  )?.destination;

http
  .createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const destination = getDestination(url.pathname);
    if (destination === "/api/server") {
      const chunks = [];
      for await (const chunk of request) {
        chunks.push(chunk);
      }
      const answer = await server.fetch(
        new Request(url, {
          method: request.method,
          headers: request.headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        }),
      );
      response.writeHead(answer.status, Object.fromEntries(answer.headers));
      response.end(Buffer.from(await answer.arrayBuffer()));
      return;
    }
    const name = path.join(
      build,
      path.normalize(destination ?? url.pathname).replace(/^\/$/, "index.html"),
    );
    if (!name.startsWith(build) || !fs.existsSync(name)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": TYPES[path.extname(name)] ?? "application/octet-stream",
    });
    fs.createReadStream(name).pipe(response);
  })
  .listen(port, () => console.log(`http://localhost:${port}`));
