import type { ExcalidrawElement } from "@excalidraw/element/types";

import {
  createElements,
  describeElements,
  editElements,
  ShapeError,
} from "../mcp/shapes";

const byId = (elements: readonly ExcalidrawElement[], id: string) =>
  elements.find((element) => element.id === id) as any;
const labelOf = (elements: readonly ExcalidrawElement[], id: string) =>
  elements.find((element: any) => element.containerId === id) as any;

const flow = () =>
  createElements([
    { id: "go", type: "arrow", from: "a", to: "b", text: "then" },
    {
      id: "a",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      text: "Start",
    },
    {
      id: "b",
      type: "ellipse",
      x: 500,
      y: 0,
      width: 200,
      height: 100,
      text: "End",
    },
  ]).elements;

const getEnds = (arrow: any) => {
  const [first, last] = [arrow.points[0], arrow.points.at(-1)];
  return [
    [arrow.x + first[0], arrow.y + first[1]],
    [arrow.x + last[0], arrow.y + last[1]],
  ];
};

describe("shapes made by AI apps", () => {
  it("draws labelled shapes joined by an arrow", () => {
    const elements = flow();
    const arrow = byId(elements, "go");
    expect(elements.map(({ type }) => type)).toEqual([
      "arrow",
      "text",
      "rectangle",
      "text",
      "ellipse",
      "text",
    ]);
    expect(arrow.startBinding.elementId).toBe("a");
    expect(arrow.endBinding.elementId).toBe("b");
    for (const id of ["a", "b"]) {
      expect(byId(elements, id).boundElements).toContainEqual({
        id: "go",
        type: "arrow",
      });
    }
    const [[x1, y1], [x2, y2]] = getEnds(arrow);
    expect(x1).toBeGreaterThanOrEqual(200);
    expect(x1).toBeLessThan(220);
    expect(x2).toBeGreaterThan(480);
    expect(x2).toBeLessThanOrEqual(500);
    expect([Math.round(y1 / 10), Math.round(y2 / 10)]).toEqual([5, 5]);

    const label = labelOf(elements, "a");
    expect(label.x + label.width / 2).toBeCloseTo(100, 0);
    expect(label.y + label.height / 2).toBeCloseTo(50, 0);
    const arrowLabel = labelOf(elements, "go");
    expect(arrowLabel.x + arrowLabel.width / 2).toBeCloseTo(350, -1);
  });

  it("gives every element a valid place in the stack", () => {
    const { elements } = editElements(flow(), {
      add: [{ id: "c", type: "diamond", x: 0, y: 300 }],
    });
    const indices = elements.map(({ index }) => index);
    expect(indices.every(Boolean)).toBe(true);
    expect([...indices].sort((a, b) => (a! < b! ? -1 : 1))).toEqual(indices);
  });

  it("moves a shape with its label and the arrows attached to it", () => {
    const before = flow();
    const { elements } = editElements(before, {
      update: [{ id: "b", x: 500, y: 400 }],
    });
    const label = labelOf(elements, "b");
    expect(label.y - labelOf(before, "b").y).toBeCloseTo(400, 0);
    const [, end] = getEnds(byId(elements, "go"));
    expect(end[1]).toBeGreaterThan(380);
    // what it was given is untouched
    expect(byId(before, "b").y).toBe(0);
  });

  it("attaches new arrows to shapes that were already there", () => {
    const { elements } = editElements(flow(), {
      add: [
        { id: "c", type: "rectangle", x: 0, y: 400, text: "Extra" },
        { id: "down", type: "arrow", from: "a", to: "c" },
      ],
    });
    expect(byId(elements, "down").startBinding.elementId).toBe("a");
    expect(byId(elements, "a").boundElements).toContainEqual({
      id: "down",
      type: "arrow",
    });
  });

  it("changes where an existing arrow goes, and detaches it", () => {
    const { elements } = editElements(flow(), {
      add: [{ id: "c", type: "rectangle", x: 0, y: 400 }],
      update: [{ id: "go", to: "c" }],
    });
    expect(byId(elements, "go").endBinding.elementId).toBe("c");
    expect(
      byId(elements, "b").boundElements.filter(({ id }: any) => id === "go"),
    ).toEqual([]);

    const detached = editElements(elements, {
      update: [{ id: "go", to: null }],
    }).elements;
    expect(byId(detached, "go").endBinding).toBe(null);
  });

  it("removes a shape with its label and lets go of its arrows", () => {
    const { elements } = editElements(flow(), { remove: ["b"] });
    expect(byId(elements, "b")).toBeUndefined();
    expect(labelOf(elements, "b")).toBeUndefined();
    expect(byId(elements, "go").endBinding).toBe(null);
    expect(byId(elements, "go").startBinding.elementId).toBe("a");
  });

  it("changes, adds and clears text", () => {
    const { elements } = editElements(flow(), {
      add: [
        {
          id: "plain",
          type: "rectangle",
          x: 0,
          y: 600,
          width: 120,
          height: 60,
        },
      ],
      update: [
        {
          id: "a",
          text: "A much longer label that has to wrap and make the shape taller ".repeat(
            3,
          ),
        },
        { id: "b", text: "" },
        { id: "plain", text: "Now with text" },
      ],
    });
    expect(byId(elements, "a").height).toBeGreaterThan(100);
    expect(labelOf(elements, "a").text).toContain("\n");
    expect(labelOf(elements, "b")).toBeUndefined();
    expect(byId(elements, "b").boundElements).not.toContainEqual(
      expect.objectContaining({ type: "text" }),
    );
    expect(labelOf(elements, "plain").originalText).toBe("Now with text");
  });

  it.each([
    ["letters the fonts lack", "你好世界，这是一个很长的标签 🎉🎉"],
    ["right-to-left text", "مرحبا بالعالم"],
  ])("fits %s into the shape", (_, text) => {
    const { elements } = createElements([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 120, height: 40, text },
    ]);
    const label = labelOf(elements, "a");
    expect(label.width).toBeGreaterThan(0);
    expect(label.width).toBeLessThanOrEqual(120);
    expect(label.height).toBeLessThanOrEqual(byId(elements, "a").height);
  });

  it("wraps a text given a width", () => {
    const { elements } = createElements([
      {
        id: "t",
        type: "text",
        x: 0,
        y: 0,
        width: 100,
        text: "one two three four five six",
      },
    ]);
    expect(byId(elements, "t").text).toContain("\n");
    expect(byId(elements, "t").width).toBe(100);
  });

  it("describes shapes with their labels and attachments", () => {
    const shapes = describeElements(flow());
    expect(shapes.map(({ id }) => id)).toEqual(["go", "a", "b"]);
    expect(shapes[0]).toMatchObject({ from: "a", to: "b", text: "then" });
    expect(shapes[1]).toEqual({
      id: "a",
      type: "rectangle",
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      text: "Start",
    });
  });

  it("moves what's in a frame along with it", () => {
    const [box] = createElements([
      { id: "box", type: "rectangle", x: 10, y: 10 },
    ]).elements;
    const frame = { ...box, id: "f", type: "frame", name: null, x: 0, y: 0 };
    const { elements } = editElements(
      [{ ...box, frameId: "f" }, frame] as ExcalidrawElement[],
      { update: [{ id: "f", x: 100, text: "Page" }] },
    );
    expect(byId(elements, "box").x).toBe(110);
    expect(byId(elements, "f").name).toBe("Page");
    const kept = editElements(elements, { remove: ["f"] }).elements;
    expect(byId(kept, "box").frameId).toBe(null);
  });

  it.each([
    ["an unknown id", { update: [{ id: "nope", x: 1 }] }],
    ["a label's id", null],
    ["an id that's taken", { add: [{ id: "a", type: "diamond", x: 0, y: 0 }] }],
    [
      "an arrow to nowhere",
      { add: [{ type: "arrow", from: "a", to: "nope" }] },
    ],
    ["an arrow without ends", { add: [{ type: "arrow", from: "a" }] }],
    ["an arrow to itself", { add: [{ type: "arrow", from: "a", to: "a" }] }],
    ["an arrow to an arrow", { add: [{ type: "arrow", from: "a", to: "go" }] }],
    ["a shape without a place", { add: [{ type: "rectangle" }] }],
    ["an empty text", { add: [{ type: "text", x: 0, y: 0, text: " " }] }],
    ["moving an arrow by x", { update: [{ id: "go", x: 4 }] }],
  ])("refuses %s", (_, changes) => {
    const elements = flow();
    expect(() =>
      editElements(
        elements,
        (changes ?? { remove: [labelOf(elements, "a").id] }) as any,
      ),
    ).toThrow(ShapeError);
  });

  it("refuses to change or remove locked shapes", () => {
    const elements = flow().map((element) =>
      element.id === "a" ? { ...element, locked: true } : element,
    );
    expect(() => editElements(elements, { remove: ["a"] })).toThrow(/locked/);
    expect(() =>
      editElements(elements, { update: [{ id: "a", x: 9 }] }),
    ).toThrow(/locked/);
  });
});
