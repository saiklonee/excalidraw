/**
 * Browser test of comments and call links, see README.md:
 *
 *     node firebase-accounts/e2eComments.mjs <url> [folder for screenshots]
 */
import assert from "node:assert/strict";

import {
  confirm,
  drawRectangle,
  item,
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

const pins = (page) => page.locator("button.comment-pin");
const thread = (page) => page.locator(".comment-thread");

const waitForPins = (page, count) =>
  page.waitForFunction(
    (count) => document.querySelectorAll("button.comment-pin").length === count,
    count,
  );

const openPanel = async (page) => {
  if (!(await page.locator(".comments-panel").isVisible())) {
    await page.getByTitle("Comments", { exact: true }).click();
  }
};

const addComment = async (page, x, y, text) => {
  await openPanel(page);
  await page.getByRole("button", { name: "Add a comment" }).click();
  await page.getByText("where the comment goes").waitFor();
  await page.mouse.click(x, y);
  await thread(page).getByRole("textbox").fill(text);
  await thread(page).getByRole("button", { name: "Comment" }).click();
  await thread(page).locator("li", { hasText: text }).waitFor();
};

const reply = async (page, text) => {
  await thread(page).getByRole("textbox").fill(text);
  await page.keyboard.press("Enter");
  await thread(page).locator("li", { hasText: text }).waitFor();
};

const choose = async (page, label) => {
  await page.getByRole("button", { name: /^Shared?$/ }).click();
  await page.getByLabel(label).click();
  await page
    .locator("dialog fieldset:not(:disabled)")
    .waitFor({ timeout: 20_000 });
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
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Open drawing" }).click();
  await page.locator("canvas.interactive").waitFor();
  return { context, page };
};

const getPlace = async (page) => {
  const { x, y } = await pins(page).first().boundingBox();
  return { x: Math.round(x), y: Math.round(y) };
};

await runTest(async () => {
  const context = await newContext({ permissions });
  const page = await context.newPage();
  let link;
  let guest;

  await step("the owner comments on a shape", async () => {
    await page.goto(`${url}/dashboard`);
    await signIn(page, `comments-${run}@example.com`);
    await page.getByRole("button", { name: "New drawing" }).click();
    await page.getByRole("textbox", { name: "Name" }).fill("Poster");
    await confirm(page, "Create drawing");
    await drawRectangle(page, 400, 300);
    await addComment(page, 400, 340, "Is this the right size?");
    await waitForPins(page, 1);
    await reply(page, "Asking for a friend");
    await screenshot(page, "comment-owner");
    await thread(page).getByRole("button", { name: "Close" }).click();
    await waitForStatus(page, "Saved");
  });

  await step("the pin moves with its shape, and with the view", async () => {
    const before = await getPlace(page);
    await page.mouse.move(460, 300);
    await page.mouse.down();
    await page.mouse.move(560, 360, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    const moved = await getPlace(page);
    assert.ok(Math.abs(moved.x - before.x - 100) < 3, JSON.stringify(moved));
    assert.ok(Math.abs(moved.y - before.y - 60) < 3, JSON.stringify(moved));
    await page.mouse.move(300, 600);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(300);
    const scrolled = await getPlace(page);
    assert.ok(Math.abs(scrolled.y - moved.y + 100) < 3);
    await page.mouse.wheel(0, -100);
    // undoing doesn't touch comments
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(300);
    assert.deepEqual(await getPlace(page), before);
    await waitForPins(page, 1);
  });

  await step("those who can only view see no comments", async () => {
    await choose(page, "Anyone with the link can view");
    await page.getByRole("button", { name: "Copy link" }).click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
    link = await page.evaluate(() => navigator.clipboard.readText());
    await closeDialog(page);
    guest = await openAsGuest(link, "Bob");
    await guest.page.getByText("View only").waitFor();
    await guest.page.waitForTimeout(1500);
    assert.equal(await pins(guest.page).count(), 0);
    assert.equal(
      await guest.page.getByTitle("Comments", { exact: true }).count(),
      0,
    );
  });

  await step("a guest comments without an account", async () => {
    await choose(page, "Anyone with the link can comment");
    await screenshot(page, "share-comment");
    await closeDialog(page);
    // it's the page they have open
    await guest.page.getByText("View and comment").waitFor();
    await waitForPins(guest.page, 1);
    await pins(guest.page).first().click();
    await thread(guest.page).getByText("Owner").first().waitFor();
    assert.equal(
      await thread(guest.page).getByRole("button", { name: "Delete" }).count(),
      0,
    );
    await reply(guest.page, "It's fine");
    await thread(guest.page).getByRole("button", { name: "Edit" }).click();
    await thread(guest.page)
      .getByRole("textbox", { name: "Change your comment" })
      .fill("It's too big");
    await thread(guest.page).getByRole("button", { name: "Save" }).click();
    await thread(guest.page).getByText("It's too big").waitFor();
    await screenshot(guest.page, "comment-guest");
    await thread(guest.page).getByRole("button", { name: "Close" }).click();
    await addComment(guest.page, 700, 550, "Spam 1");
    await addComment(guest.page, 760, 600, "Spam 2");
    await waitForPins(page, 3);
  });

  await step(
    "the guest is still a guest, and keeps their comments",
    async () => {
      await guest.page.reload();
      await waitForPins(guest.page, 3);
      await pins(guest.page).first().click();
      await thread(guest.page).getByRole("button", { name: "Edit" }).waitFor();
      const other = await guest.context.newPage();
      await other.goto(`${url}/dashboard`);
      await other
        .getByRole("button", { name: "Continue with Google" })
        .waitFor();
      await other.close();
    },
  );

  await step("the dashboard shows what's new", async () => {
    await page.goto(`${url}/dashboard`);
    await item(page, "Poster").waitFor();
    await page.waitForTimeout(1500);
    // they had it open
    assert.equal(await page.getByText("new comment").count(), 0);
    await addComment(guest.page, 300, 600, "Anyone there?");
    await item(page, "Poster").getByText("1 new comment").waitFor();
    await reply(guest.page, "Hello?");
    await item(page, "Poster").getByText("2 new comments").waitFor();
    await screenshot(page, "comments-dashboard");
    await item(page, "Poster").click();
    await waitForPins(page, 4);
    await page.waitForTimeout(1500);
    await page.goto(`${url}/dashboard`);
    await item(page, "Poster").waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await page.getByText("new comment").count(), 0);
    await item(page, "Poster").click();
    await waitForPins(page, 4);
  });

  await step("the owner resolves, and clears away someone's", async () => {
    await pins(page).first().click();
    await thread(page).getByRole("button", { name: "Resolve" }).click();
    await waitForPins(page, 3);
    await waitForPins(guest.page, 3);
    await openPanel(page);
    await page.getByLabel("Show 1 resolved comment").click();
    await screenshot(page, "comments-panel");
    await page.locator(".comments-panel li").last().click();
    await thread(page).getByRole("button", { name: "Reopen" }).click();
    await waitForPins(page, 4);
    await thread(page)
      .getByRole("button", { name: "Delete all by Bob" })
      .click();
    await confirm(page, "Delete all");
    await waitForPins(page, 1);
    await waitForPins(guest.page, 1);
    await thread(page).getByText("Asking for a friend").waitFor();
    assert.equal(await thread(page).getByText("too big").count(), 0);
  });

  await step("a call link for everyone in the drawing", async () => {
    await choose(page, "Anyone with the link can comment");
    await page.getByLabel("Call link").fill("not a link");
    await page.getByRole("button", { name: "Save" }).click();
    await page.getByText("That isn't a link").waitFor();
    await page.getByLabel("Call link").fill("meet.google.com/abc-defg-hij");
    await page.getByRole("button", { name: "Save" }).click();
    await closeDialog(page);
    for (const each of [page, guest.page]) {
      const call = each.getByRole("link", { name: "Join call" });
      await call.waitFor();
      assert.equal(
        await call.getAttribute("href"),
        "https://meet.google.com/abc-defg-hij",
      );
    }
    await screenshot(page, "call");
  });

  await step("on a phone, in the dark", async () => {
    const phone = await openAsGuest(link, "Dana", {
      viewport: { width: 390, height: 664 },
      hasTouch: true,
      isMobile: true,
      colorScheme: "dark",
    });
    await waitForPins(phone.page, 1);
    await screenshot(phone.page, "comments-phone");
    await phone.page.locator(".main-menu-trigger").click();
    await phone.page
      .locator(".dropdown-menu")
      .getByText("Comments", { exact: true })
      .click();
    await phone.page.getByRole("button", { name: "Add a comment" }).click();
    await phone.page.getByText("Tap where the comment goes").waitFor();
    await phone.page.touchscreen.tap(200, 300);
    await thread(phone.page).getByRole("textbox").fill("From my phone");
    await screenshot(phone.page, "comment-phone");
    await thread(phone.page).getByRole("button", { name: "Comment" }).click();
    await waitForPins(page, 2);
    await phone.context.close();
  });

  await step("nothing is left once the link only shows it", async () => {
    await choose(page, "Anyone with the link can view");
    await closeDialog(page);
    await guest.page.getByText("View only").waitFor();
    await waitForPins(guest.page, 0);
    await waitForPins(page, 2);
  });
});
