import { z } from "zod";

/**
 * The server stores nothing about sign-ins. What it has to remember goes to
 * the AI app, encrypted, as its codes and tokens.
 */
const TYPES = {
  /** an app that registered itself */
  client: z.object({ name: z.string(), redirectUris: z.array(z.string()) }),
  code: z.object({
    clientId: z.string(),
    redirectUri: z.string(),
    challenge: z.string(),
    connectionId: z.string(),
    firebaseToken: z.string(),
  }),
  refresh: z.object({
    clientId: z.string(),
    connectionId: z.string(),
    /** see `renewConnection` */
    generation: z.number(),
    firebaseToken: z.string(),
  }),
  access: z.object({
    clientId: z.string(),
    connectionId: z.string(),
    appName: z.string(),
    uid: z.string(),
    idToken: z.string(),
  }),
};

type Types = typeof TYPES;
export type Sealed<T extends keyof Types> = z.infer<Types[T]>;

const toBase64Url = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64url");

export type Sealer = Awaited<ReturnType<typeof createSealer>>;

/** Tokens are only good at the site (`origin`) they're from. */
export const createSealer = async (secret: string, origin: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  const getParams = (type: keyof Types, iv: Uint8Array<ArrayBuffer>) => ({
    name: "AES-GCM",
    iv,
    // so that one can't be passed off as another
    additionalData: new TextEncoder().encode(`${type} ${origin}`),
  });

  return {
    seal: async <T extends keyof Types>(
      type: T,
      data: Sealed<T>,
      /** forever if left out */
      seconds?: number,
    ): Promise<string> => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const expiresAt = seconds ? Date.now() + seconds * 1000 : null;
      const encrypted = await crypto.subtle.encrypt(
        getParams(type, iv),
        key,
        new TextEncoder().encode(JSON.stringify({ data, expiresAt })),
      );
      return toBase64Url(Buffer.concat([iv, new Uint8Array(encrypted)]));
    },

    /** `null` if it isn't ours, or has expired. */
    unseal: async <T extends keyof Types>(
      type: T,
      sealed: string,
    ): Promise<Sealed<T> | null> => {
      const bytes = new Uint8Array(Buffer.from(sealed, "base64url"));
      try {
        const decrypted = await crypto.subtle.decrypt(
          getParams(type, bytes.slice(0, 12)),
          key,
          bytes.slice(12),
        );
        const { data, expiresAt } = JSON.parse(
          new TextDecoder().decode(decrypted),
        );
        return expiresAt === null || expiresAt > Date.now()
          ? (TYPES[type].parse(data) as Sealed<T>)
          : null;
      } catch {
        return null;
      }
    },
  };
};

export const hashVerifier = async (verifier: string) =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ),
  );
