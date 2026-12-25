/**
 * Browser test of accounts, against the Firebase emulators.
 *
 *     firebase emulators:start --config firebase-accounts/firebase.json --project demo-excalidraw
 *
 * Serve the app built or run with:
 *
 *     VITE_APP_ACCOUNTS_FIREBASE_CONFIG='{"apiKey":"demo","authDomain":"localhost","projectId":"demo-excalidraw","databaseURL":"https://demo-excalidraw-default-rtdb.firebaseio.com"}'
 *     VITE_APP_ACCOUNTS_EMULATOR=true
 *
 * and build the server for AI apps with the same (`pnpm build:mcp`). Serve both with
 * `node firebase-accounts/serve.mjs 3000`.
 *
 * Then: `node firebase-accounts/e2e.mjs http://localhost:3000 [screenshots folder]`.
 * Uses the repository's Playwright. `CHROMIUM_PATH` picks another browser.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  addIcons,
  confirm,
  countElements,
  createAIApp,
  drawRectangle,
  item,
  newContext,
  openMenu,
  permissions,
  pickGoogleAccount,
  run,
  runTest,
  screenshot,
  signIn,
  step,
  url,
  waitForStatus,
} from "./e2eHelpers.mjs";

const { devices } = createRequire(import.meta.url)("playwright");

await runTest(async () => {
  const alice = await newContext({ permissions });
  const page = await alice.newPage();
  const aliceEmail = `alice-${run}@example.com`;
  let drawingURL;

  await step(
    "signed out: the whiteboard works, and offers to sign in",
    async () => {
      await page.goto(url);
      await page.getByRole("button", { name: "Sign in" }).waitFor();
      await drawRectangle(page, 400, 300);
      // so that it's stored
      await page.waitForTimeout(1000);
      await page.getByTestId("main-menu-trigger").click();
      await page.getByRole("menuitem", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: /Sign in to keep/ }).waitFor();
      await screenshot(page, "sign-in");
    },
  );

  await step("privacy notes open while signed out", async () => {
    await page.getByRole("link", { name: "privacy notes" }).click();
    await page.getByRole("heading", { name: "Privacy notes" }).waitFor();
    await screenshot(page, "privacy");
    await page.goBack();
  });

  await step("sign in with Google, add the browser's drawing", async () => {
    await signIn(page, aliceEmail);
    await page.getByText("There's a drawing on the whiteboard").waitFor();
    await page.getByText("Nothing here yet").waitFor();
    await screenshot(page, "dashboard-empty");
    await page.getByRole("button", { name: "Add it" }).click();
    await item(page, "My first drawing").click();
    assert.equal(await countElements(page), 1);
    await page.getByRole("button", { name: "Back to dashboard" }).click();
    await item(page, "My first drawing").waitFor();
    assert.equal(
      await page.getByText("There's a drawing on the whiteboard").count(),
      0,
    );
  });

  await step("make a folder, and a drawing in it", async () => {
    await page.getByRole("button", { name: "New folder" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Work");
    await confirm(page, "Create folder");
    await item(page, "Work").click();
    await page.getByText("This folder is empty").waitFor();
    await page.getByRole("button", { name: "New drawing" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Plan");
    await confirm(page, "Create drawing");
    await drawRectangle(page, 400, 300);
    await waitForStatus(page, "Saving");
    await waitForStatus(page, "Saved");
    await screenshot(page, "editor");
    drawingURL = page.url();
  });

  await step("the drawing is there after a reload", async () => {
    await page.reload();
    assert.equal(await countElements(page), 1);
  });

  await step("an image is there on another device", async () => {
    // a 2×2 PNG
    await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const context = canvas.getContext("2d");
      context.fillStyle = "#e03131";
      context.fillRect(0, 0, 64, 64);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      await navigator.clipboard.write([
        new ClipboardItem({ [blob.type]: blob }),
      ]);
    });
    await page.mouse.move(800, 500);
    await page.keyboard.press("ControlOrMeta+v");
    await waitForStatus(page, "Saving");
    await waitForStatus(page, "Saved");

    const context = await newContext({ permissions });
    const other = await context.newPage();
    await other.goto(drawingURL);
    await signIn(other, aliceEmail);
    await other.locator("canvas.interactive").waitFor();
    await other.waitForTimeout(2000);
    await screenshot(other, "editor-image-other-device");
    const redPixels = await other.evaluate(() => {
      const canvas = document.querySelector("canvas.static");
      const { data } = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] < 80) {
          count++;
        }
      }
      return count;
    });
    assert.ok(redPixels > 1000, `${redPixels} red pixels`);

    // the same drawing in both: changes in one show in the other
    await drawRectangle(other, 300, 550);
    await waitForStatus(other, "Saving");
    await waitForStatus(other, "Saved");
    await page.waitForTimeout(1500);
    assert.equal(await countElements(page), 3);
    await waitForStatus(page, "Saved");

    // changed in both
    await alice.setOffline(true);
    await drawRectangle(page, 500, 550);
    await waitForStatus(page, "Offline");
    await drawRectangle(other, 500, 200);
    await waitForStatus(other, "Saving");
    await waitForStatus(other, "Saved");
    await alice.setOffline(false);
    await page.getByText("your version is now a separate file").waitFor();
    await waitForStatus(page, "Saved");
    await screenshot(page, "conflict");
    assert.notEqual(page.url(), drawingURL);
    assert.equal(await countElements(page), 4);
    await page.reload();
    assert.equal(await countElements(page), 4);
    await other.reload();
    assert.equal(await countElements(other), 4);
    await context.close();
  });

  await step("icons from the panel, while signed out", async () => {
    const context = await newContext({ permissions });
    const visitor = await context.newPage();
    await visitor.goto(url);
    await addIcons(visitor);
    assert.equal(await countElements(visitor), 4);
    await screenshot(visitor, "icons");
    await context.close();
  });

  await step("work done offline survives closing the tab", async () => {
    await page.goto(drawingURL);
    assert.equal(await countElements(page), 4);
    await alice.setOffline(true);
    await drawRectangle(page, 600, 200);
    await waitForStatus(page, "Offline");
    await screenshot(page, "offline");
    await page.getByRole("button", { name: "Back to dashboard" }).click();
    await page.getByText("Leave with unsaved changes?").waitFor();
    await confirm(page, "Leave");
    await alice.setOffline(false);
    await page.getByText("Not saved yet").waitFor();
    await page.getByRole("button", { name: "Sign out" }).first().click();
    await page.getByText("Sign out and lose changes?").waitFor();
    await confirm(page, "Cancel");
    await page.close();

    const reopened = await alice.newPage();
    await reopened.goto(drawingURL);
    await waitForStatus(reopened, "Saved");
    assert.equal(await countElements(reopened), 5);
    await reopened.close();
  });

  const dashboard = await alice.newPage();

  await step(
    "the site opens on the dashboard, links on the whiteboard",
    async () => {
      await dashboard.goto(`${url}/?whiteboard`);
      await dashboard.locator("canvas.interactive").waitFor();
      await dashboard.goto(url);
      await item(dashboard, "Work").waitFor();
      assert.equal(new URL(dashboard.url()).pathname, "/dashboard");
    },
  );

  await step("rename and move", async () => {
    await dashboard.getByRole("button", { name: "New folder" }).click();
    await dashboard.getByRole("textbox", { name: "Name" }).fill("Archive");
    await confirm(dashboard, "Create folder");
    await openMenu(dashboard, "Archive", "Rename");
    await dashboard.getByRole("textbox", { name: "Name" }).fill("Old work");
    await confirm(dashboard, "Rename");
    await openMenu(dashboard, "Old work", "Move to…");
    await dashboard.getByRole("combobox").selectOption({ label: "Work" });
    await confirm(dashboard, "Move");
    await item(dashboard, "Old work").waitFor({ state: "detached" });
    await screenshot(dashboard, "dashboard");
    // not into the folder below it
    await openMenu(dashboard, "Work", "Move to…");
    assert.deepEqual(
      await dashboard.getByRole("combobox").locator("option").allTextContents(),
      ["My drawings"],
    );
    await confirm(dashboard, "Cancel");
    await item(dashboard, "Work").click();
    await item(dashboard, "Plan (copy from this device)").waitFor();
    await screenshot(dashboard, "folder");
  });

  await step("an AI app connects, draws and edits", async () => {
    const app = await createAIApp();
    const ai = await alice.newPage();
    await ai.goto(app.address);
    await ai
      .getByRole("heading", { name: "Claude wants to access your drawings" })
      .waitFor();
    await ai.getByText("an app on this computer").waitFor();
    await screenshot(ai, "connect");
    await ai.getByRole("button", { name: "Allow" }).click();
    await app.finish();

    const { id, link } = await app.call("create_drawing", {
      name: "Sign-up flow",
      shapes: [
        {
          id: "form",
          type: "rectangle",
          x: 0,
          y: 0,
          text: "Fill in the form",
          backgroundColor: "#a5d8ff",
        },
        { id: "ok", type: "diamond", x: 340, y: -40, text: "Valid?" },
        { id: "done", type: "ellipse", x: 720, y: 0, text: "Account created" },
        { type: "arrow", from: "form", to: "ok" },
        { type: "arrow", from: "ok", to: "done", text: "yes" },
        {
          type: "arrow",
          from: "ok",
          to: "form",
          text: "no",
          points: [
            [440, 200],
            [440, 260],
            [100, 260],
            [100, 80],
          ],
        },
        {
          type: "text",
          x: 0,
          y: -120,
          text: "How sign-up works",
          fontSize: 28,
        },
      ],
    });
    assert.equal(link, `${url}/edit?file=${id}`);
    await ai.goto(link);
    const before = await countElements(ai);
    await screenshot(ai, "ai-drawing");
    // drawing it in the browser doesn't change it
    await ai.waitForTimeout(4000);
    assert.equal((await app.call("read_drawing", { id })).shapeCount, 7);
    assert.equal(await ai.getByText("changed this drawing").count(), 0);

    const edit = () =>
      app.call("edit_drawing", {
        id,
        remove: ["done"],
        add: [
          { id: "mail", type: "rectangle", x: 720, y: 0, text: "Send email" },
          { id: "end", type: "ellipse", x: 720, y: 260, text: "Done" },
          { type: "arrow", from: "mail", to: "end" },
        ],
        update: [{ id: "form", text: "Fill in the sign-up form", y: 40 }],
      });
    await edit();
    await ai.getByText("Claude changed this drawing").waitFor();
    await ai.waitForTimeout(1000);
    await screenshot(ai, "ai-changed");
    const after = await countElements(ai);
    assert.equal(after, before + 3);
    await waitForStatus(ai, "Saved");

    await ai.getByRole("button", { name: "Restore my version" }).click();
    await ai
      .getByText("Claude changed this drawing")
      .waitFor({ state: "detached" });
    await waitForStatus(ai, "Saved");
    assert.equal(await countElements(ai), before);
    await screenshot(ai, "ai-restored");
    await ai.reload();
    assert.equal(await countElements(ai), before);
    assert.equal(await ai.getByText("changed this drawing").count(), 0);

    await edit();
    await ai.getByRole("button", { name: "Keep changes" }).click();
    await ai.waitForTimeout(1500);
    await ai.reload();
    assert.equal(await countElements(ai), after);
    await ai.waitForTimeout(1500);
    assert.equal(await ai.getByText("changed this drawing").count(), 0);

    // changed here without a connection, and by the app meanwhile
    await alice.setOffline(true);
    await drawRectangle(ai, 300, 650);
    await waitForStatus(ai, "Offline");
    await app.call("edit_drawing", { id, remove: ["mail"] });
    await alice.setOffline(false);
    await ai.getByText("your version is now a separate file").waitFor();
    assert.equal(await countElements(ai), after + 1);

    // icons, looked up and joined with arrows
    const { found } = await app.call("find_icons", {
      searches: ["user", "react", "api gateway", "lambda", "s3", "postgres"],
    });
    const iconIds = found.map(({ icons }) => icons[0].id);
    assert.deepEqual(iconIds.slice(-2), ["aws/amazon-s3", "logos/postgresql"]);
    const [user, site, gateway, lambda, s3, postgres] = iconIds;
    const photos = await app.call("create_drawing", {
      name: "How photos are stored",
      shapes: [
        { id: "user", type: "icon", icon: user, x: 0, y: 150 },
        { id: "site", type: "icon", icon: site, x: 220, y: 150, text: "Site" },
        { id: "gateway", type: "icon", icon: gateway, x: 440, y: 150 },
        { id: "lambda", type: "icon", icon: lambda, x: 660, y: 150 },
        { id: "s3", type: "icon", icon: s3, x: 940, y: 0, text: "Photos" },
        { id: "db", type: "icon", icon: postgres, x: 940, y: 300 },
        { type: "arrow", from: "user", to: "site" },
        { type: "arrow", from: "site", to: "gateway" },
        { type: "arrow", from: "gateway", to: "lambda" },
        { type: "arrow", from: "lambda", to: "s3", text: "file" },
        { type: "arrow", from: "lambda", to: "db", text: "details" },
      ],
    });
    await ai.goto(photos.link);
    const drawn = await countElements(ai);
    await ai.waitForTimeout(1500);
    await screenshot(ai, "ai-icons");
    await addIcons(ai);
    await waitForStatus(ai, "Saved");
    await ai.reload();
    assert.equal(await countElements(ai), drawn + 4);
    await ai.waitForTimeout(1500);
    await screenshot(ai, "icons-account");

    await ai.goto(`${url}/dashboard?view=settings`);
    await ai.getByText("How to connect Claude").click();
    await ai
      .getByRole("button", { name: "Disconnect Claude" })
      .scrollIntoViewIfNeeded();
    await screenshot(ai, "settings-ai-apps");
    await ai.getByRole("button", { name: "Disconnect Claude" }).click();
    await confirm(ai, "Disconnect");
    await ai.getByText("None yet").waitFor();
    await assert.rejects(app.call("list_drawings", {}));
    await ai.close();
  });

  await step("cancelling gives an AI app nothing", async () => {
    const app = await createAIApp();
    const ai = await alice.newPage();
    await ai.goto(app.address);
    await ai.getByRole("button", { name: "Cancel" }).click();
    await assert.rejects(app.finish(), /access_denied/);
    await ai.goto(`${app.address}&redirect_uri=https://evil.example/`);
    await ai.getByText("sent to an address that isn't its own").waitFor();
    await screenshot(ai, "connect-refused");
    await ai.close();
  });

  await step("someone else can't open the link", async () => {
    const context = await newContext();
    const bob = await context.newPage();
    await bob.goto(drawingURL);
    await signIn(bob, `bob-${run}@example.com`);
    await bob.getByRole("heading", { name: "File not found" }).waitFor();
    await screenshot(bob, "not-found");
    await context.close();
  });

  await step("phone, in dark mode", async () => {
    const context = await newContext({
      ...devices["iPhone 13"],
      defaultBrowserType: undefined,
    });
    const phone = await context.newPage();
    await phone.goto(`${url}/dashboard?view=settings`);
    await signIn(phone, aliceEmail);
    await phone.getByLabel("Dark").check();
    await screenshot(phone, "phone-settings");
    await phone.getByRole("link", { name: "My drawings" }).click();
    await item(phone, "Work").click();
    await item(phone, "Plan").first().waitFor();
    await screenshot(phone, "phone-folder");
    assert.equal(
      await phone.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
      false,
    );
    await item(phone, "Plan").first().click();
    await phone.locator("canvas.interactive").waitFor();
    await phone.waitForTimeout(1500);
    await screenshot(phone, "phone-editor");
    await phone.getByTestId("main-menu-trigger").click();
    await phone.getByRole("menuitem", { name: "Back to dashboard" }).click();
    await item(phone, "Plan").first().waitFor();
    await context.close();
  });

  await step("delete a folder with what's in it", async () => {
    await dashboard.goto(`${url}/dashboard`);
    await openMenu(dashboard, "Work", "Delete");
    await dashboard
      .getByText("Also deletes the 2 files and 1 folder")
      .waitFor();
    await screenshot(dashboard, "delete");
    await confirm(dashboard, "Delete");
    await item(dashboard, "Work").waitFor({ state: "detached" });
    await item(dashboard, "My first drawing").waitFor();
    await dashboard.goto(drawingURL);
    await dashboard.getByRole("heading", { name: "File not found" }).waitFor();
  });

  await step("change the name, delete the account", async () => {
    await dashboard.goto(`${url}/dashboard?view=settings`);
    await dashboard.getByLabel("Display name").fill("Alice A.");
    await dashboard.getByRole("button", { name: "Save" }).click();
    await dashboard
      .locator(".accounts-header__user", { hasText: "Alice A." })
      .waitFor();
    await screenshot(dashboard, "settings");
    await dashboard.getByRole("button", { name: "Delete account" }).click();
    const [popup] = await Promise.all([
      dashboard.waitForEvent("popup"),
      confirm(dashboard, "Delete everything"),
    ]);
    await pickGoogleAccount(popup, aliceEmail);
    // the whiteboard, which still has the first drawing
    await dashboard.locator("canvas.interactive").waitFor();
    assert.equal(new URL(dashboard.url()).pathname, "/");
    await dashboard.goto(`${url}/dashboard`);
    await signIn(dashboard, aliceEmail);
    await dashboard.getByText("Nothing here yet").waitFor();
  });
});
