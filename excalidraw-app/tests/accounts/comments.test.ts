import { arrayToMap } from "@excalidraw/common";
import {
  newArrowElement,
  newElement,
  newFrameElement,
} from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";

import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";
import type { LocalPoint, Radians } from "@excalidraw/math";

import { createPin, getPinPosition } from "../../accounts/comments/pins";
import {
  getDeletion,
  getDeletionByAuthor,
  getThreads,
} from "../../accounts/comments/threads";
import { parseCallURL } from "../../accounts/ShareModal";

import type { Comment } from "../../accounts/types";

vi.mock("../../accounts/firebaseAccounts", () => ({}));

const comment = (id: string, other: Partial<Comment> = {}): Comment => ({
  id,
  threadId: null,
  authorId: "alice",
  authorName: "Alice",
  text: id,
  createdAt: Number(id.replace(/\D/g, "")),
  editedAt: null,
  pin: { x: 0, y: 0, element: null },
  isResolved: false,
  ...other,
});
const reply = (id: string, threadId: string, authorId = "alice") =>
  comment(id, { threadId, authorId, pin: null });

describe("threads", () => {
  it("should put replies with their pin, oldest first", () => {
    const threads = getThreads([
      reply("r5", "c2"),
      comment("c2"),
      comment("c1"),
      reply("r3", "c2"),
      reply("r4", "gone"),
    ]);
    expect(
      threads.map(({ root, replies }) => [
        root.id,
        replies.map(({ id }) => id),
      ]),
    ).toEqual([
      ["c1", []],
      ["c2", ["r3", "r5"]],
    ]);
  });

  it("should leave out a deleted comment once nobody replied", () => {
    expect(getThreads([comment("c1", { text: "" })])).toEqual([]);
    expect(
      getThreads([comment("c1", { text: "" }), reply("r2", "c1")]),
    ).toHaveLength(1);
  });

  it("should keep replies as their comment is deleted", () => {
    const [thread] = getThreads([comment("c1"), reply("r2", "c1")]);
    expect(getDeletion(thread, "c1")).toEqual({
      deletedIds: [],
      clearedIds: ["c1"],
    });
    const [cleared] = getThreads([
      comment("c1", { text: "" }),
      reply("r2", "c1"),
      reply("r3", "c1"),
    ]);
    expect(getDeletion(cleared, "r2").deletedIds).toEqual(["r2"]);
    const [last] = getThreads([comment("c1", { text: "" }), reply("r2", "c1")]);
    expect(getDeletion(last, "r2").deletedIds).toEqual(["r2", "c1"]);
  });

  it("should delete all by someone, and keep what others wrote", () => {
    const threads = getThreads([
      comment("c1", { authorId: "eve" }),
      comment("c2", { authorId: "eve" }),
      reply("r3", "c2", "alice"),
      reply("r4", "c2", "eve"),
      comment("c5"),
      reply("r6", "c5", "eve"),
      comment("c7", { text: "" }),
      reply("r8", "c7", "eve"),
    ]);
    const { deletedIds, clearedIds } = getDeletionByAuthor(threads, "eve");
    expect([...deletedIds].sort()).toEqual(["c1", "c7", "r4", "r6", "r8"]);
    expect(clearedIds).toEqual(["c2"]);
  });
});

describe("pins", () => {
  const base = { strokeColor: "#000", backgroundColor: "transparent" };
  const rectangle = (
    x: number,
    y: number,
    other: Partial<ExcalidrawElement> = {},
  ) => ({
    ...newElement({ type: "rectangle", x, y, width: 100, height: 50, ...base }),
    ...(other as object),
  });
  const pin = (
    point: { x: number; y: number },
    elements: NonDeletedExcalidrawElement[],
  ) => createPin(point, elements, arrayToMap(elements));

  it("should follow the shape as it moves, grows and turns", () => {
    const element = rectangle(0, 0);
    const created = pin({ x: 25, y: 25 }, [element]);
    expect(created.element).toEqual({ id: element.id, x: 0.25, y: 0.5 });
    const at = (other: Partial<ExcalidrawElement>) =>
      getPinPosition(created, arrayToMap([{ ...element, ...(other as {}) }]));
    expect(at({})).toEqual({ x: 25, y: 25 });
    expect(at({ x: 200, y: 100 })).toEqual({ x: 225, y: 125 });
    expect(at({ width: 200 })).toEqual({ x: 50, y: 25 });
    const turned = at({ angle: Math.PI as Radians });
    expect(turned.x).toBeCloseTo(75);
    expect(turned.y).toBeCloseTo(25);
  });

  it("should be where it's put on a turned shape", () => {
    const element = rectangle(0, 0, { angle: (Math.PI / 2) as Radians });
    // turned, it's 50 by 100 around (50, 25)
    expect(pin({ x: 5, y: 25 }, [element]).element).toBeNull();
    const created = pin({ x: 50, y: 70 }, [element]);
    const { x, y } = getPinPosition(created, arrayToMap([element]));
    expect(x).toBeCloseTo(50);
    expect(y).toBeCloseTo(70);
  });

  it("should stay where it was once the shape is gone", () => {
    const element = rectangle(0, 0);
    const created = pin({ x: 25, y: 25 }, [element]);
    const deleted = { ...element, x: 500, isDeleted: true };
    expect(getPinPosition(created, arrayToMap([deleted]))).toEqual({
      x: 25,
      y: 25,
    });
    expect(getPinPosition(created, arrayToMap([]))).toEqual({ x: 25, y: 25 });
  });

  it("should be on the topmost shape, and on frames last", () => {
    const below = rectangle(0, 0);
    const above = rectangle(20, 0);
    const frame = {
      ...newFrameElement({ x: -10, y: -10, width: 300, height: 300 }),
    };
    const elements = [below, above, frame];
    expect(pin({ x: 30, y: 10 }, elements).element?.id).toBe(above.id);
    expect(pin({ x: 5, y: 10 }, elements).element?.id).toBe(below.id);
    expect(pin({ x: 200, y: 200 }, elements).element?.id).toBe(frame.id);
    expect(pin({ x: 500, y: 200 }, elements).element).toBeNull();
  });

  it("should only be on a line if it's near it", () => {
    const line = {
      ...newArrowElement({
        type: "arrow",
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(200, 200)],
        ...base,
      }),
    } as NonDeletedExcalidrawElement;
    expect(pin({ x: 100, y: 102 }, [line]).element?.id).toBe(line.id);
    expect(pin({ x: 180, y: 20 }, [line]).element).toBeNull();
  });

  it("should take a shape without a height", () => {
    const flat = rectangle(0, 0, { height: 0 });
    const created = pin({ x: 50, y: 0 }, [flat]);
    expect(created.element).toMatchObject({ x: 0.5, y: 0.5 });
  });
});

describe("call links", () => {
  it("should only be ones that are safe to open", () => {
    expect(parseCallURL(" https://meet.google.com/abc-defg-hij ")).toBe(
      "https://meet.google.com/abc-defg-hij",
    );
    expect(parseCallURL("meet.google.com/abc")).toBe(
      "https://meet.google.com/abc",
    );
    expect(parseCallURL("us02web.zoom.us/j/123?pwd=a.1")).toBe(
      "https://us02web.zoom.us/j/123?pwd=a.1",
    );
    for (const text of [
      "",
      "hello",
      "http://meet.google.com/abc",
      ["java", "script:alert(1)"].join(""),
      "data:text/html,hi",
      `https://example.com/${"x".repeat(500)}`,
    ]) {
      expect(parseCallURL(text)).toBeNull();
    }
  });
});
