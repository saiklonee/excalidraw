import { Excalidraw } from "@excalidraw/excalidraw";
import { useExcalidrawAPI } from "@excalidraw/excalidraw/index";
import { API } from "@excalidraw/excalidraw/tests/helpers/api";
import { Keyboard } from "@excalidraw/excalidraw/tests/helpers/ui";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@excalidraw/excalidraw/tests/test-utils";
import { useRef } from "react";

import { fitInPage } from "../slides/exportSlides";
import { getNewOrder, getNewSlideBox, getSlides } from "../slides/slides";
import { Slides, SLIDES_SIDEBAR } from "../slides/SlidesPanel";
import { usePresentation } from "../slides/usePresentation";

import type { Slide } from "../slides/slides";

vi.mock("../slides/renderSlide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  renderSlide: async () => ({ toDataURL: () => "data:image/png;base64," }),
}));

const { h } = window;

const frame = (id: string, x: number, y: number, slideOrder?: number) => ({
  ...API.createElement({ type: "frame", id, x, y, width: 160, height: 90 }),
  ...(slideOrder !== undefined && { customData: { slideOrder } }),
});

const getIds = (slides: readonly Slide[]) => slides.map(({ id }) => id);

describe("the order of slides", () => {
  it("is by rows, also if they aren't quite level", () => {
    expect(
      getIds(
        getSlides([
          frame("d", 0, 200),
          frame("c", 400, -8),
          frame("a", 0, 0),
          API.createElement({ type: "rectangle" }),
          frame("b", 200, 12),
        ]),
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("puts new ones after those that were put in order", () => {
    expect(
      getIds(
        getSlides([
          frame("new", 0, 0),
          frame("second", 200, 0, 1),
          frame("first", 400, 0, 0),
        ]),
      ),
    ).toEqual(["first", "second", "new"]);
  });

  it("changes as one is moved", () => {
    const move = (elements: Slide[], id: string, index: number) => {
      const order = getNewOrder(getSlides(elements), id, index);
      return elements.map((element) => ({
        ...element,
        ...(order.has(element.id) && {
          customData: { slideOrder: order.get(element.id) },
        }),
      })) as Slide[];
    };
    const slides = ["a", "b", "c", "d"].map((id, index) =>
      frame(id, index * 200, 0),
    ) as Slide[];
    const moved = move(slides, "d", 1);
    expect(getIds(getSlides(moved))).toEqual(["a", "d", "b", "c"]);
    const back = move(moved, "a", 3);
    expect(getIds(getSlides(back))).toEqual(["d", "b", "c", "a"]);
    expect(getNewOrder(getSlides(back), "a", 3).size).toBe(0);
    expect(getNewOrder(getSlides(back), "gone", 0).size).toBe(0);
  });
});

describe("a new slide", () => {
  it("is in the middle of an empty drawing", () => {
    expect(getNewSlideBox([], [], { x: 100, y: 100 })).toEqual({
      x: -540,
      y: -260,
      width: 1280,
      height: 720,
    });
  });

  it("is next to all there is, as large as the last one", () => {
    const slides = [frame("a", 0, 50)] as Slide[];
    const other = API.createElement({ type: "rectangle", x: 500, width: 100 });
    expect(getNewSlideBox(slides, [...slides, other], { x: 0, y: 0 })).toEqual({
      x: 680,
      y: 50,
      width: 160,
      height: 90,
    });
  });
});

it("centers slides of other proportions on a page", () => {
  expect(
    fitInPage({ width: 100, height: 100 }, { width: 16, height: 9 }),
  ).toEqual({ x: 3.5, y: 0, w: 9, h: 9 });
  expect(
    fitInPage({ width: 400, height: 100 }, { width: 16, height: 9 }),
  ).toEqual({ x: 0, y: 2.5, w: 16, h: 4 });
});

describe("the slides panel", () => {
  const App = () => {
    const api = useExcalidrawAPI();
    const containerRef = useRef<HTMLDivElement>(null);
    const { isPresenting, present, presentation } = usePresentation(
      api,
      containerRef,
    );
    return (
      <div ref={containerRef}>
        <Excalidraw
          handleKeyboardGlobally
          viewModeEnabled={isPresenting || undefined}
        >
          {api && (
            <Slides
              excalidrawAPI={api}
              canEdit
              getName={() => "Test"}
              onPresent={present}
            />
          )}
        </Excalidraw>
        {presentation}
      </div>
    );
  };

  const openPanel = () =>
    act(() => {
      h.app.toggleSidebar({ name: SLIDES_SIDEBAR, force: true });
    });

  const getTitles = () =>
    [...document.querySelectorAll(".slides-panel__title")].map(
      (title) => title.textContent,
    );

  const press = (key: string) =>
    fireEvent.keyDown(document.querySelector(".excalidraw")!, { key });

  beforeEach(async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { ExcalidrawAPIProvider } = await import(
      "@excalidraw/excalidraw/index"
    );
    await render(
      <ExcalidrawAPIProvider>
        <App />
      </ExcalidrawAPIProvider>,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds slides, and puts them in another order as one step to undo", async () => {
    openPanel();
    fireEvent.click(await screen.findByText("Add a slide"));
    await waitFor(() => expect(getTitles()).toEqual(["1. Slide 1"]));
    fireEvent.click(screen.getByText("Add a slide"));
    await waitFor(() => expect(getTitles()).toHaveLength(2));
    const [first, second] = h.elements.map(({ id }) => id);

    fireEvent.click(screen.getByLabelText("Move Slide 1 down"));
    await waitFor(() =>
      expect(getIds(getSlides(h.elements as Slide[]))).toEqual([second, first]),
    );
    act(() => {
      Keyboard.undo();
    });
    expect(getIds(getSlides(h.elements as Slide[]))).toEqual([first, second]);
  });

  it("shows slides one by one, and gives the editor back", async () => {
    API.setElements([frame("a", 0, 0), frame("b", 200, 0), frame("c", 400, 0)]);
    openPanel();
    fireEvent.click(await screen.findByText("Present"));
    await screen.findByText("1 / 3");
    expect(h.state.viewModeEnabled).toBe(true);
    expect(h.state.frameRendering.name).toBe(false);

    press("ArrowRight");
    press(" ");
    press("PageDown");
    expect(screen.getByText("3 / 3")).toBeTruthy();
    press("ArrowLeft");
    expect(screen.getByText("2 / 3")).toBeTruthy();

    press("l");
    await waitFor(() => expect(h.state.activeTool.type).toBe("laser"));

    // someone else deletes the slide that's shown
    API.setElements([frame("a", 0, 0), frame("c", 400, 0)]);
    await screen.findByText("2 / 2");

    press("Escape");
    await waitFor(() => expect(h.state.viewModeEnabled).toBe(false));
    expect(screen.queryByText("2 / 2")).toBe(null);
    expect(h.state.frameRendering.name).toBe(true);
    expect(h.state.activeTool.type).toBe("selection");
    expect(h.state.scrollConstraints).toBe(null);
    expect(h.elements).toHaveLength(2);
  });
});
