/**
 * Browser test of teams, see README.md:
 *
 *     node firebase-accounts/e2eTeams.mjs <url> [folder for screenshots]
 */
import assert from "node:assert/strict";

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

const getEmail = (name) => `${name}-${run}@example.com`;

const openPage = async (address, options) => {
  const context = await newContext({ permissions, ...options });
  const page = await context.newPage();
  await page.goto(address);
  return page;
};

const heading = (page, name) =>
  page.getByRole("heading", { name, exact: true, level: 1 });

const team = (page, name) =>
  page
    .getByRole("navigation", { name: "Teams" })
    .getByRole("link", { name, exact: true });

const closeDialog = async (page) => {
  await page.getByRole("button", { name: "Done" }).click();
  await page.locator("dialog").waitFor({ state: "detached" });
};

const newDrawing = async (page, name) => {
  await page.getByRole("button", { name: "New drawing" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await confirm(page, "Create drawing");
  await page.locator("canvas.interactive").waitFor();
};

const waitForCount = async (page, count) => {
  const end = Date.now() + 20_000;
  let found;
  do {
    found = await countElements(page);
  } while (found !== count && Date.now() < end);
  assert.equal(found, count);
};

const backToDashboard = (page) =>
  page.getByRole("button", { name: "Back to dashboard" }).click();

/** Replaces the invite, if there is one, so that it lets in as `role`. */
const getInvite = async (page, role) => {
  await page.getByRole("button", { name: "Members" }).click();
  const link = page.getByLabel("Invite link");
  const select = page.getByLabel("They join as", { exact: true }).last();
  await select.waitFor();
  const previous = (await link.count()) ? await link.inputValue() : "";
  if (previous && (await select.inputValue()) === role) {
    await page.getByRole("button", { name: "Replace the link" }).click();
  } else {
    await select.selectOption(role);
    if (!previous) {
      await page.getByRole("button", { name: "Create invite link" }).click();
    }
  }
  await page.waitForFunction((previous) => {
    const input = document.querySelector('[aria-label="Invite link"]');
    return input && input.value !== previous;
  }, previous);
  await page.locator("dialog button:disabled").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Copy link" }).click();
  await page.getByRole("button", { name: "Copied" }).waitFor();
  return page.evaluate(() => navigator.clipboard.readText());
};

const join = async (link, name, options) => {
  const page = await openPage(link, options);
  await heading(page, "Sign in to join “Design”").waitFor();
  await signIn(page, getEmail(name));
  await heading(page, "Join “Design”?").waitFor();
  await screenshot(page, `join-${name}`);
  await page.getByRole("button", { name: "Join team" }).click();
  await heading(page, "Design").waitFor();
  return page;
};

await runTest(async () => {
  let owner;
  let editor;
  let viewer;
  let editorLink;
  let link;
  let drawingURL;

  await step("someone makes a team", async () => {
    owner = await openPage(`${url}/dashboard`);
    await signIn(owner, getEmail("owner"));
    await owner.getByRole("button", { name: "New team" }).click();
    await owner.getByRole("textbox", { name: "Name" }).fill("Design");
    await confirm(owner, "Create team");
    await heading(owner, "Design").waitFor();
    await owner.getByText("You own this team.").waitFor();
    assert.equal(
      await team(owner, "Design").getAttribute("aria-current"),
      "page",
    );
  });

  await step("others join with links, as what those say", async () => {
    editorLink = await getInvite(owner, "editor");
    editor = await join(editorLink, "editor");
    await owner.getByText(getEmail("editor")).waitFor();
    await closeDialog(owner);
    const viewerLink = await getInvite(owner, "viewer");
    viewer = await join(viewerLink, "viewer", {
      viewport: { width: 390, height: 844 },
    });
    await owner.getByText(getEmail("viewer")).waitFor();
    await screenshot(owner, "members");
    await closeDialog(owner);

    const late = await openPage(editorLink);
    await heading(late, "This invite link doesn't work anymore").waitFor();
    await late.context().close();
  });

  await step("they draw together without a link", async () => {
    await newDrawing(editor, "Poster");
    drawingURL = editor.url();
    assert.match(drawingURL, /\/edit\?team=\w{20}&file=/);
    await item(owner, "Poster").click();
    await drawRectangle(editor, 400, 300);
    await waitForCount(owner, 1);
    await drawRectangle(owner, 700, 300);
    await waitForCount(editor, 2);
    await owner.locator(".UserList__collaborator, .UserList").first().waitFor();
    await screenshot(owner, "together");
    await waitForStatus(editor, "Saved");
  });

  await step("viewers look on and comment, but change nothing", async () => {
    await heading(viewer, "Design").waitFor();
    assert.equal(
      await viewer.getByRole("button", { name: "New drawing" }).count(),
      0,
    );
    assert.equal(
      await viewer.getByRole("button", { name: /^Actions for/ }).count(),
      0,
    );
    await screenshot(viewer, "viewer-dashboard");
    await viewer.goto(drawingURL);
    await viewer.locator("canvas.interactive").waitFor();
    await viewer.getByText("View and comment").waitFor();
    await viewer.setViewportSize({ width: 1280, height: 800 });
    await drawRectangle(owner, 400, 500);
    await waitForCount(editor, 3);
    await backToDashboard(editor);
    await viewer.waitForTimeout(1000);
    await screenshot(viewer, "viewer-drawing");
    await viewer.getByTitle("Comments", { exact: true }).click();
    await viewer.getByRole("button", { name: "Add a comment" }).click();
    await viewer.mouse.click(460, 340);
    const thread = viewer.locator(".comment-thread");
    await thread.getByRole("textbox").fill("Bigger?");
    await thread.getByRole("button", { name: "Comment" }).click();
    await owner.locator("button.comment-pin").waitFor();
    // typing a shape's key draws nothing
    await viewer.mouse.click(300, 700);
    await waitForStatus(viewer, "View and comment");
    await item(editor, "Poster").getByText("1 new comment").waitFor();
  });

  await step("a team's drawing is shared with a link", async () => {
    await owner.getByRole("button", { name: "Share", exact: true }).click();
    await owner.getByText("Only the team").waitFor();
    await owner.getByLabel("Anyone with the link can edit").click();
    await owner
      .locator("dialog fieldset:not(:disabled)")
      .waitFor({ timeout: 20_000 });
    await owner.getByRole("button", { name: "Copy link" }).click();
    await owner.getByRole("button", { name: "Copied" }).waitFor();
    link = await owner.evaluate(() => navigator.clipboard.readText());
    await screenshot(owner, "share");
    assert.match(link, /\/shared\?team=\w{20}&file=/);

    const guest = await openPage(link);
    await guest.getByRole("textbox", { name: "Name" }).fill("Gus");
    await guest.getByRole("button", { name: "Open drawing" }).click();
    await waitForCount(guest, 3);
    await drawRectangle(guest, 700, 500);
    await waitForCount(owner, 4).catch(async () => {
      await closeDialog(owner);
      await waitForCount(owner, 4);
    });
    if (await owner.locator("dialog").count()) {
      await closeDialog(owner);
    }
    // a member gets to the team's own page
    await editor.goto(link);
    await editor.waitForURL(/\/edit\?team=/);

    await owner.getByRole("button", { name: "Shared", exact: true }).click();
    await owner.getByLabel("Only the team").click();
    await guest.getByText("This drawing isn't shared anymore").waitFor();
    await owner
      .locator("dialog fieldset:not(:disabled)")
      .waitFor({ timeout: 20_000 });
    await closeDialog(owner);
    await guest.context().close();
    // for the team it goes on
    await drawRectangle(owner, 950, 500);
    await waitForCount(editor, 5);
    await waitForStatus(owner, "Saved");
  });

  await step("a viewer becomes an editor, and back", async () => {
    const setRole = async (role) => {
      await owner.getByRole("button", { name: "Members" }).click();
      await owner
        .getByLabel(`Role of ${getEmail("viewer").split("@")[0]}`)
        .selectOption(role);
      await owner
        .locator("dialog select:disabled")
        .first()
        .waitFor({ state: "detached" });
      await closeDialog(owner);
    };
    await backToDashboard(owner);
    await heading(owner, "Design").waitFor();
    await setRole("editor");
    await waitForStatus(viewer, "Saved");
    await drawRectangle(viewer, 1000, 300);
    await waitForCount(editor, 6);
    await waitForStatus(viewer, "Saved");
    await setRole("viewer");
    await waitForStatus(viewer, "View and comment");
  });

  await step("whoever is removed is shut out, drawing or not", async () => {
    await owner.getByRole("button", { name: "Members" }).click();
    await owner
      .getByRole("button", {
        name: `Remove ${getEmail("editor").split("@")[0]}`,
      })
      .click();
    await screenshot(owner, "remove");
    await confirm(owner, "Remove");
    await heading(editor, "You aren't in this team").waitFor();
    await screenshot(editor, "removed");
    await closeDialog(owner);
    await editor.goto(drawingURL);
    await heading(editor, "You aren't in this team").waitFor();
    await editor.goto(link);
    await heading(editor, "This drawing isn't shared anymore").waitFor();
    await editor.goto(`${url}/dashboard`);
    await editor.getByRole("button", { name: "New team" }).waitFor();
    assert.equal(await team(editor, "Design").count(), 0);
  });

  await step("drawings move between the account and the team", async () => {
    await owner
      .getByRole("navigation", { name: "Drawings" })
      .getByRole("link", { name: "My drawings" })
      .click();
    await newDrawing(owner, "Sketch");
    await drawRectangle(owner, 400, 300);
    await waitForStatus(owner, "Saved");
    await backToDashboard(owner);
    await openMenu(owner, "Sketch", "Move to…");
    await owner.getByLabel("Move to").selectOption({ label: "Design" });
    await owner.getByText("Everyone in the team will see it").waitFor();
    await screenshot(owner, "move");
    await confirm(owner, "Move");
    await owner.getByText("“Sketch” is now in “Design”.").waitFor();
    assert.equal(await item(owner, "Sketch").count(), 0);
    await team(owner, "Design").click();
    await item(owner, "Sketch").click();
    await waitForCount(owner, 1);
    await backToDashboard(owner);
    await openMenu(owner, "Poster", "Move to…");
    await owner.getByLabel("Move to").selectOption({ label: "My drawings" });
    await confirm(owner, "Move");
    await owner.getByText("“Poster” is now in My drawings.").waitFor();
    // who had it open is told
    await heading(viewer, "File not found").waitFor();
  });

  await step("an AI app gets the teams it's given", async () => {
    const app = await createAIApp();
    const connecting = await owner.context().newPage();
    await connecting.goto(app.address);
    await connecting.getByLabel("Design").check();
    await screenshot(connecting, "connect");
    await connecting.getByRole("button", { name: "Allow" }).click();
    await app.finish();
    await connecting.close();
    const { teams, drawings } = await app.call("list_drawings", {});
    assert.deepEqual(
      teams.map(({ name }) => name),
      ["Design"],
    );
    assert.deepEqual(drawings.map(({ name }) => name).sort(), [
      "Poster",
      "Sketch",
    ]);
    await app.call("create_drawing", {
      name: "By Claude",
      inFolder: teams[0].id,
      shapes: [{ type: "rectangle", x: 0, y: 0, text: "Hi" }],
    });
    await team(owner, "Design").click();
    await item(owner, "By Claude").waitFor();
    await screenshot(owner, "team-dashboard");
  });

  await step("the team is trashed in, renamed and deleted", async () => {
    await openMenu(owner, "Sketch", "Delete");
    await owner.getByRole("link", { name: "Team trash" }).click();
    await heading(owner, "Trash of “Design”").waitFor();
    await screenshot(owner, "team-trash");
    await owner.getByRole("button", { name: "Restore Sketch" }).click();
    await owner.getByText("“Sketch” is back in “Design”.").waitFor();
    await owner
      .getByRole("navigation", { name: "Folder path" })
      .getByRole("link", { name: "Design" })
      .click();
    await owner.getByRole("button", { name: "Rename team" }).click();
    await owner.getByRole("textbox", { name: "Name" }).fill("Product");
    await confirm(owner, "Rename");
    await heading(owner, "Product").waitFor();
    await viewer.goto(`${url}/dashboard`);
    await team(viewer, "Product").click();
    await item(viewer, "Sketch").waitFor();

    await owner.getByRole("link", { name: "Settings" }).click();
    await owner.getByText("also uses “Product”").waitFor();
    await owner.getByRole("button", { name: "Delete account" }).click();
    await owner.getByText("The teams you own are deleted as well").waitFor();
    await screenshot(owner, "delete-account");
    await confirm(owner, "Cancel");
    await owner.goBack();
    await owner.getByRole("button", { name: "Delete team" }).click();
    await confirm(owner, "Delete team");
    await heading(owner, "My drawings").waitFor();
    assert.equal(await team(owner, "Product").count(), 0);
    await item(owner, "Poster").waitFor();
    await heading(viewer, "You aren't in this team").waitFor();
  });
});
