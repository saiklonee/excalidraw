/**
 * Browser test of sharing drawings and drawing together. Run it like e2e.mjs.
 */
/* eslint-disable no-console */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import {
  confirm,
  countElements,
  createAIApp,
  drawRectangle,
  item,
  newContext,
  openMenu,
  permissions,
  run,
  runTest,
  screenshot,
  signIn,
  step,
  url,
  waitForStatus,
} from "./e2eHelpers.mjs";

const { devices } = createRequire(import.meta.url)("playwright");

const waitForCount = async (page, count, timeout = 8000) => {
  const start = Date.now();
  let current = await countElements(page);
  while (current !== count && Date.now() - start < timeout) {
    await page.waitForTimeout(300);
    current = await countElements(page);
  }
  assert.equal(current, count);
};

const choose = async (page, label) => {
  await page.getByRole("button", { name: /^Shared?$/ }).click();
  await page.getByLabel(label).click();
  await page
    .locator("dialog fieldset:not(:disabled)")
    .waitFor({ timeout: 20_000 });
  assert.equal(await page.getByLabel(label).isChecked(), true);
  assert.equal(await page.locator("dialog [role=alert]").count(), 0);
};

const closeDialog = async (page) => {
  await page.getByRole("button", { name: "Done" }).click();
  await page.locator("dialog").waitFor({ state: "detached" });
};

const openAsGuest = async (link, name, options) => {
  const context = await newContext({ permissions, ...options });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByText("What's your name?").waitFor();
  if (name) {
    await page.getByRole("textbox", { name: "Name" }).fill(name);
    await page.getByRole("button", { name: "Open drawing" }).click();
  } else {
    await page.getByRole("button", { name: "Skip" }).click();
  }
  await page.locator("canvas.interactive").waitFor();
  return { context, page };
};

const pasteImage = async (page, color, x, y) => {
  await page.evaluate(async (color) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    context.fillStyle = color;
    context.fillRect(0, 0, 64, 64);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
  }, color);
  await page.mouse.move(x, y);
  await page.keyboard.press("ControlOrMeta+v");
};

/** Whether that much of the canvas is of about this color. */
const waitForColor = (page, [r, g, b]) =>
  page.waitForFunction(
    ([r, g, b]) => {
      const canvas = document.querySelector("canvas.static");
      const { data } = canvas
        .getContext("2d")
        .getImageData(0, 0, canvas.width, canvas.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (
          Math.abs(data[i] - r) +
            Math.abs(data[i + 1] - g) +
            Math.abs(data[i + 2] - b) <
          20
        ) {
          count++;
        }
      }
      return count > 1000;
    },
    [r, g, b],
    { timeout: 15_000 },
  );

await runTest(async () => {
  const alice = await newContext({ permissions });
  const page = await alice.newPage();
  let link;
  let guest;

  await step("the owner shares a drawing for editing", async () => {
    await page.goto(`${url}/dashboard`);
    await signIn(page, `owner-${run}@example.com`);
    await page.getByRole("button", { name: "New drawing" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Team plan");
    await confirm(page, "Create drawing");
    await drawRectangle(page, 400, 300);
    await pasteImage(page, "#e03131", 300, 550);
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await screenshot(page, "share-off");
    await page.keyboard.press("Escape");
    await choose(page, "Anyone with the link can edit");
    await page.getByRole("button", { name: "Copy link" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
    link = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(link, /\/shared\?by=[^&]+&file=[^&]+$/);
    await screenshot(page, "share-on");
    await closeDialog(page);
  });

  await step("someone without an account opens the link", async () => {
    guest = await openAsGuest(link, "Bob");
    await waitForCount(guest.page, 2);
    await waitForColor(guest.page, [224, 49, 49]);
  });

  await step("both see each other's changes at once", async () => {
    await page.locator(".UserList__pill, .UserList .Avatar").first().waitFor();
    await drawRectangle(guest.page, 700, 200);
    const start = Date.now();
    await waitForCount(page, 3, 3000);
    console.log(`  seen within ${Date.now() - start} ms`);
    await drawRectangle(page, 700, 400);
    await waitForCount(guest.page, 4, 3000);
    await pasteImage(guest.page, "#2f9e44", 1000, 600);
    await waitForCount(page, 5);
    await waitForColor(page, [47, 158, 68]);
    await guest.page.mouse.move(640, 480, { steps: 5 });
    await page.mouse.move(560, 520, { steps: 5 });
    await page.waitForTimeout(500);
    await screenshot(page, "live-owner");
    await screenshot(guest.page, "live-guest");
  });

  await step("deleting and undoing show as well", async () => {
    await page.keyboard.press("Escape");
    await page.mouse.click(700, 440);
    await page.keyboard.press("Delete");
    // counting selects everything, which would be what's undone
    await waitForCount(guest.page, 4, 3000);
    await page.keyboard.press("ControlOrMeta+z");
    await waitForCount(page, 5);
    await waitForCount(guest.page, 5, 3000);
  });

  await step("it's all in the owner's account", async () => {
    await waitForStatus(page, "Saved");
    await waitForStatus(guest.page, "Saved");
    await page.reload();
    await waitForCount(page, 5);
    await waitForColor(page, [47, 158, 68]);
    await guest.page.reload();
    // it remembers the name
    await waitForCount(guest.page, 5);
  });

  await step("the guest's changes are saved without the owner", async () => {
    await page.getByRole("button", { name: "Back to dashboard" }).click();
    await page.getByText("Shared", { exact: true }).first().waitFor();
    await screenshot(page, "dashboard-shared");
    await drawRectangle(guest.page, 240, 100);
    await waitForStatus(guest.page, "Saving");
    await waitForStatus(guest.page, "Saved");
    // and what isn't saved yet isn't lost
    await drawRectangle(guest.page, 240, 330);
    await guest.page.waitForTimeout(500);
    await guest.page.close({ runBeforeUnload: false });
    await item(page, "Team plan").click();
    await waitForCount(page, 7);
    await waitForStatus(page, "Saved");
    await page.waitForTimeout(12_000);
    await page.reload();
    await waitForCount(page, 7);
  });

  await step("both offline for a while: nothing is lost", async () => {
    guest.page = await guest.context.newPage();
    await guest.page.goto(link);
    await waitForCount(guest.page, 7);
    await guest.context.setOffline(true);
    await drawRectangle(guest.page, 900, 100);
    await waitForStatus(guest.page, "Offline");
    await drawRectangle(page, 900, 250);
    await guest.context.setOffline(false);
    await waitForCount(page, 9, 20_000);
    await waitForCount(guest.page, 9, 20_000);
    await waitForStatus(guest.page, "Saved");
    await waitForStatus(page, "Saved");
    assert.equal(await page.getByText("separate file").count(), 0);
  });

  await step("an AI app edits while both draw", async () => {
    const app = await createAIApp();
    const ai = await alice.newPage();
    await ai.goto(app.address);
    await ai.getByRole("button", { name: "Allow" }).click();
    await app.finish();
    await ai.close();
    const id = new URL(link).searchParams.get("file");
    await drawRectangle(guest.page, 1000, 350);
    await app.call("edit_drawing", {
      id,
      add: [{ type: "ellipse", x: 0, y: 700, width: 100, height: 60 }],
    });
    await waitForCount(page, 11, 15_000);
    await waitForCount(guest.page, 11, 15_000);
    await page.getByText("Claude changed this drawing").waitFor();
    assert.equal(
      await guest.page.getByText("Claude changed this drawing").count(),
      0,
    );
    await page.getByRole("button", { name: "Keep changes" }).click();
    await waitForStatus(page, "Saved");
  });

  await step("view only: the guest sees, but can't change", async () => {
    await choose(page, "Anyone with the link can view");
    await closeDialog(page);
    await waitForStatus(guest.page, "View only");
    await drawRectangle(guest.page, 300, 100);
    await drawRectangle(page, 300, 100);
    await waitForCount(page, 12);
    // copying isn't there in view mode, so look at the picture
    await guest.page.waitForTimeout(1500);
    await screenshot(guest.page, "view-only");
    await guest.page.waitForTimeout(4000);
    await page.reload();
    await waitForCount(page, 12);
  });

  await step("on a phone, without a name", async () => {
    const phone = await openAsGuest(link, null, {
      ...devices["iPhone 13"],
      defaultBrowserType: undefined,
      permissions: [],
    });
    await phone.page.waitForTimeout(1500);
    await screenshot(phone.page, "phone-shared");
    assert.equal(await phone.page.locator(".disable-view-mode").count(), 0);
    await phone.context.close();
  });

  await step("go back to before sharing", async () => {
    await page.getByRole("button", { name: "Shared", exact: true }).click();
    await page
      .getByRole("button", { name: "Go back to before sharing" })
      .click();
    await screenshot(page, "share-go-back");
    await confirm(page, "Go back");
    await page.locator("dialog").waitFor({ state: "detached" });
    await page.waitForTimeout(500);
    await screenshot(page, "gone-back");
    await page.keyboard.press("ControlOrMeta+z");
    await waitForCount(page, 12);
    await page.getByRole("button", { name: "Shared", exact: true }).click();
    await page
      .getByRole("button", { name: "Go back to before sharing" })
      .click();
    await confirm(page, "Go back");
    await waitForCount(page, 2);
    await waitForStatus(page, "Saved");
  });

  await step("turning sharing off closes it for the guest", async () => {
    await choose(page, "Only you");
    await screenshot(page, "share-turned-off");
    await closeDialog(page);
    await guest.page
      .getByRole("heading", { name: "This drawing isn't shared anymore" })
      .waitFor();
    await screenshot(guest.page, "not-shared");
    await guest.page.reload();
    await guest.page
      .getByRole("heading", { name: "This drawing isn't shared anymore" })
      .waitFor();
    await page.reload();
    await waitForCount(page, 2);
    await waitForColor(page, [224, 49, 49]);
  });

  await step("deleting a shared drawing closes it as well", async () => {
    await choose(page, "Anyone with the link can edit");
    await closeDialog(page);
    await guest.page.reload();
    await waitForCount(guest.page, 2);
    await page.getByRole("button", { name: "Back to dashboard" }).click();
    await openMenu(page, "Team plan", "Delete");
    await confirm(page, "Delete");
    await guest.page
      .getByRole("heading", { name: "This drawing isn't shared anymore" })
      .waitFor();
  });

  await step("the whiteboard's drawing is shared from an account", async () => {
    const context = await newContext({ permissions });
    const visitor = await context.newPage();
    await visitor.goto(url);
    await drawRectangle(visitor, 400, 300);
    await visitor.waitForTimeout(1000);
    await visitor.getByRole("button", { name: "Share", exact: true }).click();
    await visitor.getByText("Draw together").waitFor();
    await screenshot(visitor, "whiteboard-share");
    await visitor.getByRole("button", { name: "Sign in to share" }).click();
    await visitor.getByRole("heading", { name: /share/ }).waitFor();
    await screenshot(visitor, "sign-in-to-share");
    await signIn(visitor, `carol-${run}@example.com`);
    await visitor.getByText("Who can open it").waitFor();
    await visitor.getByLabel("Anyone with the link can edit").click();
    await visitor.getByRole("button", { name: "Copy link" }).click();
    const sharedLink = await visitor.evaluate(() =>
      navigator.clipboard.readText(),
    );
    await closeDialog(visitor);
    await waitForCount(visitor, 1);
    const other = await openAsGuest(sharedLink, "Dave");
    await waitForCount(other.page, 1);
    // their own link takes the owner to the drawing itself
    await visitor.goto(sharedLink);
    await visitor
      .getByRole("button", { name: "Shared", exact: true })
      .waitFor();
    assert.equal(new URL(visitor.url()).pathname, "/edit");
    await other.context.close();
    await context.close();
  });

  await step("links to live rooms of before explain themselves", async () => {
    const context = await newContext({ permissions });
    const visitor = await context.newPage();
    const room = "#room=0123456789abcdef0123,abcdefghijklmnopqrstuv";
    await visitor.goto(`${url}/${room}`);
    await visitor
      .getByRole("heading", { name: "This link doesn't work anymore" })
      .waitFor();
    await screenshot(visitor, "old-room");
    await visitor.getByRole("button", { name: "Open the whiteboard" }).click();
    await drawRectangle(visitor, 400, 300);
    // in a tab with the whiteboard open
    await visitor.evaluate((hash) => (location.hash = hash), room);
    await visitor
      .getByRole("heading", { name: "This link doesn't work anymore" })
      .waitFor();
    await visitor.getByRole("button", { name: "Open the whiteboard" }).click();
    await waitForCount(visitor, 1);
    await context.close();
  });
});
