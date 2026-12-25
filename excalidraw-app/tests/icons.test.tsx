import { Excalidraw, exportScene } from "@excalidraw/excalidraw";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { Keyboard } from "@excalidraw/excalidraw/tests/helpers/ui";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";
import { useExcalidrawAPI } from "@excalidraw/excalidraw/index";

import { THEME } from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { searchIcons } from "../icons/catalog";
import {
  getIconLabels,
  getIconSize,
  newIconImage,
  newIconLabel,
  toIconImage,
} from "../icons/iconElements";
import { Icons, ICONS_SIDEBAR } from "../icons/IconPanel";
import { findFreePlace } from "../icons/insertIcon";

import { catalog, getSVG } from "./iconFixtures";

const { h } = window;

const search = (query: string, group?: Parameters<typeof searchIcons>[2]) =>
  searchIcons(catalog, query, group).map(({ name }) => name);

const getImage = (id: string) =>
  toIconImage(catalog.icons.find((icon) => icon.id === id)!, getSVG(id));

describe("searching icons", () => {
  it("puts the closest name first", () => {
    expect(search("s3")).toEqual([
      "Amazon S3",
      "Amazon S3 Bucket With Objects",
    ]);
    expect(search("postgres")).toEqual(["PostgreSQL"]);
    expect(search(" S3  bucket ")[0]).toBe("Amazon S3 Bucket With Objects");
  });

  it("finds icons by what they're for, and by part of a name", () => {
    expect(search("storage").sort()).toEqual(["Amazon S3", "Database"]);
    expect(search("sql").sort()).toEqual(["MySQL", "PostgreSQL"]);
    expect(search("citroen")).toEqual(["Citroën"]);
  });

  it("knows short words for others", () => {
    expect(search("db")[0]).toBe("Database");
    expect(search("js").sort()).toEqual(["JavaScript", "Next.js"]);
    // not a word that objects have by themselves
    expect(search("constructor")).toEqual([]);
  });

  it("looks in one group", () => {
    expect(search("", "databases")).toEqual([
      "PostgreSQL",
      "Database",
      "MySQL",
    ]);
    expect(search("s3", "databases")).toEqual([]);
    expect(search("")).toHaveLength(catalog.icons.length);
  });
});

describe("an icon in a drawing", () => {
  it("has its name centered below", async () => {
    const image = newIconImage(await getImage("aws/amazon-s3"), {
      x: 100,
      y: 50,
    });
    const label = newIconLabel(image, "Amazon S3");
    expect(image).toMatchObject({
      width: 80,
      height: 80,
      customData: { icon: "aws/amazon-s3", keepColors: true },
    });
    expect(label.groupIds).toEqual(image.groupIds);
    expect(label.x + label.width / 2).toBeCloseTo(140);
    expect(label.y).toBeGreaterThan(130);
  });

  it("keeps the shape of wide logos, and of a size that's asked for", async () => {
    const wide = await getImage("logos/mysql");
    expect(getIconSize(wide)).toEqual({ width: 140, height: 35 });
    expect(newIconImage(wide, { x: 0, y: 0, width: 280 }).height).toBe(70);
    expect(newIconImage(wide, { x: 0, y: 0, height: 70 }).width).toBe(280);
  });

  it("is stored once, however often it's used", async () => {
    const [a, b, other] = await Promise.all(
      ["aws/amazon-s3", "aws/amazon-s3", "logos/mysql"].map(getImage),
    );
    expect(a.file.id).toMatch(/^[0-9a-f]{40}$/);
    expect(b.file.id).toBe(a.file.id);
    expect(other.file.id).not.toBe(a.file.id);
  });

  it("isn't matched with a name that could be another's", async () => {
    const make = async (id: string) => {
      const image = newIconImage(await getImage(id), { x: 0, y: 0 });
      return [image, newIconLabel(image, id)];
    };
    const [first, second] = [
      await make("aws/amazon-s3"),
      await make("logos/mysql"),
    ];
    const both: ExcalidrawElement[] = [...first, ...second];
    expect([...getIconLabels(both).keys()]).toEqual([
      first[0].id,
      second[0].id,
    ]);
    const regrouped = both.map((element) => ({ ...element, groupIds: ["g"] }));
    expect(getIconLabels(regrouped).size).toBe(0);
  });
});

describe("icons in dark mode", () => {
  it("only turns those light that would be hard to see", async () => {
    for (const [id, isTurned] of [
      ["aws/amazon-s3", false],
      ["logos/nextjs", true],
    ] as const) {
      const image = await getImage(id);
      const svg = await exportScene({
        type: "svg",
        data: {
          elements: [newIconImage(image, { x: 0, y: 0, status: "saved" })],
          appState: {},
          files: { [image.file.id]: image.file },
        },
        config: { theme: THEME.DARK },
      });
      expect(svg.querySelector("image")).toBeTruthy();
      expect(!!svg.querySelector("g[filter]")).toBe(isTurned);
    }
  });
});

describe("where a clicked icon goes", () => {
  const view = { x: 0, y: 0, width: 1000, height: 600 };
  const box = { x: 450, y: 250, width: 100, height: 100 };
  const place = (elements: ExcalidrawElement[]) => {
    const { x, y } = findFreePlace(box, view, elements);
    return [x, y];
  };
  const at = ([x, y]: number[], size = 100) =>
    API.createElement({ type: "rectangle", x, y, width: size, height: size });

  it("fills what's in view", () => {
    const elements: ExcalidrawElement[] = [];
    const places = Array.from({ length: 12 }, () => {
      const next = place(elements);
      elements.push(at(next));
      return next;
    });
    expect(places.slice(0, 4)).toEqual([
      [450, 250],
      [590, 250],
      [730, 250],
      [870, 250],
    ]);
    expect(new Set(places.map(String)).size).toBe(12);
    for (const [x, y] of places) {
      expect(x >= 0 && x <= 900 && y >= 0 && y <= 500).toBe(true);
    }
  });

  it("can be inside a box that's around it", () => {
    expect(place([at([100, 100], 480)])).toEqual([450, 250]);
  });
});

describe("the icon panel", () => {
  const Panel = () => {
    const api = useExcalidrawAPI();
    return api && <Icons excalidrawAPI={api} />;
  };

  beforeEach(async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/icons/index.json"
          ? new Response(JSON.stringify(catalog))
          : new Response(getSVG(url.slice("/icons/".length, -".svg".length))),
      ),
    );
    await render(
      <Excalidraw handleKeyboardGlobally>
        <Panel />
      </Excalidraw>,
    );
    act(() => {
      h.app.toggleSidebar({ name: ICONS_SIDEBAR, force: true });
    });
    await screen.findByTitle("Amazon S3");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds an icon with its name, as one step to undo", async () => {
    fireEvent.change(screen.getByLabelText("Search icons"), {
      target: { value: "postgres" },
    });
    expect(screen.queryByTitle("Amazon S3")).toBe(null);
    // as a click does
    screen.getByTitle("PostgreSQL").focus();
    fireEvent.click(screen.getByTitle("PostgreSQL"));
    await waitFor(() => expect(h.elements).toHaveLength(2));

    const [image, label] = h.elements as any[];
    expect(image.customData.icon).toBe("logos/postgresql");
    expect(label.text).toBe("PostgreSQL");
    expect(h.app.files[image.fileId].mimeType).toBe("image/svg+xml");
    // both, so that they move together
    expect(Object.keys(h.state.selectedElementIds).sort()).toEqual(
      [image.id, label.id].sort(),
    );

    act(() => {
      Keyboard.undo();
    });
    expect(h.elements.every(({ isDeleted }) => isDeleted)).toBe(true);
  });

  it("shows one group, and says when nothing's there", async () => {
    fireEvent.click(screen.getByRole("button", { name: "Databases" }));
    expect(screen.queryByTitle("Amazon S3")).toBe(null);
    expect(screen.getByTitle("MySQL")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Search icons"), {
      target: { value: "s3" },
    });
    expect(screen.getByText('No icons for "s3".')).toBeTruthy();
    fireEvent.click(screen.getByText("Search all icons"));
    expect(screen.getByTitle("Amazon S3")).toBeTruthy();
  });

  it("says so if an icon can't be loaded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetch).mockResolvedValue(new Response("", { status: 500 }));
    fireEvent.click(screen.getByTitle("Amazon S3"));
    await screen.findByText(/couldn't be loaded/);
    expect(h.elements).toHaveLength(0);
  });
});
