/**
 * Lets people give an AI app access to their account (OAuth 2.1 with PKCE).
 *
 * The app sends them to our /connect page. If they allow it, the page passes
 * on their Firebase sign-in, which goes to the app encrypted in its tokens:
 * only we can use it, and only while the connection is in their account.
 */
import { z } from "zod";

import {
  ClientError,
  getClient,
  getRedirectHost,
  isRedirectOf,
  registerClient,
} from "./clients";
import { refreshSignIn, SignInGoneError, withStore } from "./firebaseUser";
import { hashVerifier } from "./seal";

import type { FirebaseEnv } from "./firebaseUser";
import type { Sealer } from "./seal";

const CODE_SECONDS = 120;
/** Firebase's token has to last through the request it's used in */
const EXPIRY_MARGIN_SECONDS = 120;
const SCOPES = ["drawings", "offline_access"];

export type Site = {
  /** like `https://example.com` */
  origin: string;
  sealer: Sealer;
  firebase: FirebaseEnv;
};

const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });

const fail = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status);

export const getResource = ({ origin }: Pick<Site, "origin">) =>
  `${origin}/mcp`;

export const getResourceMetadata = (site: Site) =>
  json({
    resource: getResource(site),
    authorization_servers: [site.origin],
    scopes_supported: SCOPES,
    bearer_methods_supported: ["header"],
  });

export const getServerMetadata = ({ origin }: Site) =>
  json({
    issuer: origin,
    authorization_endpoint: `${origin}/connect`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });

export const register = async (site: Site, request: Request) => {
  try {
    const { client, clientId } = await registerClient(
      site.sealer,
      await request.json().catch(() => null),
    );
    return json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  } catch (error) {
    if (error instanceof ClientError) {
      return fail(error.code, error.message);
    }
    throw error;
  }
};

/** What the app asks for in the address of the /connect page. */
const authorizationSchema = z.object({
  client_id: z.string().max(10_000),
  redirect_uri: z.string().max(2000),
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[\w-]{43}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(4000).optional(),
  resource: z.string().optional(),
});

class AuthorizationError extends Error {}

const checkAuthorization = async (site: Site, query: unknown) => {
  const parsed = authorizationSchema.safeParse(
    Object.fromEntries(new URLSearchParams(String(query))),
  );
  if (!parsed.success) {
    throw new AuthorizationError(
      "The app's request to connect is incomplete. Try connecting again from the app.",
    );
  }
  const { client_id, redirect_uri, code_challenge, state, resource } =
    parsed.data;
  if (
    resource &&
    ![site.origin, getResource(site)].includes(resource.replace(/\/$/, ""))
  ) {
    throw new AuthorizationError("The app asked for access to another site.");
  }
  const client = await getClient(site.sealer, client_id).catch((error) => {
    if (error instanceof ClientError) {
      return null;
    }
    throw error;
  });
  if (!client) {
    throw new AuthorizationError(
      "Couldn't find out which app wants to connect. Remove the connection in the app and add it again.",
    );
  }
  if (!isRedirectOf(client, redirect_uri)) {
    throw new AuthorizationError(
      "The app wants access sent to an address that isn't its own, so it can't be connected.",
    );
  }
  return {
    client,
    clientId: client_id,
    redirectUri: redirect_uri,
    host: getRedirectHost(redirect_uri),
    challenge: code_challenge,
    getRedirect: (answer: Record<string, string>) => {
      const url = new URL(redirect_uri);
      const params = {
        ...answer,
        ...(state !== undefined && { state }),
        iss: site.origin,
      };
      for (const [name, value] of Object.entries(params)) {
        url.searchParams.set(name, value);
      }
      return url.href;
    },
  };
};

/** Requests of our own /connect page. */
const handlePageRequest = async <T>(
  site: Site,
  request: Request,
  schema: z.ZodType<T>,
  handle: (body: T) => Promise<unknown>,
) => {
  if (request.headers.get("Origin") !== site.origin) {
    return fail("access_denied", "This only works on our own page", 403);
  }
  const body = schema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return fail("invalid_request", "The request is incomplete");
  }
  try {
    return json(await handle(body.data));
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return fail("invalid_request", error.message);
    }
    if (error instanceof SignInGoneError) {
      return fail("login_required", "Sign in again to connect the app.", 401);
    }
    throw error;
  }
};

export const describeAuthorization = (site: Site, request: Request) =>
  handlePageRequest(
    site,
    request,
    z.object({ query: z.string() }),
    async ({ query }) => {
      const { client, host, getRedirect } = await checkAuthorization(
        site,
        query,
      );
      return {
        name: client.name,
        host,
        cancelUrl: getRedirect({ error: "access_denied" }),
      };
    },
  );

export const approveAuthorization = (site: Site, request: Request) =>
  handlePageRequest(
    site,
    request,
    z.object({
      query: z.string(),
      firebaseToken: z.string().max(5000),
      // someone who isn't in a team gets nowhere with its id
      teamIds: z
        .array(z.string().regex(/^[A-Za-z0-9]{20}$/))
        .max(50)
        .default([]),
    }),
    async ({ query, firebaseToken, teamIds }) => {
      const { client, clientId, redirectUri, host, challenge, getRedirect } =
        await checkAuthorization(site, query);
      const signIn = await refreshSignIn(site.firebase, firebaseToken);
      const connectionId = await withStore(site.firebase, signIn, (store) =>
        store.createConnection(client.name, host, teamIds),
      );
      const code = await site.sealer.seal(
        "code",
        {
          clientId,
          redirectUri,
          challenge,
          connectionId,
          firebaseToken: signIn.refreshToken,
        },
        CODE_SECONDS,
      );
      return { redirectUrl: getRedirect({ code }) };
    },
  );

const issueTokens = async (
  site: Site,
  {
    clientId,
    connectionId,
    generation,
    firebaseToken,
  }: {
    clientId: string;
    connectionId: string;
    generation: number;
    firebaseToken: string;
  },
) => {
  const signIn = await refreshSignIn(site.firebase, firebaseToken);
  const connection = await withStore(site.firebase, signIn, (store) =>
    store.renewConnection(connectionId, generation),
  );
  if (!connection) {
    return fail("invalid_grant", "This app was disconnected");
  }
  const expiresIn = signIn.expiresIn - EXPIRY_MARGIN_SECONDS;
  return json({
    access_token: await site.sealer.seal(
      "access",
      {
        clientId,
        connectionId,
        appName: connection.name,
        uid: signIn.uid,
        idToken: signIn.idToken,
      },
      expiresIn,
    ),
    token_type: "Bearer",
    expires_in: expiresIn,
    refresh_token: await site.sealer.seal("refresh", {
      clientId,
      connectionId,
      generation: connection.generation,
      firebaseToken: signIn.refreshToken,
    }),
    scope: SCOPES.join(" "),
  });
};

export const exchangeToken = async (site: Site, request: Request) => {
  const params = new URLSearchParams(await request.text());
  const get = (name: string) => params.get(name) ?? "";
  try {
    switch (get("grant_type")) {
      case "authorization_code": {
        const code = await site.sealer.unseal("code", get("code"));
        if (
          !code ||
          code.clientId !== get("client_id") ||
          code.redirectUri !== get("redirect_uri") ||
          code.challenge !== (await hashVerifier(get("code_verifier")))
        ) {
          return fail("invalid_grant", "The code isn't valid or has expired");
        }
        return await issueTokens(site, { ...code, generation: 0 });
      }
      case "refresh_token": {
        const token = await site.sealer.unseal("refresh", get("refresh_token"));
        if (!token || token.clientId !== get("client_id")) {
          return fail("invalid_grant", "The refresh token isn't valid");
        }
        return await issueTokens(site, token);
      }
      default:
        return fail("unsupported_grant_type", "Use a code or refresh token");
    }
  } catch (error) {
    if (error instanceof SignInGoneError) {
      return fail("invalid_grant", "The person's sign-in has ended");
    }
    throw error;
  }
};
