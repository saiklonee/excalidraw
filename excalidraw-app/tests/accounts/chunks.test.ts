import {
  CHUNK_BYTES,
  joinBytes,
  packScene,
  SceneTooLargeError,
  splitBytes,
  unpackScene,
} from "../../accounts/chunks";

/** doesn't compress well, so it takes up several chunks */
const randomText = (length: number) => {
  let text = "";
  while (text.length < length) {
    text += Math.random().toString(36).slice(2);
  }
  return text.slice(0, length);
};

describe("chunks", () => {
  it("should split and join bytes", () => {
    const bytes = Uint8Array.from({ length: 10 }, (_, index) => index);
    const chunks = splitBytes(bytes, 4);
    expect(chunks.map((chunk) => chunk.length)).toEqual([4, 4, 2]);
    expect([...joinBytes(chunks)]).toEqual([...bytes]);
  });

  it("should give back the same text, non-ASCII included", async () => {
    const json = JSON.stringify({ text: "héllo नमस्ते 🎨" });
    expect(await unpackScene(await packScene(json))).toBe(json);
  });

  it("should keep to the size a chunk may have", async () => {
    const json = randomText(3_000_000);
    const chunks = await packScene(json);
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks.map((chunk) => chunk.length))).toBe(CHUNK_BYTES);
    expect((await unpackScene(chunks)) === json).toBe(true);
  });

  it("should refuse a drawing over the limit", async () => {
    await expect(packScene(randomText(9_000_000))).rejects.toThrow(
      SceneTooLargeError,
    );
  });

  it("should fail on damaged data rather than return part of it", async () => {
    const [chunk] = await packScene(randomText(1000));
    await expect(unpackScene([chunk.slice(0, 200)])).rejects.toThrow();
  });
});
