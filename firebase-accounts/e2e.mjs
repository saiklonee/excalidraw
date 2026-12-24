/**
 * Browser test of accounts, against the Firebase emulators.
 *
 *     firebase emulators:start --config firebase-accounts/firebase.json --project demo-excalidraw
 *
 * Serve the app built or run with:
 *
 *     VITE_APP_ACCOUNTS_FIREBASE_CONFIG='{"apiKey":"demo","authDomain":"localhost","projectId":"demo-excalidraw"}'
 *     VITE_APP_ACCOUNTS_EMULATOR=true
 *
 * Then: `node firebase-accounts/e2e.mjs http://localhost:3000 [screenshots folder]`.
 * Uses the repository's Playwright. `CHROMIUM_PATH` picks another browser.
 */
/* eslint-disable no-console */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium, devices } = createRequire(import.meta.url)("playwright");

const [url, screenshots] = process.argv.slice(2);
const run = Date.now().toString(36);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const errors = [];

/**
 * Stands in for Google's script that Firebase and the emulator's window talk
 * through, so that the test doesn't depend on Google. Runs in the page.
 */
const gapiStub = () => {
  const handlers = {};
  const callbacks = {};
  let setReady;
  const ready = new Promise((resolve) => (setReady = resolve));

  const createPeer = (getWindow) => ({
    register: (name, handler) => {
      handlers[name] = handler;
      getWindow().postMessage({ gapi: "ready" }, "*");
    },
    send: (name, data, callback) => {
      const id = Math.random();
      callbacks[id] = callback;
      getWindow().postMessage({ gapi: "call", name, data, id }, "*");
    },
    ping: () => ready,
    restyle: () => {},
  });

  window.addEventListener("message", async ({ data: message, source }) => {
    if (message?.gapi === "ready") {
      setReady();
    } else if (message?.gapi === "call" && handlers[message.name]) {
      const data = await handlers[message.name](message.data);
      source.postMessage({ gapi: "reply", id: message.id, data }, "*");
    } else if (message?.gapi === "reply") {
      callbacks[message.id]?.([message.data]);
    }
  });

  window.gapi = {
    load: (_name, { callback }) => callback(),
    iframes: {
      CROSS_ORIGIN_IFRAMES_FILTER: {},
      Iframe: class {},
      getContext: () => ({
        getParentIframe: () => createPeer(() => window.parent),
        open: ({ where, url }, callback) => {
          const iframe = document.createElement("iframe");
          iframe.src = url;
          iframe.style.display = "none";
          where.append(iframe);
          return callback(createPeer(() => iframe.contentWindow));
        },
      }),
    },
  };
  const onload = new URL(document.currentScript.src).searchParams.get("onload");
  window[onload ?? "gapi_onload"]?.();
};

const newContext = async (options = {}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    ...options,
  });
  context.setDefaultTimeout(15_000);
  await context.route("https://apis.google.com/js/api.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `(${gapiStub})()`,
    }),
  );
  context.on("page", (page) => {
    page.on("pageerror", (error) => {
      // Firebase throws this after each check of the pop-up's storage, even
      // when it went well
      if (!String(error).includes("auth/internal-error")) {
        errors.push(`${page.url()}: ${error}`);
      }
    });
  });
  return context;
};

const step = async (name, test) => {
  const start = Date.now();
  await test();
  console.log(`✓ ${name} (${Date.now() - start} ms)`);
};

const screenshot = async (page, name) => {
  if (screenshots) {
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
  }
};

/** The emulator's stand-in for Google's window. */
const pickGoogleAccount = async (popup, email) => {
  const existing = popup.locator(".js-reuse-account", { hasText: email });
  // it handles clicks only once loaded
  await popup.waitForLoadState("load");
  if (await existing.count()) {
    await existing.click();
    return;
  }
  await popup.locator("#add-account-button").click();
  await popup.locator("#email-input").fill(email);
  await popup.locator("#display-name-input").fill(email.split("@")[0]);
  await popup.locator("#sign-in").click();
};

const signIn = async (page, email) => {
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Continue with Google" }).click(),
  ]);
  await pickGoogleAccount(popup, email);
};

const waitForStatus = (page, status) =>
  page
    .locator(".accounts-editor__status", { hasText: status })
    .waitFor({ timeout: 40_000 });

const drawRectangle = async (page, x, y) => {
  await page.locator("canvas.interactive").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 80, { steps: 4 });
  await page.mouse.up();
};

/** Copied through the clipboard, as the editor isn't exposed to the page. */
const countElements = async (page) => {
  await page.locator("canvas.interactive").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+a");
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.keyboard.press("ControlOrMeta+c");
  await page.waitForTimeout(500);
  const text = await page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press("Escape");
  return text ? JSON.parse(text).elements.length : 0;
};

const openMenu = (page, name, action) =>
  page
    .getByRole("button", { name: `Actions for ${name}`, exact: true })
    .click()
    .then(() => page.getByRole("button", { name: action }).click());

const item = (page, name) =>
  page.locator(".accounts-item__link", { hasText: name });

const confirm = (page, name) =>
  page.locator("dialog").getByRole("button", { name }).click();

try {
  const permissions = ["clipboard-read", "clipboard-write"];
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

    // the same drawing in both, changed in both
    await drawRectangle(other, 300, 550);
    await waitForStatus(other, "Saving");
    await waitForStatus(other, "Saved");
    await drawRectangle(page, 300, 550);
    await drawRectangle(page, 500, 550);
    await page.getByText("your version is now a separate file").waitFor();
    await waitForStatus(page, "Saved");
    await screenshot(page, "conflict");
    assert.notEqual(page.url(), drawingURL);
    assert.equal(await countElements(page), 4);
    await page.reload();
    assert.equal(await countElements(page), 4);
    await other.reload();
    assert.equal(await countElements(other), 3);
    await context.close();
  });

  await step("work done offline survives closing the tab", async () => {
    await page.goto(drawingURL);
    assert.equal(await countElements(page), 3);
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
    assert.equal(await countElements(reopened), 4);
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

  assert.deepEqual(errors, []);
  console.log("All passed");
} catch (error) {
  for (const context of browser.contexts()) {
    for (const [index, page] of context.pages().entries()) {
      console.log("open page:", page.url());
      await screenshot(page, `failed-${index}`).catch(() => {});
    }
  }
  console.log("page errors:", errors);
  throw error;
} finally {
  await browser.close();
}
