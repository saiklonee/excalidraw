import type { ExcalidrawElement } from "@excalidraw/element/types";

import { toIconImage } from "../icons/iconElements";
import { createElements, describeElements, editElements } from "../mcp/shapes";

import { catalog, getSVG } from "./iconFixtures";

import type { IconImages } from "../mcp/shapes";

let images: IconImages;

beforeAll(async () => {
  images = new Map(
    await Promise.all(
      catalog.icons.map(
        async (icon) =>
          [icon.id, await toIconImage(icon, getSVG(icon.id))] as const,
      ),
    ),
  );
});

const draw = () =>
  createElements(
    [
      { id: "s3", type: "icon", icon: "aws/amazon-s3", x: 0, y: 0 },
      {
        id: "db",
        type: "icon",
        icon: "logos/postgresql",
        x: 400,
        y: 0,
        text: "Orders",
      },
      { id: "go", type: "arrow", from: "s3", to: "db" },
    ],
    images,
  ).elements;

const describe_ = (elements: readonly ExcalidrawElement[], id: string) =>
  describeElements(elements).find((shape) => shape.id === id) as any;

const getLabel = (elements: readonly ExcalidrawElement[], id: string) => {
  const icon = elements.find((element) => element.id === id)!;
  return elements.find(
    (element) =>
      element.type === "text" && element.groupIds[0] === icon.groupIds[0],
  ) as any;
};

const expectCentered = (elements: readonly ExcalidrawElement[], id: string) => {
  const { x, y, width, height } = describe_(elements, id);
  const label = getLabel(elements, id);
  expect(label.x + label.width / 2).toBeCloseTo(x + width / 2, 0);
  expect(label.y).toBeCloseTo(y + height + 8, 0);
};

describe("icons drawn by AI apps", () => {
  it("draws them with their names, and joins them", () => {
    const elements = draw();
    expect(elements.map(({ type }) => type)).toEqual([
      "image",
      "text",
      "image",
      "text",
      "arrow",
    ]);
    expect(describeElements(elements)).toMatchObject([
      { id: "s3", type: "icon", icon: "aws/amazon-s3", text: "Amazon S3" },
      { id: "db", type: "icon", icon: "logos/postgresql", text: "Orders" },
      { id: "go", from: "s3", to: "db" },
    ]);
    expect(describe_(elements, "s3").strokeColor).toBe(undefined);
    expect(describe_(elements, "s3").fontSize).toBe(undefined);
    expectCentered(elements, "s3");
    expectCentered(elements, "db");
  });

  it("moves, resizes and renames an icon together with its name", () => {
    const { elements } = editElements(draw(), {
      update: [
        { id: "db", x: 600, y: 300, width: 160 },
        {
          id: "s3",
          text: "Where we keep the photos that people upload",
          strokeColor: "red",
        },
      ],
    });
    expect(describe_(elements, "db")).toMatchObject({
      x: 600,
      y: 300,
      width: 160,
      height: 160,
    });
    expect(describe_(elements, "s3")).toMatchObject({
      text: "Where we keep the photos that people upload",
      strokeColor: "red",
    });
    expect(getLabel(elements, "s3").text).toContain("\n");
    expectCentered(elements, "db");
    expectCentered(elements, "s3");
    const arrow = elements.find(({ id }) => id === "go")!;
    expect(arrow.height).toBeGreaterThan(200);
  });

  it("removes a name, and gives it back", () => {
    const without = editElements(draw(), {
      update: [{ id: "s3", text: "" }],
    }).elements;
    expect(without).toHaveLength(4);
    expect(describe_(without, "s3").text).toBe(undefined);
    const { elements } = editElements(without, {
      update: [{ id: "s3", text: "Photos" }],
    });
    expect(describe_(elements, "s3").text).toBe("Photos");
    expectCentered(elements, "s3");
  });

  it("removes an icon with its name", () => {
    const { elements } = editElements(draw(), { remove: ["db"] });
    expect(elements.map(({ type }) => type)).toEqual([
      "image",
      "text",
      "arrow",
    ]);
    expect(describe_(elements, "go").to).toBe(undefined);
  });

  it("doesn't change a name on its own", () => {
    const elements = draw();
    const label = getLabel(elements, "s3").id;
    expect(() => editElements(elements, { remove: [label] })).toThrow(
      "There's no shape",
    );
  });

  it("asks for an icon and a place", () => {
    expect(() =>
      createElements([{ type: "icon", icon: "nope", x: 0, y: 0 }], images),
    ).toThrow("find_icons");
    expect(() =>
      createElements([{ type: "icon", icon: "logos/mysql" }], images),
    ).toThrow('needs "x" and "y"');
  });
});
