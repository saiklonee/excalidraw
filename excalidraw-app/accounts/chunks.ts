/**
 * Drawings and images are stored in pieces, because a Firestore document
 * can't be larger than 1 MiB.
 */

/** what firestore.rules allows per chunk (leaves room for the other fields) */
export const CHUNK_BYTES = 900_000;
export const MAX_SCENE_BYTES = 5 * 1024 * 1024;

export class SceneTooLargeError extends Error {
  constructor() {
    super(
      "This drawing is too large to save to your account. Remove some of it, or save it to a file instead.",
    );
    this.name = "SceneTooLargeError";
  }
}

export const splitBytes = (
  bytes: Uint8Array,
  chunkBytes = CHUNK_BYTES,
): Uint8Array[] => {
  const chunks: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += chunkBytes) {
    chunks.push(bytes.slice(start, start + chunkBytes));
  }
  return chunks;
};

export const joinBytes = (
  chunks: readonly Uint8Array[],
): Uint8Array<ArrayBuffer> => {
  const joined = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
};

const pipe = async (
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream,
) => {
  const writer = transform.writable.getWriter();
  // a failure here also rejects the read below, which is the one we report
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});

  const reader = transform.readable.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      return joinBytes(chunks);
    }
    chunks.push(value);
  }
};

export const packScene = async (json: string): Promise<Uint8Array[]> => {
  const compressed = await pipe(
    new TextEncoder().encode(json) as Uint8Array<ArrayBuffer>,
    new CompressionStream("gzip"),
  );
  if (compressed.length > MAX_SCENE_BYTES) {
    throw new SceneTooLargeError();
  }
  return splitBytes(compressed);
};

export const unpackScene = async (
  chunks: readonly Uint8Array[],
): Promise<string> =>
  new TextDecoder().decode(
    await pipe(joinBytes(chunks), new DecompressionStream("gzip")),
  );
