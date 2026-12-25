/**
 * Browser test of the slides, see README.md:
 *
 *     node firebase-accounts/e2eSlides.mjs <url> [folder for screenshots]
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import {
  confirm,
  drawRectangle,
  newContext,
  permissions,
  run,
  runTest,
  screenshot,
  signIn,
  step,
  url,
  waitForStatus,
} from "./e2eHelpers.mjs";

const requireFromApp = createRequire(
  new URL("../excalidraw-app/package.json", import.meta.url),
);
const { PDFDocument } = requireFromApp("pdf-lib");
const JSZip = createRequire(requireFromApp.resolve("pptxgenjs"))("jszip");

const openPanel = (page) => page.getByTitle("Slides", { exact: true }).click();

const getTitles = (page) =>
  page.locator(".slides-panel__title").allTextContents();

const waitForSlide = (page, text) =>
  page.locator(".presentation__controls span", { hasText: text }).waitFor();

const isFullscreen = (page) =>
  page.evaluate(() => document.fullscreenElement !== null);

const download = async (page, name) => {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name }).click(),
  ]);
  const target = path.join(os.tmpdir(), `${run}-${file.suggestedFilename()}`);
  await file.saveAs(target);
  return { name: file.suggestedFilename(), data: await readFile(target) };
};

/** Two slides, each with a rectangle, and one beside them. */
const makeSlides = async (page) => {
  await drawRectangle(page, 300, 250);
  await page.keyboard.press("Escape");
  await drawRectangle(page, 300, 500);
  await openPanel(page);
  await page.getByRole("button", { name: "Slide from selection" }).click();
  await page.locator(".slides-panel__slide").waitFor();
  await page.getByRole("button", { name: "Add a slide" }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".slides-panel__picture img").length === 2,
  );
  // it's in view now, and what's drawn there is in it
  await page.waitForTimeout(800);
  await drawRectangle(page, 400, 350);
  await page.waitForTimeout(1200);
};

runTest(async () => {
  const context = await newContext({ permissions, acceptDownloads: true });
  const page = await context.newPage();

  await step("the whiteboard: make slides, and put them in order", async () => {
    await page.goto(`${url}/?whiteboard`);
    await page.locator("canvas.interactive").waitFor();
    await openPanel(page);
    await page.getByText("Each frame in your drawing is a slide").waitFor();
    await page.locator(".sidebar__close").click();
    await makeSlides(page);
    assert.deepEqual(await getTitles(page), ["1. Slide 1", "2. Slide 2"]);
    await screenshot(page, "slides-panel");

    const pictures = () =>
      page
        .locator(".slides-panel__picture img")
        .evaluateAll((images) => images.map(({ src }) => src));
    const before = await pictures();
    await page
      .locator(".slides-panel__list li")
      .nth(1)
      .dragTo(page.locator(".slides-panel__list li").first(), {
        targetPosition: { x: 60, y: 8 },
      });
    await page.waitForTimeout(1200);
    assert.deepEqual(await pictures(), [...before].reverse());
    await page.getByRole("button", { name: "Move Slide 1 down" }).click();
    await page.waitForTimeout(1200);
    assert.deepEqual(await pictures(), before);
  });

  await step("present with keys, clicks and the laser", async () => {
    await page.getByRole("button", { name: "Present", exact: true }).click();
    await waitForSlide(page, "1 / 2");
    await page.waitForTimeout(1200);
    assert.equal(await isFullscreen(page), true);
    await screenshot(page, "presenting-1");
    await page.keyboard.press("ArrowRight");
    await waitForSlide(page, "2 / 2");
    await page.keyboard.press("ArrowLeft");
    await waitForSlide(page, "1 / 2");
    await page.mouse.click(600, 300);
    await waitForSlide(page, "2 / 2");
    await page.waitForTimeout(900);

    await page.keyboard.press("l");
    await page.mouse.move(500, 300);
    await page.mouse.down();
    await page.mouse.move(700, 400, { steps: 10 });
    await screenshot(page, "presenting-laser");
    await page.mouse.up();
    await waitForSlide(page, "2 / 2");

    // a window of other proportions
    await page.setViewportSize({ width: 700, height: 800 });
    await page.waitForTimeout(600);
    await screenshot(page, "presenting-narrow");
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.keyboard.press("Escape");
    await page.locator(".presentation").waitFor({ state: "detached" });
    assert.equal(await isFullscreen(page), false);
    await page.getByRole("button", { name: "Present", exact: true }).waitFor();
    await page.waitForTimeout(500);
    await screenshot(page, "presenting-ended");
  });

  await step("a PDF with a page for each slide", async () => {
    const { name, data } = await download(page, "PDF");
    assert.match(name, /\.pdf$/);
    const pdf = await PDFDocument.load(data);
    assert.equal(pdf.getPageCount(), 2);
    const { width, height } = pdf.getPage(1).getSize();
    assert.ok(Math.abs(Math.max(width, height) - 960) < 0.01);
    if (process.argv[3]) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(path.join(process.argv[3], "slides.pdf"), data);
    }
  });

  await step("a PowerPoint file with each slide", async () => {
    const { name, data } = await download(page, "PowerPoint");
    assert.match(name, /\.pptx$/);
    const files = Object.keys((await JSZip.loadAsync(data)).files);
    assert.equal(
      files.filter((file) => /^ppt\/slides\/slide\d+\.xml$/.test(file)).length,
      2,
    );
    if (process.argv[3]) {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(path.join(process.argv[3], "slides.pptx"), data);
    }
  });

  await step("someone with the presentation link gets the slides", async () => {
    await page.goto(`${url}/dashboard`);
    await signIn(page, `slides-${run}@example.com`);
    await page.getByRole("button", { name: "No thanks" }).click();
    await page.getByRole("button", { name: "New drawing" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Talk");
    await confirm(page, "Create drawing");
    await page.locator("canvas.interactive").waitFor();
    await makeSlides(page);
    await waitForStatus(page, "Saved");
    await page.getByRole("button", { name: "Share to get a link" }).click();
    await page.getByLabel("Anyone with the link can view").click();
    await page.getByRole("button", { name: "Copy link" }).waitFor();
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Copy presentation link" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());

    const guestContext = await newContext({
      viewport: { width: 390, height: 664 },
      hasTouch: true,
      isMobile: true,
    });
    const guest = await guestContext.newPage();
    await guest.goto(link);
    await waitForSlide(guest, "1 / 2");
    await guest.waitForTimeout(800);
    assert.equal(await guest.getByText("View only").isVisible(), false);
    assert.equal(await guest.locator(".main-menu-trigger").isVisible(), false);
    await screenshot(guest, "presenting-phone");
    await guest.touchscreen.tap(200, 300);
    await waitForSlide(guest, "2 / 2");
    await guest.getByRole("button", { name: "End presentation" }).click();
    await guest.getByText("View only").waitFor();
    await guestContext.close();

    // the owner's own link
    await page.goto(link);
    await waitForSlide(page, "1 / 2");
    await page.keyboard.press("Escape");
    await waitForStatus(page, "Saved");
  });
});
