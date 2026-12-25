import { z } from "zod";

import type { Sealer } from "./seal";

const MAX_METADATA_BYTES = 20_000;
const METADATA_TIMEOUT = 5000;
const NAME_LENGTH = 60;

/** An AI app asking for access. What it says about itself isn't verified. */
export type Client = { name: string; redirectUris: string[] };

export class ClientError extends Error {
  constructor(
    message: string,
    readonly code: "invalid_client_metadata" | "invalid_redirect_uri",
  ) {
    super(message);
  }
}

const metadataSchema = z.object({
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(20),
});

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
/** they run code, or show something of our own, rather than open an app */
const FORBIDDEN_SCHEMES =
  /^(javascript|data|vbscript|blob|file|filesystem|about|view-source|wss?|ftp):$/;

const parseURL = (value: string) => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const isLoopback = (url: URL) =>
  url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);

const isSafeRedirect = (value: string) => {
  const url = parseURL(value);
  if (!url || url.hash || url.username || url.password) {
    return false;
  }
  return url.protocol === "http:"
    ? isLoopback(url)
    : !FORBIDDEN_SCHEMES.test(url.protocol);
};

const cleanName = (name: string | undefined, redirectUri: string) =>
  name
    // control and direction characters could disguise it
    ?.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .trim()
    .slice(0, NAME_LENGTH)
    .trim() || getRedirectHost(redirectUri);

const toClient = (metadata: unknown): Client => {
  const parsed = metadataSchema.safeParse(metadata);
  if (!parsed.success) {
    throw new ClientError(
      "The app's details aren't valid",
      "invalid_client_metadata",
    );
  }
  const { client_name: name, redirect_uris: redirectUris } = parsed.data;
  if (!redirectUris.every(isSafeRedirect)) {
    throw new ClientError(
      "The app gave a redirect address that isn't allowed",
      "invalid_redirect_uri",
    );
  }
  return { name: cleanName(name, redirectUris[0]), redirectUris };
};

/** Dynamic registration: the id holds the registration itself. */
export const registerClient = async (sealer: Sealer, metadata: unknown) => {
  const client = toClient(metadata);
  return { client, clientId: await sealer.seal("client", client) };
};

const isPublicMetadataURL = (url: URL) =>
  url.protocol === "https:" &&
  !url.port &&
  !url.username &&
  !url.password &&
  !url.hash &&
  url.pathname !== "/" &&
  // a name, not an address or something of our own network
  /^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(url.hostname) &&
  !/\.(local|localhost|internal|intranet|home|lan|arpa)$/.test(url.hostname);

const readLimited = async (response: Response) => {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    bytes += value.length;
    if (bytes > MAX_METADATA_BYTES) {
      await reader.cancel();
      throw new Error("too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text;
};

/** The app's id is the address of a document about it. */
const fetchClient = async (clientId: string) => {
  const url = parseURL(clientId);
  if (!url || !isPublicMetadataURL(url)) {
    return null;
  }
  let metadata;
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(METADATA_TIMEOUT),
    });
    metadata = response.ok ? JSON.parse(await readLimited(response)) : null;
  } catch (error) {
    console.error("Couldn't read an app's metadata", error);
    return null;
  }
  return metadata?.client_id === clientId ? toClient(metadata) : null;
};

export const getClient = async (
  sealer: Sealer,
  clientId: string,
): Promise<Client | null> =>
  clientId.startsWith("https://")
    ? fetchClient(clientId)
    : sealer.unseal("client", clientId);

/** Apps on someone's computer use whichever port is free. */
const withoutLoopbackPort = (value: string) => {
  const url = new URL(value);
  if (isLoopback(url)) {
    url.port = "";
    return url.href;
  }
  return value;
};

export const isRedirectOf = (client: Client, redirectUri: string) =>
  isSafeRedirect(redirectUri) &&
  client.redirectUris.some(
    (allowed) =>
      withoutLoopbackPort(allowed) === withoutLoopbackPort(redirectUri),
  );

/** Where access goes, for people to read. */
export const getRedirectHost = (redirectUri: string) => {
  const url = new URL(redirectUri);
  if (isLoopback(url)) {
    return "an app on this computer";
  }
  return url.protocol === "https:"
    ? url.hostname
    : `the ${url.protocol.slice(0, -1)} app on this device`;
};
