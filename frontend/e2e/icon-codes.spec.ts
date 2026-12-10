import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

// Icon codes (ADR-0041): typed `(/)` etc. become status icons in the card
// description and card titles, drawn by the bundled Synkban Icons font.

async function boardWithCard(request: APIRequestContext, name: string) {
  const board = await (await request.post("/api/boards", { data: { title: name } })).json();
  const list = await (
    await request.post(`/api/boards/${board.id}/lists`, { data: { title: "Todo" } })
  ).json();
  const card = await (
    await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Icon card" } })
  ).json();
  return { board, list, card };
}

/// A computed `font-family` led by the icon font (quotes vary by engine).
const ICON_FONT_FIRST = /^"?Synkban Icons"?,/;

const settle = (page: Page) => page.evaluate(() => new Promise((r) => setTimeout(r, 50)));

const cardJson = async (request: APIRequestContext, boardId: string) =>
  (await (await request.get(`/api/boards/${boardId}`)).json()).lists[0].cards[0];

/// The disc colour of `ch` drawn with the page's icon font on a canvas:
/// proves the font loaded and its colour layers are used.
const discColour = (page: Page, ch: string) =>
  page.evaluate(async (ch) => {
    await document.fonts.load('64px "Synkban Icons"', ch);
    const c = document.createElement("canvas");
    c.width = c.height = 80;
    const ctx = c.getContext("2d")!;
    ctx.font = '64px "Synkban Icons"';
    ctx.textBaseline = "alphabetic";
    ctx.fillText(ch, 8, 60);
    // Left of the symbol: the disc's centre is 0.5 em in and 0.33 em up,
    // its radius 0.43 em; sample 0.75 radius left of the centre.
    const [r, g, b] = ctx.getImageData(Math.round(8 + 32 - 0.75 * 0.43 * 64), Math.round(60 - 0.33 * 64), 1, 1).data;
    return [r, g, b];
  }, ch);

test("description: codes become icons, Backspace restores, code stays code, saved as text", async ({
  page,
  request,
}) => {
  const { board } = await boardWithCard(request, "Icon codes editor");
  await page.goto(`/board/${board.id}`);
  await page.locator(".card", { hasText: "Icon card" }).click();
  const editor = page.locator(".editor-wrapper .ProseMirror");
  await editor.click();

  await page.keyboard.type("(/) (x) (+) (-) (i) (?) (!) (*) f(x)");
  await expect(editor).toHaveText("✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐ f(x)");

  // Backspace right after a replacement brings the code back.
  await page.keyboard.type(" (x)");
  await expect(editor).toHaveText("✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐ f(x) ❌");
  await page.keyboard.press("Backspace");
  await expect(editor).toHaveText("✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐ f(x) (x)");

  // Inline code keeps the code: type on at the end of a code span.
  await page.keyboard.press("Enter");
  await page.keyboard.type("let");
  for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowLeft");
  await settle(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("i");
  await expect(editor.locator("code")).toHaveText("let");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" (x)");
  await expect(editor.locator("code")).toHaveText("let (x)");

  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(async () => (await cardJson(request, board.id)).description).toContain("✅ ❌ ➕ ⛔ ℹ ❓ ⚠ ⭐");

  // The icons are drawn by the bundled colour font, not a system emoji font.
  await expect(page.locator("body")).toHaveCSS("font-family", ICON_FONT_FIRST);
  expect(await discColour(page, "✅")).toEqual([0x22, 0xa0, 0x6b]);
  expect(await discColour(page, "❌")).toEqual([0xc9, 0x37, 0x2c]);
  expect(await discColour(page, "ℹ")).toEqual([0x1d, 0x7a, 0xfc]);
});

test("card titles: quick add and the detail title convert, Backspace and Mod+Z restore", async ({
  page,
  request,
  browserName,
}) => {
  const { board } = await boardWithCard(request, "Icon codes titles");
  await page.goto(`/board/${board.id}`);

  // Quick add (tokens still work next to icons).
  await page.locator(".list .add-trigger").click();
  const add = page.locator(".list .add-form input");
  await add.pressSequentially("Release (/) done (x)");
  await expect(add).toHaveValue("Release ✅ done ❌");
  // Inputs don't inherit the page font by default; these must, for the icons.
  await expect(add).toHaveCSS("font-family", ICON_FONT_FIRST);
  await page.keyboard.press("Backspace");
  await expect(add).toHaveValue("Release ✅ done (x)");
  await add.pressSequentially(" (!)");
  await expect(add).toHaveValue("Release ✅ done (x) ⚠");
  // The browser's own undo takes the replacement back too, caret after it.
  // (Safari undoes the whole typed run at once, as it does without icons.)
  if (browserName === "webkit") {
    await page.keyboard.press("Backspace");
  } else {
    await page.keyboard.press("ControlOrMeta+z");
  }
  await expect(add).toHaveValue("Release ✅ done (x) (!)");
  await expect.poll(() => add.evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd])).toEqual([22, 22]);
  await add.pressSequentially(" (*)");
  await page.keyboard.press("Enter");
  const created = page.locator(".card", { hasText: "Release" });
  await expect(created).toHaveText(/Release ✅ done \(x\) \(!\) ⭐/);
  await expect
    .poll(async () => {
      const b = await (await request.get(`/api/boards/${board.id}`)).json();
      return b.lists[0].cards.map((c: { title: string }) => c.title);
    })
    .toContain("Release ✅ done (x) (!) ⭐");

  // The card detail title.
  await page.keyboard.press("Escape");
  await page.locator(".card", { hasText: "Icon card" }).click();
  const title = page.locator(".modal-title-input");
  await expect(title).toBeFocused();
  // (End doesn't move the caret on macOS outside Chromium.)
  await title.evaluate((el: HTMLInputElement) => el.setSelectionRange(el.value.length, el.value.length));
  await title.pressSequentially(" (i)");
  await expect(title).toHaveValue("Icon card ℹ");
  await expect(title).toHaveCSS("font-family", ICON_FONT_FIRST);
  await page.keyboard.press("Backspace");
  await expect(title).toHaveValue("Icon card (i)");
  await title.pressSequentially(" (?)");
  await expect(title).toHaveValue("Icon card (i) ❓");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(async () => (await cardJson(request, board.id)).title).toBe("Icon card (i) ❓");
});

test("list titles keep codes as text", async ({ page, request }) => {
  const { board } = await boardWithCard(request, "Icon codes lists");
  await page.goto(`/board/${board.id}`);
  await page.locator(".add-list-wrapper .add-trigger").click();
  const input = page.locator(".add-list-wrapper .add-form input");
  await input.pressSequentially("Plan (x)");
  await expect(input).toHaveValue("Plan (x)");
});

test("Status icon picker: from the Insert dropdown and Accel+K O, shows each code", async ({ page, request }) => {
  const { board } = await boardWithCard(request, "Icon picker");
  await page.goto(`/board/${board.id}`);
  await page.locator(".card", { hasText: "Icon card" }).click();
  const editor = page.locator(".editor-wrapper .ProseMirror");
  await editor.click();
  await page.keyboard.type("Risk ");

  await page.locator(".ProseMirror-menu-dropdown.insert-dropdown").click();
  await page.locator(".insert-status-icon-btn").click();
  const picker = page.locator(".status-icon-menu");
  await expect(picker).toBeVisible();
  await expect(picker.locator(".table-menu-label")).toHaveText([
    "Done", "Failed", "Added", "Blocked", "Info", "Question", "Warning", "Star",
  ]);
  await expect(picker.locator(".status-icon-menu-code")).toHaveText(["(/)", "(x)", "(+)", "(-)", "(i)", "(?)", "(!)", "(*)"]);
  await expect(picker.locator("kbd")).toHaveText(["1", "2", "3", "4", "5", "6", "7", "8"]);
  await expect(picker.locator(".status-icon-menu-glyph").first()).toHaveCSS("font-family", ICON_FONT_FIRST);
  await picker.locator(".table-menu-item", { hasText: "Warning" }).click();
  await expect(picker).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveText("Risk ⚠");

  // Keyboard only: Accel+K, O, then a digit.
  await page.keyboard.type(" blocked ");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator(".table-menu-item", { hasText: "Insert status icon…" }).locator("kbd")).toHaveText("O");
  await page.keyboard.press("o");
  await expect(picker).toBeVisible();
  await page.keyboard.press("4");
  await expect(picker).toHaveCount(0);
  await expect(editor).toHaveText("Risk ⚠ blocked ⛔");
});

test("Filter Bar: a typed code filters for its icon", async ({ page, request }) => {
  const { board, list } = await boardWithCard(request, "Icon filter");
  await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Deploy ❌" } });
  await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Docs ✅" } });
  const described = await (
    await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Release" } })
  ).json();
  const desc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "E2E ❌ again" }] }] };
  await request.put(`/api/cards/${described.id}`, { data: { description: JSON.stringify(desc) } });

  await page.goto(`/board/${board.id}`);
  await expect(page.locator(".card")).toHaveCount(4);
  await page.keyboard.press("f");
  const filter = page.locator(".filter-text-input");
  await expect(filter).toBeFocused();
  await filter.pressSequentially("(x)");
  await expect(filter).toHaveValue("❌");
  await expect(filter).toHaveCSS("font-family", ICON_FONT_FIRST);
  await expect(page.locator(".card")).toHaveText([/Deploy ❌/, /Release/]);
  // Backspace brings the code back: nothing has "(x)".
  await page.keyboard.press("Backspace");
  await expect(filter).toHaveValue("(x)");
  await expect(page.locator(".card")).toHaveCount(0);
});
