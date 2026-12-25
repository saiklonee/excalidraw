import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { newElementWith } from "@excalidraw/element";

import type { AppState } from "@excalidraw/excalidraw/types";
import type {
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";

import { getVersions } from "../../accounts/live/merge";
import {
  getKey,
  LiveSession,
  pickSaver,
  TAKE_OVER_DELAY,
} from "../../accounts/live/session";

import type {
  LiveChannel,
  LiveEntry,
  LiveHandlers,
  LiveMember,
} from "../../accounts/live/channel";

const LATENCY = 20;
const later = (action: () => void) => setTimeout(action, LATENCY);

/** Stands in for the Realtime Database and its rules. */
class Room {
  entries = new Map<string, LiveEntry>();
  members = new Map<string, LiveMember>();
  connected = new Map<string, LiveHandlers>();
  channels = new Map<string, LiveChannel>();
  writes = 0;

  private tell(action: (handlers: LiveHandlers) => void) {
    for (const [id, handlers] of this.connected) {
      later(() => this.connected.has(id) && action(handlers));
    }
  }

  private tellMembers() {
    const members = [...this.members.values()];
    this.tell((handlers) => handlers.onMembers(members));
  }

  open(id: string, isOwner: boolean, canEdit: boolean, handlers: LiveHandlers) {
    const connect = () => {
      this.connected.set(id, handlers);
      this.members.set(id, {
        id,
        name: id,
        canEdit,
        isOwner,
        joinedAt: Date.now(),
      });
      const entries = [...this.entries];
      later(() => {
        entries.forEach(([key, entry]) => handlers.onEntry(key, entry));
        handlers.onConnection(true);
      });
      this.tellMembers();
    };
    const disconnect = () => {
      this.connected.delete(id);
      this.members.delete(id);
      this.tellMembers();
      handlers.onConnection(false);
    };
    const channel: LiveChannel = {
      memberId: id,
      setEntry: (key: string, entry: LiveEntry) =>
        new Promise<void>((resolve, reject) =>
          later(() => {
            this.writes++;
            const current = this.entries.get(key);
            if (
              current &&
              (entry.version < current.version ||
                (entry.version === current.version &&
                  entry.nonce > current.nonce))
            ) {
              reject(new Error("refused"));
              return;
            }
            this.entries.set(key, entry);
            this.tell(({ onEntry }) => onEntry(key, entry));
            later(resolve);
          }),
        ),
      removeEntry: async (
        key: string,
        isCovered: (entry: LiveEntry) => boolean,
      ) => {
        later(() => {
          const entry = this.entries.get(key);
          if (entry && isCovered(entry)) {
            this.entries.delete(key);
            this.tell(({ onEntryRemoved }) => onEntryRemoved(key, entry));
          }
        });
      },
      setPointer: (pointer: string) =>
        this.tell(({ onPointer }) => onPointer(id, pointer)),
      setMember: () => {},
      pause: disconnect,
      resume: connect,
      close: () => {
        this.connected.delete(id);
        this.members.delete(id);
        this.tellMembers();
      },
    };
    this.channels.set(id, channel);
    connect();
    return channel;
  }
}

let index = 0;
const box = (id: string, other: Record<string, unknown> = {}) =>
  ({
    ...API.createElement({ type: "rectangle", id, width: 10, height: 10 }),
    index: `a${(index++).toString(36)}`,
    version: 1,
    ...other,
  } as unknown as OrderedExcalidrawElement);

const wait = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);

/** The drawing as it's stored, and everyone who has it open. */
const setup = (initial: OrderedExcalidrawElement[] = []) => {
  const room = new Room();
  const saved = { elements: initial, viewBackgroundColor: "#ffffff" };

  const join = (id: string, { isOwner = false, canEdit = true } = {}) => {
    const scene = {
      elements: saved.elements.map((element) => ({ ...element })),
      appState: {
        ...getDefaultAppState(),
        viewBackgroundColor: saved.viewBackgroundColor,
      } as unknown as AppState,
    };
    const uploaded = new Set<string>();
    const handled = {
      onSaveNeeded: vi.fn(),
      onImages: vi.fn(),
      onCollaborators: vi.fn(),
      onPointer: vi.fn(),
      onApply: vi.fn(),
      onDisconnected: vi.fn(),
      uploadImage: vi.fn(async (_id: FileId): Promise<void> => {}),
    };
    let isFirst = true;
    const session: LiveSession = new LiveSession({
      onConnected: async () => {
        await new Promise((resolve) => setTimeout(resolve, LATENCY));
        if (!isFirst) {
          session.mergeLatest(saved);
        }
        isFirst = false;
      },
      openChannel: (handlers) => room.open(id, isOwner, canEdit, handlers),
      canEdit,
      saved: {
        versions: getVersions(scene.elements),
        viewBackgroundColor: saved.viewBackgroundColor,
      },
      getScene: () => scene,
      applyElements: (elements, animate) => {
        handled.onApply(animate);
        scene.elements = elements;
        // as the editor does
        setTimeout(() => session.syncLocal(scene));
      },
      applyBackground: (viewBackgroundColor) => {
        setTimeout(() => {
          scene.appState = { ...scene.appState, viewBackgroundColor };
          session.syncLocal(scene);
        }, 5);
      },
      isImageUploaded: (id) => uploaded.has(id),
      ...handled,
    });
    return {
      session,
      scene,
      uploaded,
      ...handled,
      add: (...elements: OrderedExcalidrawElement[]) => {
        scene.elements = [...scene.elements, ...elements];
        session.syncLocal(scene);
      },
      change: (id: string, changes: Record<string, unknown>) => {
        scene.elements = scene.elements.map((element) =>
          element.id === id ? newElementWith(element, changes) : element,
        );
        session.syncLocal(scene);
      },
      setBackground: (viewBackgroundColor: string) => {
        scene.appState = { ...scene.appState, viewBackgroundColor };
        session.syncLocal(scene);
      },
      save: () => {
        saved.elements = scene.elements
          .filter((element) => !element.isDeleted)
          .map((element) => ({ ...element }));
        saved.viewBackgroundColor = scene.appState.viewBackgroundColor;
        session.onSaved({
          json: "",
          imageIds: [],
          images: [],
          versions: getVersions(scene.elements),
          viewBackgroundColor: saved.viewBackgroundColor,
        });
      },
      load: () => session.mergeLatest(saved),
      get: () =>
        Object.fromEntries(
          scene.elements
            .filter((element) => !element.isDeleted)
            .map((element) => [element.id, element.x]),
        ),
    };
  };
  return { room, saved, join };
};

describe("a live session", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    index = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("should show changes to others, and to who joins before they're saved", async () => {
    const { room, saved, join } = setup([box("old", { x: 0 })]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    const viewer = join("viewer", { canEdit: false });
    await wait();
    alice.add(box("new", { x: 1 }));
    bob.change("old", { x: 5 });
    await wait();
    const expected = { old: 5, new: 1 };
    for (const person of [alice, bob, viewer, join("late")]) {
      await wait();
      expect(person.get()).toEqual(expected);
    }
    expect(saved.elements).toHaveLength(1);

    // the owner saves for all
    expect(alice.onSaveNeeded).toHaveBeenCalled();
    expect([alice.session.getTurn(), bob.session.getTurn()]).toEqual([
      "save",
      "saved",
    ]);
    alice.save();
    await wait();
    expect(room.entries.size).toBe(0);
    const later = join("later");
    await wait();
    expect(later.get()).toEqual(expected);
  });

  it("should not send anything without a change", async () => {
    const { room, join } = setup([box("a"), box("b")]);
    const alice = join("alice", { isOwner: true });
    join("bob");
    await wait();
    alice.session.syncLocal(alice.scene);
    await wait();
    expect(room.writes).toBe(0);
    // nor pass on what was received
    alice.change("a", { x: 9 });
    await wait(5000);
    expect(room.writes).toBe(1);
  });

  it("should not send what a viewer has", async () => {
    const { room, join } = setup();
    const viewer = join("viewer", { canEdit: false });
    await wait();
    viewer.add(box("a"));
    await wait();
    expect(room.writes).toBe(0);
  });

  it("should end up the same if two change one element at once", async () => {
    for (let round = 0; round < 10; round++) {
      const { room, join } = setup([box("a", { x: 0 })]);
      const alice = join("alice", { isOwner: true });
      const bob = join("bob");
      await wait();
      alice.change("a", { x: 1 });
      bob.change("a", { x: 2 });
      await wait(3000);
      expect(alice.get()).toEqual(bob.get());
      // and not go back and forth
      const { writes } = room;
      await wait(10_000);
      expect(room.writes).toBe(writes);
      alice.save();
      await wait();
      expect(room.entries.size).toBe(0);
    }
  });

  it("should let what's being resized here win, once", async () => {
    const { room, join } = setup([box("a", { x: 0 })]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    const setResizing = (resizingElement: unknown) => {
      bob.scene.appState = {
        ...bob.scene.appState,
        resizingElement,
      } as AppState;
    };
    setResizing(bob.scene.elements[0]);
    for (let x = 1; x <= 5; x++) {
      alice.change("a", { x });
      await wait(200);
    }
    bob.change("a", { x: 100 });
    await wait();
    expect(alice.get()).toEqual({ a: 5 });
    setResizing(null);
    bob.session.syncLocal(bob.scene);
    await wait();
    expect(alice.get()).toEqual({ a: 100 });
    expect(bob.get()).toEqual({ a: 100 });
    const { writes } = room;
    await wait(10_000);
    expect(room.writes).toBe(writes);
  });

  it("should keep deleted what was deleted while someone was offline", async () => {
    const { join, room } = setup([box("a"), box("b"), box("c")]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    bob.session.pause();
    bob.add(box("offline", { x: 3 }));
    alice.change("a", { isDeleted: true });
    await wait();
    alice.save();
    await wait();
    bob.session.resume();
    await wait();
    const expected = ["b", "c", "offline"];
    expect(Object.keys(alice.get()).sort()).toEqual(expected);
    expect(Object.keys(bob.get()).sort()).toEqual(expected);
    expect([...room.entries.keys()]).toEqual(["offline"]);
  });

  it("should agree if one deletes what another changed offline", async () => {
    for (let round = 0; round < 10; round++) {
      const { join } = setup([box("a", { x: 0 })]);
      const alice = join("alice", { isOwner: true });
      const bob = join("bob");
      await wait();
      bob.session.pause();
      bob.change("a", { x: 3 });
      alice.change("a", { isDeleted: true });
      await wait();
      alice.save();
      await wait();
      bob.session.resume();
      await wait();
      expect(bob.get()).toEqual(alice.get());
    }
  });

  it("should merge what an AI app saved, without sending it", async () => {
    const { saved, join, room } = setup([box("a"), box("b")]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    bob.add(box("mine", { x: 7 }));
    await wait();
    const { writes } = room;
    saved.elements = [box("a", { x: 50, version: 2 }), box("app", { x: 60 })];
    saved.viewBackgroundColor = "#ffc9c9";
    for (const person of [alice, bob]) {
      // someone's change isn't saved yet
      expect(person.load()).toBe(true);
    }
    await wait();
    for (const person of [alice, bob]) {
      expect(person.get()).toEqual({ a: 50, app: 60, mine: 7 });
      expect(person.scene.appState.viewBackgroundColor).toBe("#ffc9c9");
    }
    expect(room.writes).toBe(writes);
    alice.save();
    expect(alice.load()).toBe(false);
  });

  it("should share the background", async () => {
    const { join, room, saved } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    bob.setBackground("#a5d8ff");
    await wait();
    expect(alice.scene.appState.viewBackgroundColor).toBe("#a5d8ff");
    alice.setBackground("#ffec99");
    await wait(5000);
    expect(bob.scene.appState.viewBackgroundColor).toBe("#ffec99");
    expect(room.writes).toBe(2);
    alice.save();
    await wait();
    expect(room.entries.size).toBe(0);
    expect(saved.viewBackgroundColor).toBe("#ffec99");
  });

  it("should send an image only once others can load it", async () => {
    const { join } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    let finish = () => {};
    bob.uploadImage.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const image = {
      ...API.createElement({ type: "image", id: "img" }),
      fileId: "file",
      index: "a1",
    } as unknown as OrderedExcalidrawElement;
    bob.add(image, box("other", { x: 1 }));
    await wait();
    expect(Object.keys(alice.get())).toEqual(["other"]);
    // others wouldn't know, so it doesn't count on them
    expect(bob.session.isLive()).toBe(false);
    expect(bob.session.getTurn()).toBe("save");
    bob.uploaded.add("file");
    finish();
    await wait();
    expect(Object.keys(alice.get()).sort()).toEqual(["img", "other"]);
    expect(alice.onImages).toHaveBeenCalledWith(["file"]);
    expect(bob.session.getTurn()).toBe("saved");
  });

  it("should have another save if the one whose turn it is doesn't", async () => {
    const { join } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    bob.add(box("a"));
    await wait(TAKE_OVER_DELAY - 1000);
    expect(bob.onSaveNeeded).not.toHaveBeenCalled();
    await wait(2000);
    expect(bob.onSaveNeeded).toHaveBeenCalledTimes(1);
    expect(bob.session.getTurn()).toBe("save");
    bob.save();
    await wait();
    expect(bob.session.getTurn()).toBe("saved");

    // or once they leave
    bob.add(box("b"));
    await wait();
    alice.session.close();
    await wait();
    expect(bob.onSaveNeeded).toHaveBeenCalledTimes(2);
    expect(bob.session.getTurn()).toBe("save");
  });

  it("should save what everyone left unsaved", async () => {
    const { join, room } = setup();
    const alice = join("alice", { isOwner: true });
    await wait();
    // just before leaving
    alice.add(box("a", { x: 4 }));
    alice.session.close();
    await wait();
    const bob = join("bob");
    await wait();
    expect(bob.get()).toEqual({ a: 4 });
    expect(bob.onSaveNeeded).toHaveBeenCalled();
    bob.save();
    await wait();
    expect(room.entries.size).toBe(0);
  });

  it("should not trip over entries that make no sense", async () => {
    const { join, room } = setup([box("a")]);
    const entry = { version: 1, nonce: 1, json: "{}" };
    room.entries.set("x", { ...entry, json: "{" });
    room.entries.set("y", entry);
    room.entries.set("z", {
      ...entry,
      json: JSON.stringify(box("a", { version: 1 })),
    });
    room.entries.set("%background", { ...entry, json: "5" });
    room.entries.set("b", {
      ...entry,
      json: JSON.stringify(box("b", { versionNonce: 1 })),
    });
    const alice = join("alice", { isOwner: true });
    await wait();
    expect(Object.keys(alice.get()).sort()).toEqual(["a", "b"]);
    alice.save();
    await wait();
    expect(room.entries.size).toBe(0);
  });

  it("should apply what's saved right after it arrived", async () => {
    const { join, room } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    alice.add(box("a", { x: 4 }));
    await wait(100 + LATENCY);
    // both arrive before bob's timer runs
    const handlers = room.connected.get("bob")!;
    const [key, entry] = [...room.entries][0];
    handlers.onEntry(key, entry);
    handlers.onEntryRemoved(key, entry);
    expect(bob.get()).toEqual({ a: 4 });
  });

  it("should delete for others what's gone after opening a file", async () => {
    const { join } = setup([box("a"), box("b")]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    alice.scene.elements = [box("file", { x: 8 })];
    alice.session.syncLocal(alice.scene);
    await wait();
    for (const person of [alice, bob]) {
      expect(person.get()).toEqual({ file: 8 });
    }
  });

  it("should keep the deletions of a draft that builds on what's saved", async () => {
    const { join, saved } = setup([box("a"), box("b"), box("c")]);
    const bob = join("bob");
    const alice = join("alice", { isOwner: true });
    alice.scene.elements = [
      alice.scene.elements[0],
      { ...alice.scene.elements[1], x: 7, version: 2 },
    ];
    alice.session.buildOn(saved);
    await wait();
    expect(Object.keys(bob.get()).sort()).toEqual(["a", "b"]);
    expect(bob.get().b).toBe(7);
  });

  it("should not save again only to clear the list", async () => {
    const { join } = setup();
    const alice = join("alice", { isOwner: true });
    join("bob");
    await wait();
    alice.add(box("a"), box("b"), box("c"));
    await wait();
    alice.onSaveNeeded.mockClear();
    alice.save();
    await wait();
    expect(alice.onSaveNeeded).not.toHaveBeenCalled();
  });

  it("should not count on others for what was refused", async () => {
    const { join, room } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    const { setEntry } = room.channels.get("bob")!;
    room.channels.get("bob")!.setEntry = () => Promise.reject(new Error());
    bob.add(box("a"));
    await wait();
    expect(bob.session.isLive()).toBe(false);
    expect(bob.session.getTurn()).toBe("save");
    room.channels.get("bob")!.setEntry = setEntry;
    await wait(6000);
    bob.session.syncLocal(bob.scene);
    await wait();
    expect(Object.keys(alice.get())).toEqual(["a"]);
    expect(bob.session.getTurn()).toBe("saved");
  });

  it("should show who's there, with the path their pointers take", async () => {
    const { join } = setup();
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    bob.scene.appState.selectedElementIds = { a: true };
    for (let x = 0; x <= 60; x++) {
      bob.session.setPointer({ x, y: 2.001, tool: "pointer" }, "up");
      await wait(16);
    }
    await wait();
    expect([...alice.onCollaborators.mock.lastCall![0].values()]).toEqual([
      { id: "bob", username: "bob", selectedElementIds: { a: true } },
    ]);
    // the list of people is only told anew if it changes
    expect(alice.onCollaborators.mock.calls.length).toBeLessThan(6);

    const updates = alice.onPointer.mock.calls.map(([id, update]) => {
      expect(id).toBe("bob");
      return update;
    });
    // about 30 a second, which together have nearly all of the path
    expect(updates.length).toBeGreaterThan(20);
    expect(updates.length).toBeLessThan(40);
    const samples = updates.flatMap(({ samples }) => samples);
    expect(samples.length).toBeGreaterThan(50);
    expect(samples.every(({ t }, i) => i === 0 || t > samples[i - 1].t)).toBe(
      true,
    );
    expect(updates[updates.length - 1]).toMatchObject({
      pointer: { x: 60, y: 2, tool: "pointer" },
      button: "up",
    });
    // nobody is told of their own
    expect(bob.onPointer).not.toHaveBeenCalled();

    bob.session.close();
    await wait();
    expect(alice.onCollaborators.mock.lastCall![0].size).toBe(0);
  });

  it("should show a pointer right before what it moves", async () => {
    const { join } = setup([box("a", { x: 0 })]);
    const alice = join("alice", { isOwner: true });
    const bob = join("bob");
    await wait();
    const order: string[] = [];
    alice.onPointer.mockImplementation((_id, { pointer }) => {
      order.push(`pointer ${pointer.x}`);
    });
    alice.onApply.mockImplementation(() => order.push("shape"));
    for (let x = 1; x <= 30; x++) {
      bob.session.setPointer({ x, y: 0, tool: "pointer" }, "down");
      bob.change("a", { x });
      await wait(16);
    }
    await wait();
    expect(alice.get()).toEqual({ a: 30 });
    const shapes = order.filter((event) => event === "shape").length;
    // about 30 a second
    expect(shapes).toBeGreaterThan(9);
    expect(alice.onApply).toHaveBeenCalledWith({ collaboratorId: "bob" });
    const withScene = alice.onPointer.mock.calls.filter(
      ([, update]) => update.withScene,
    );
    expect(withScene.length).toBeGreaterThan(9);
    expect(order[order.indexOf("shape") - 1]).toMatch(/^pointer/);
  });

  it("should show a pointer that's there before its owner is", async () => {
    const { room, join } = setup();
    const alice = join("alice", { isOwner: true });
    await wait();
    const handlers = room.connected.get("alice")!;
    const pointer = '{"x":1,"y":2,"tool":"laser","button":"down"}';
    handlers.onPointer("bob", pointer);
    expect(alice.onPointer).not.toHaveBeenCalled();
    join("bob");
    await wait();
    expect(alice.onPointer.mock.calls).toEqual([
      [
        "bob",
        {
          // from a tab with the version before: without samples
          pointer: { x: 1, y: 2, tool: "laser" },
          button: "down",
          samples: [],
          withScene: false,
        },
      ],
    ]);
  });

  it("should not mind pointers that make no sense", async () => {
    const { room, join } = setup();
    const alice = join("alice", { isOwner: true });
    join("bob");
    await wait();
    const { onPointer } = room.connected.get("alice")!;
    for (const json of [
      "",
      "null",
      "[]",
      '{"x":"1","y":2}',
      '{"x":1e999,"y":2}',
    ]) {
      onPointer("bob", json);
    }
    expect(alice.onPointer).not.toHaveBeenCalled();
    onPointer(
      "bob",
      '{"x":1,"y":2,"selected":5,"samples":[[1,2],["a",1,2],[5,1,2],null],"lassoOrigin":{"x":1}}',
    );
    expect(alice.onPointer.mock.lastCall![1]).toEqual({
      pointer: { x: 1, y: 2, tool: "pointer" },
      button: "up",
      samples: [{ t: 5, x: 1, y: 2 }],
      withScene: false,
    });
  });

  it("should let the owner save, else who came first and can edit", () => {
    const member = (
      id: string,
      joinedAt: number,
      other: Partial<LiveMember> = {},
    ) => ({ id, name: id, joinedAt, canEdit: true, isOwner: false, ...other });
    const viewer = member("viewer", 1, { canEdit: false });
    expect(pickSaver([viewer])).toBe(undefined);
    expect(pickSaver([viewer, member("b", 3), member("a", 2)])!.id).toBe("a");
    expect(
      pickSaver([member("a", 2), member("owner", 9, { isOwner: true })])!.id,
    ).toBe("owner");
  });

  it("should make keys the database accepts", () => {
    for (const id of ["a.b", "a/b#c$[d]", "é☃", "%background"]) {
      // eslint-disable-next-line no-control-regex
      expect(getKey(id)).toMatch(/^[^.$#[\]/\x00-\x1f\x7f]+$/);
      expect(getKey(id)).not.toBe("%background");
    }
  });
});
