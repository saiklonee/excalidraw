/** What the browser tests have in common, see e2e.mjs. */
/* eslint-disable no-console */
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const { Client, StreamableHTTPClientTransport } = createRequire(
  new URL("../excalidraw-app/package.json", import.meta.url),
)("@modelcontextprotocol/client");

export const [url, screenshots] = process.argv.slice(2);
export const run = Date.now().toString(36);

export const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
export const errors = [];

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

export const newContext = async (options = {}) => {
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

export const step = async (name, test) => {
  const start = Date.now();
  await test();
  console.log(`✓ ${name} (${Date.now() - start} ms)`);
};

export const screenshot = async (page, name) => {
  if (screenshots) {
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
  }
};

/** The emulator's stand-in for Google's window. */
export const pickGoogleAccount = async (popup, email) => {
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

export const signIn = async (page, email) => {
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Continue with Google" }).click(),
  ]);
  await pickGoogleAccount(popup, email);
};

export const waitForStatus = (page, status) =>
  page
    .locator(".accounts-editor__status", { hasText: status })
    .waitFor({ timeout: 40_000 });

export const drawRectangle = async (page, x, y) => {
  await page.locator("canvas.interactive").waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 120, y + 80, { steps: 4 });
  await page.mouse.up();
};

/** One by clicking it, one by dragging it. Each has its name with it. */
export const addIcons = async (page) => {
  await page.getByRole("button", { name: "Icons", exact: true }).click();
  await page.getByLabel("Search icons").fill("s3");
  await page.getByTitle("Amazon S3", { exact: true }).click();
  await page.getByLabel("Search icons").fill("slack");
  await page
    .getByTitle("Slack", { exact: true })
    .dragTo(page.locator("canvas.interactive"), {
      targetPosition: { x: 400, y: 600 },
    });
  await page.waitForTimeout(1000);
};

/** Copied through the clipboard, as the editor isn't exposed to the page. */
export const countElements = async (page) => {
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

/** What's selected, by its place. */
export const addToLibrary = async (page, x, y) => {
  await page.mouse.click(x, y, { button: "right" });
  await page.getByText("Add to library").click();
  await page.waitForTimeout(1500);
};

export const countLibraryItems = async (page) => {
  await page.locator("canvas.interactive").waitFor();
  await page.waitForTimeout(1500);
  await page.getByTitle("Library", { exact: false }).first().click();
  await page.waitForTimeout(1000);
  const count = await page.locator(".library-unit__active").count();
  await page.locator(".sidebar__close").click();
  return count;
};

const FIRESTORE = "http://127.0.0.1:8085/v1";

const askFirestore = async (path, method, body) => {
  const response = await fetch(`${FIRESTORE}/${path}`, {
    method,
    headers: { Authorization: "Bearer owner" },
    body: JSON.stringify(body),
  });
  assert.ok(response.ok, response.statusText);
  return response.json();
};

/** As if things were put in the trash that long ago, around the rules. */
export const ageTrash = async (days) => {
  const found = await askFirestore(
    "projects/demo-excalidraw/databases/(default)/documents:runQuery",
    "POST",
    {
      structuredQuery: {
        from: [{ collectionId: "drawings", allDescendants: true }],
      },
    },
  );
  const time = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  for (const { document } of found) {
    if (document?.fields.trashedAt) {
      await askFirestore(
        `${document.name}?updateMask.fieldPaths=trashedAt`,
        "PATCH",
        { fields: { trashedAt: { timestampValue: time.toISOString() } } },
      );
    }
  }
};

export const openMenu = (page, name, action) =>
  page
    .getByRole("button", { name: `Actions for ${name}`, exact: true })
    .click()
    .then(() =>
      page.getByRole("button", { name: action, exact: true }).click(),
    );

export const item = (page, name) =>
  page.locator(".accounts-item__link", { hasText: name });

/** An AI app on this computer, as the official library makes them. */
export const createAIApp = async () => {
  let onCallback;
  const callback = new Promise((resolve) => (onCallback = resolve));
  const listener = http.createServer((request, response) => {
    response.end("Connected");
    onCallback(new URL(request.url, "http://localhost").searchParams);
  });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const redirectUrl = `http://127.0.0.1:${listener.address().port}/callback`;
  const saved = {};
  const authProvider = {
    redirectUrl,
    clientMetadata: { client_name: "Claude", redirect_uris: [redirectUrl] },
    clientInformation: () => saved.client,
    saveClientInformation: (client) => (saved.client = client),
    tokens: () => saved.tokens,
    saveTokens: (tokens) => (saved.tokens = tokens),
    redirectToAuthorization: (address) => (saved.address = address),
    saveCodeVerifier: (verifier) => (saved.verifier = verifier),
    codeVerifier: () => saved.verifier,
    saveDiscoveryState: (state) => (saved.discovery = state),
    discoveryState: () => saved.discovery,
  };
  const createTransport = () =>
    new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { authProvider });
  let client = new Client({ name: "e2e", version: "1" });
  await assert.rejects(client.connect(createTransport()));
  return {
    address: saved.address.href,
    finish: async () => {
      const answer = await callback;
      listener.close();
      listener.closeAllConnections();
      await createTransport().finishAuth(answer);
      client = new Client({ name: "e2e", version: "1" });
      await client.connect(createTransport());
    },
    call: async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
  };
};

export const confirm = (page, name) =>
  page.locator("dialog").getByRole("button", { name }).click();

export const permissions = ["clipboard-read", "clipboard-write"];

/** Fails if a page had an error as well, and closes the browser. */
export const runTest = async (test) => {
  try {
    await test();
    assert.deepEqual(errors, []);
    console.log("All passed");
  } catch (error) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const [index, page] of pages.entries()) {
      console.log(`open page ${index}:`, page.url());
      await screenshot(page, `failed-${index}`).catch(() => {});
    }
    console.log("page errors:", errors);
    throw error;
  } finally {
    await browser.close();
  }
};
