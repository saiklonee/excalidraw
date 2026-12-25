import type { FileId } from "@excalidraw/element/types";
import type { BinaryFileData, DataURL } from "@excalidraw/excalidraw/types";

import {
  DRAFT_DELAY,
  MAX_SAVE_DELAY,
  SAVE_DELAY,
  SceneSaver,
} from "../../accounts/saver";
import {
  DrawingMissingError,
  RevisionConflictError,
} from "../../accounts/store";

import type { Draft } from "../../accounts/drafts";
import type { SaveStatus } from "../../accounts/types";

const image: BinaryFileData = {
  id: "img" as FileId,
  mimeType: "image/png",
  dataURL: "data:image/png;base64,AAAA" as DataURL,
  created: 1,
};

type Options = ConstructorParameters<typeof SceneSaver>[0];

const setup = (options: Partial<Options> = {}) => {
  const drafts = new Map<string, Draft>();
  const statuses: SaveStatus["type"][] = [];
  const state = { json: "v0", images: [] as BinaryFileData[], online: true };
  let revision = 1;
  const store = {
    saveScene: vi.fn(async (..._args: any[]) => ++revision),
    saveImage: vi.fn(async () => {}),
    createDrawing: vi.fn(async (..._args: any[]) => "copy"),
    loadScene: vi.fn(
      async (): Promise<any> => ({
        json: "theirs",
        drawing: { revision: 7, imageIds: [] },
      }),
    ),
  };
  const onCopied = vi.fn();
  const saver = new SceneSaver({
    drawing: {
      id: "id",
      name: "Plan",
      parentId: "folder",
      revision: 1,
      previousSaveIds: [],
      uploadedImageIds: [],
    },
    store,
    drafts: {
      set: async (id, draft) => {
        drafts.set(id, draft);
      },
      delete: async (id) => {
        drafts.delete(id);
      },
    },
    serialize: () => ({
      json: state.json,
      imageIds: state.images.map(({ id }) => id),
      images: state.images,
      versions: new Map(),
      viewBackgroundColor: "#ffffff",
    }),
    onStatus: ({ type }) => statuses.push(type),
    onCopied,
    isOnline: () => state.online,
    ...options,
  });
  const change = (json: string) => {
    state.json = json;
    saver.change();
  };
  const savedJSON = () => store.saveScene.mock.calls.map(([, o]) => o.json);
  return { saver, store, state, drafts, statuses, change, savedJSON, onCopied };
};

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("SceneSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("should save once, a while after the last change", async () => {
    const { change, savedJSON, statuses, drafts, saver } = setup();
    change("v1");
    await wait(SAVE_DELAY - 1);
    change("v2");
    await wait(SAVE_DELAY - 1);
    expect(savedJSON()).toEqual([]);
    expect(drafts.get("id")?.json).toBe("v2");
    await wait(1);
    expect(savedJSON()).toEqual(["v2"]);
    expect(statuses).toEqual(["saving", "saved"]);
    expect(saver.hasUnsavedChanges()).toBe(false);
    expect(drafts.size).toBe(0);
    await wait(100_000);
    expect(savedJSON().length).toBe(1);
  });

  it("should save now and then while changes keep coming", async () => {
    const { change, savedJSON } = setup();
    for (let time = 0; time < MAX_SAVE_DELAY + 1000; time += 1000) {
      change(`v${time}`);
      await wait(1000);
    }
    expect(savedJSON().length).toBe(1);
  });

  it("should save a change made during a save, on top of it", async () => {
    const { change, store, savedJSON, drafts, saver } = setup();
    let finish = (_revision: number) => {};
    store.saveScene.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    change("v1");
    await wait(SAVE_DELAY);
    change("v2");
    await wait(SAVE_DELAY * 2);
    expect(savedJSON()).toEqual(["v1"]);
    finish(2);
    await wait(DRAFT_DELAY);
    expect(saver.hasUnsavedChanges()).toBe(true);
    expect(drafts.get("id")).toMatchObject({ json: "v2", baseRevision: 2 });
    await wait(SAVE_DELAY);
    expect(savedJSON()).toEqual(["v1", "v2"]);
    expect(store.saveScene.mock.calls[1][1].baseRevision).toBe(2);
    expect(drafts.size).toBe(0);
  });

  it("should save everything on flush, also during a save", async () => {
    const { change, store, savedJSON, saver } = setup();
    let finish = (_revision: number) => {};
    store.saveScene.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    change("v1");
    await wait(SAVE_DELAY);
    change("v2");
    const flushed = saver.flush();
    finish(2);
    await flushed;
    expect(savedJSON()).toEqual(["v1", "v2"]);
    expect(saver.hasUnsavedChanges()).toBe(false);
  });

  it("should upload an image once, before the drawing", async () => {
    const { change, store, state } = setup();
    state.images = [image];
    change("v1");
    await wait(SAVE_DELAY);
    change("v2");
    await wait(SAVE_DELAY);
    expect(store.saveImage).toHaveBeenCalledTimes(1);
    expect(store.saveImage.mock.invocationCallOrder[0]).toBeLessThan(
      store.saveScene.mock.invocationCallOrder[0],
    );
  });

  it("should keep changes made offline, and save them later", async () => {
    const { change, state, statuses, drafts, savedJSON, saver } = setup();
    state.online = false;
    state.images = [image];
    change("v1");
    await wait(SAVE_DELAY);
    expect(statuses).toEqual(["offline"]);
    expect(drafts.get("id")).toMatchObject({ json: "v1", images: [image] });
    state.online = true;
    saver.retry();
    await wait(0);
    expect(savedJSON()).toEqual(["v1"]);
    expect(statuses[statuses.length - 1]).toBe("saved");
    expect(drafts.size).toBe(0);
  });

  it("should name earlier tries when the answer got lost", async () => {
    const { change, store, statuses, drafts, saver } = setup();
    store.saveScene.mockRejectedValueOnce({ code: "unavailable" });
    change("v1");
    await wait(SAVE_DELAY);
    expect(statuses).toEqual(["saving", "offline"]);
    const { saveId } = store.saveScene.mock.calls[0][1];
    // survives closing the tab
    expect(drafts.get("id")?.previousSaveIds).toEqual([saveId]);
    saver.retry();
    await wait(0);
    expect(store.saveScene.mock.calls[1][1].previousSaveIds).toEqual([saveId]);
  });

  it("should try again by itself after an error", async () => {
    const { change, store, statuses } = setup();
    store.saveScene.mockRejectedValueOnce(new Error("oops"));
    change("v1");
    await wait(SAVE_DELAY);
    expect(statuses).toEqual(["saving", "error"]);
    await wait(60_000);
    expect(statuses[statuses.length - 1]).toBe("saved");
  });

  it("should put its version in a new file if the drawing was changed elsewhere", async () => {
    const { change, store, drafts, onCopied, statuses } = setup();
    store.saveScene.mockRejectedValueOnce(new RevisionConflictError());
    change("mine");
    await wait(SAVE_DELAY);
    const name = "Plan (copy from this device)";
    expect(store.createDrawing).toHaveBeenCalledWith(name, "folder", {
      json: "mine",
      imageIds: [],
    });
    expect(onCopied).toHaveBeenCalledWith({
      id: "copy",
      name,
      reason: "changed",
    });
    expect(statuses[statuses.length - 1]).toBe("saved");
    expect(drafts.size).toBe(0);
    // goes on in the new file
    change("mine 2");
    await wait(SAVE_DELAY);
    expect(store.saveScene.mock.calls[1]).toMatchObject([
      "copy",
      { json: "mine 2", baseRevision: 1 },
    ]);
  });

  it("should not make a copy if both versions are the same", async () => {
    const { change, store } = setup();
    store.saveScene.mockRejectedValueOnce(new RevisionConflictError());
    change("theirs");
    await wait(SAVE_DELAY);
    expect(store.createDrawing).not.toHaveBeenCalled();
    change("mine");
    await wait(SAVE_DELAY);
    expect(store.saveScene.mock.calls[1][1].baseRevision).toBe(7);
  });

  it("should put the drawing back if it was deleted elsewhere", async () => {
    const { change, store, onCopied } = setup();
    store.saveScene.mockRejectedValueOnce(new DrawingMissingError());
    change("mine");
    await wait(SAVE_DELAY);
    expect(onCopied).toHaveBeenCalledWith({
      id: "copy",
      name: "Plan",
      reason: "deleted",
    });
    expect(store.createDrawing).toHaveBeenCalledTimes(1);
  });

  it("should keep the draft if making the copy fails", async () => {
    const { change, store, drafts, saver } = setup();
    store.saveScene.mockRejectedValueOnce(new RevisionConflictError());
    store.createDrawing.mockRejectedValueOnce({ code: "unavailable" });
    change("mine");
    await wait(SAVE_DELAY);
    expect(drafts.get("id")?.json).toBe("mine");
    expect(saver.hasUnsavedChanges()).toBe(true);
  });

  it("should write the draft, but not save, after being disposed", async () => {
    const { change, drafts, saver, savedJSON } = setup();
    change("v1");
    saver.dispose();
    await wait(100_000);
    expect(drafts.get("id")?.json).toBe("v1");
    expect(savedJSON()).toEqual([]);
  });

  it("should bring the images along when a deleted drawing is put back", async () => {
    const { change, store, state } = setup();
    state.images = [image];
    change("v1");
    await wait(SAVE_DELAY);
    store.saveScene.mockRejectedValueOnce(new DrawingMissingError());
    change("v2");
    await wait(SAVE_DELAY);
    expect(store.saveImage).toHaveBeenCalledTimes(2);
    expect(store.createDrawing).toHaveBeenCalledTimes(1);
  });

  describe("in a shared drawing", () => {
    it("should merge what others saved, and save again", async () => {
      const onConflict = vi.fn((_latest: any) => {
        state.json = "merged";
        return true;
      });
      const { change, store, state, savedJSON, onCopied, statuses } = setup({
        onConflict,
      });
      store.saveScene.mockRejectedValueOnce(new RevisionConflictError());
      change("mine");
      await wait(SAVE_DELAY);
      expect(onConflict.mock.calls[0][0].json).toBe("theirs");
      expect(savedJSON()).toEqual(["mine", "merged"]);
      expect(store.saveScene.mock.calls[1][1].baseRevision).toBe(7);
      expect(onCopied).not.toHaveBeenCalled();
      expect(statuses.at(-1)).toBe("saved");
    });

    it("should give up for now if others keep saving", async () => {
      const { change, store, statuses } = setup({ onConflict: () => true });
      store.saveScene.mockRejectedValue(new RevisionConflictError());
      change("mine");
      await wait(SAVE_DELAY);
      expect(store.saveScene.mock.calls.length).toBeLessThan(10);
      expect(statuses.at(-1)).toBe("error");
    });

    it("should leave saving to whose turn it is", async () => {
      let turn: "save" | "wait" | "saved" = "wait";
      const { change, saver, store, statuses, drafts } = setup({
        getTurn: () => turn,
      });
      change("v1");
      await wait(10_000);
      expect(saver.hasUnsavedChanges()).toBe(true);
      turn = "saved";
      await wait(1_000);
      expect(saver.hasUnsavedChanges()).toBe(false);
      expect([statuses.at(-1), drafts.size]).toEqual(["saved", 0]);
      expect(store.saveScene).not.toHaveBeenCalled();
      // e.g. before sharing is turned off
      await saver.flush({ force: true });
      expect(store.saveScene).toHaveBeenCalledTimes(1);
      turn = "save";
      change("v2");
      await wait(SAVE_DELAY);
      expect(store.saveScene).toHaveBeenCalledTimes(2);
    });

    it("should wait a while between saves", async () => {
      const { change, store } = setup({ getMinInterval: () => 10_000 });
      change("v1");
      await wait(SAVE_DELAY);
      change("v2");
      await wait(SAVE_DELAY);
      expect(store.saveScene).toHaveBeenCalledTimes(1);
      await wait(10_000 - SAVE_DELAY);
      expect(store.saveScene).toHaveBeenCalledTimes(2);
    });
  });
});
