import { createMcpHandler } from "@modelcontextprotocol/server";

import { createStore } from "../accounts/store";
import { loadTeam } from "../accounts/teams/teamData";

import { withStore } from "./firebaseUser";
import {
  approveAuthorization,
  describeAuthorization,
  exchangeToken,
  getResourceMetadata,
  getServerMetadata,
  register,
} from "./oauth";
import { createSealer } from "./seal";
import { createServer } from "./tools";

import type { FirebaseEnv } from "./firebaseUser";
import type { IconLibrary } from "./iconLibrary";
import type { Site } from "./oauth";

const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
const MAX_BODY_BYTES = 4_000_000;

const ROUTES: Record<
  string,
  (site: Site, request: Request) => Response | Promise<Response>
> = {
  [`GET ${RESOURCE_METADATA_PATH}`]: getResourceMetadata,
  [`GET ${RESOURCE_METADATA_PATH}/mcp`]: getResourceMetadata,
  "GET /.well-known/oauth-authorization-server": getServerMetadata,
  "POST /oauth/register": register,
  "POST /oauth/request": describeAuthorization,
  "POST /oauth/approve": approveAuthorization,
  "POST /oauth/token": exchangeToken,
};

const askForSignIn = ({ origin }: Site, hadToken: boolean) =>
  Response.json(
    { error: hadToken ? "invalid_token" : "unauthorized" },
    {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": `Bearer ${
          hadToken ? 'error="invalid_token", ' : ""
        }resource_metadata="${origin}${RESOURCE_METADATA_PATH}/mcp"`,
      },
    },
  );

const serveMcp = async (
  site: Site & { icons: IconLibrary },
  request: Request,
) => {
  const [, token] =
    /^Bearer (\S+)$/i.exec(request.headers.get("Authorization") ?? "") ?? [];
  const access = token ? await site.sealer.unseal("access", token) : null;
  if (!access) {
    return askForSignIn(site, !!token);
  }
  return withStore(site.firebase, access, async (store, db) => {
    const connection = await store.useConnection(access.connectionId);
    if (!connection) {
      return askForSignIn(site, true);
    }
    const handler = createMcpHandler(
      () =>
        createServer({
          store,
          loadTeams: async () => {
            const teams = await Promise.all(
              connection.teamIds.map((id) => loadTeam(db, id, access.uid)),
            );
            return teams.flatMap((team) =>
              // they may not be in it anymore
              team ? [{ team, store: createStore(db, team.id, "teams") }] : [],
            );
          },
          icons: site.icons,
          origin: site.origin,
          appName: access.appName,
        }),
      {
        // nothing here changes by itself, so there's nothing to wait for
        maxSubscriptions: 0,
        maxRequestBodySize: MAX_BODY_BYTES,
        onerror: (error) => console.error(error),
      },
    );
    const response = await handler.fetch(request);
    // the store closes once we return, so the answer has to be complete
    const body = await response.arrayBuffer();
    return new Response(body.byteLength ? body : null, response);
  });
};

/** Answers everything on the site that isn't a page or a file. */
export const handleRequest = async (
  request: Request,
  {
    secret,
    firebase,
    icons,
  }: { secret: string; firebase: FirebaseEnv | null; icons: IconLibrary },
): Promise<Response> => {
  if (!secret || !firebase) {
    return Response.json(
      { error: "Connecting AI apps isn't set up on this site" },
      { status: 503 },
    );
  }
  const url = new URL(request.url);
  const origin = `${
    request.headers.get("x-forwarded-proto") ?? url.protocol.slice(0, -1)
  }://${url.host}`;
  const site = {
    origin,
    sealer: await createSealer(secret, origin),
    firebase,
    icons,
  };
  try {
    if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) {
      return Response.json({ error: "Too large" }, { status: 413 });
    }
    if (url.pathname === "/mcp") {
      return await serveMcp(site, request);
    }
    const route = ROUTES[`${request.method} ${url.pathname}`];
    return route
      ? await route(site, request)
      : Response.json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    console.error(error);
    return Response.json(
      { error: "temporarily_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
};
