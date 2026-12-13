import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// Lua blocks for beginners (ADR-0028): the empty-block hint, calculator-mode
// line values, helpers, and friendly errors. Creation, autocomplete and the
// worker basics are in editor.spec.ts.

const editor = (page: Page) => page.locator(".editor-wrapper .ProseMirror");

function luaDoc(...codes: string[]): string {
  return JSON.stringify({
    type: "doc",
    content: codes.map((code) => ({ type: "lua_block", content: [{ type: "text", text: code }] })),
  });
}

/// A card holding Lua blocks with `codes` (none: an empty description), opened.
async function openCard(page: Page, request: APIRequestContext, name: string, ...codes: string[]) {
  const board = await (await request.post("/api/boards", { data: { title: name } })).json();
  const list = await (await request.post(`/api/boards/${board.id}/lists`, { data: { title: "Todo" } })).json();
  const card = await (await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Lua card" } })).json();
  if (codes.length) await request.put(`/api/cards/${card.id}`, { data: { description: luaDoc(...codes) } });
  await page.goto(`/board/${board.id}`);
  await page.locator(".card", { hasText: "Lua card" }).click();
  await expect(page.locator(".modal-title-input")).toBeFocused();
  return card.id as string;
}

/// Each line value with the text of the code line it ends.
const valuesByLine = (block: Locator) =>
  block.locator(".lua-block-code").evaluate((pre) =>
    [...pre.querySelectorAll(".lua-line-value")].map((v) => {
      const range = document.createRange();
      range.setStart(pre, 0);
      range.setEndBefore(v);
      return [range.toString().split("\n").pop()!.trim(), v.textContent];
    }),
  );

test("an empty Lua block hints at a calculation and the run shortcut", async ({ page, request }) => {
  await openCard(page, request, "Lua Placeholder");
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("e");
  const block = editor(page).locator(".lua-block");
  await expect(block).toHaveClass(/lua-block--empty/);
  const hint = () =>
    block.locator(".lua-block-code").evaluate((el) => getComputedStyle(el, "::before").content);
  await expect.poll(hint).toMatch(/Type a calculation like 19\.99 \* 3, then Run \((⌘|Ctrl\+)Enter\)/);
  // The caret stays at the start of the empty block, not after the hint.
  await page.keyboard.type("1");
  await expect(block).not.toHaveClass(/lua-block--empty/);
  await expect(block.locator(".lua-block-code")).toHaveText("1");
  await page.keyboard.press("Backspace");
  await expect(block).toHaveClass(/lua-block--empty/);
});

test("calculator mode: values at line ends persist, follow edits and dim when outdated", async ({
  page,
  request,
}) => {
  const code = [
    "price = 20",
    "qty = 3",
    "price * qty",
    "",
    "-- with tax",
    "round(price * qty * 1.19, 2)",
    'days_between("2026-12-01", "2026-12-24")',
    'print("done")',
  ].join("\n");
  const cardId = await openCard(page, request, "Lua Calculator", code);
  const block = editor(page).locator(".lua-block");
  await block.locator(".lua-block-run").click();
  await expect(block.locator(".lua-block-status")).toHaveText("Ran");
  expect(await valuesByLine(block)).toEqual([
    ["price * qty", "60"],
    ["round(price * qty * 1.19, 2)", "71.4"],
    ['days_between("2026-12-01", "2026-12-24")', "23"],
  ]);
  await expect(block.locator(".lua-block-output")).toHaveText("done");

  // Saved with the card; reopening shows them without a re-run.
  await page.locator(".modal-save-btn").click();
  await expect(page.locator(".modal-overlay")).toHaveCount(0);
  await expect
    .poll(async () => {
      const card = await (await request.get(`/api/cards/${cardId}/history`)).json();
      return JSON.parse(card.current.description).content[0].attrs.values;
    })
    .toEqual([
      { line: 3, value: "60" },
      { line: 6, value: "71.4" },
      { line: 7, value: "23" },
    ]);
  await page.locator(".card", { hasText: "Lua card" }).click();
  await expect(block.locator(".lua-line-value")).toHaveText(["60", "71.4", "23"]);

  // A line typed above: values stay with their lines, dimmed until the next run.
  // Arrow keys only: Home/End are platform-specific (ADR-0008).
  await block.locator(".lua-block-code").click({ position: { x: 4, y: 6 } });
  await page.keyboard.type("-- prices\n");
  await expect(block.locator(".lua-block-status")).toHaveText("Outdated");
  await expect(block).toHaveClass(/lua-block--stale/);
  expect((await valuesByLine(block))[0]).toEqual(["price * qty", "60"]);
  expect(Number(await block.locator(".lua-line-value").first().evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(
    1,
  );

  // Typing at the end of a line keeps its value after the text: from the
  // empty line 5, one step left is the end of "price * qty".
  for (let k = 0; k < 3; k++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type(" * 2");
  expect((await valuesByLine(block))[0]).toEqual(["price * qty * 2", "60"]);
  // Enter at the end of a line leaves its value there.
  await page.keyboard.press("Enter");
  await page.keyboard.type("qty + 1");
  expect((await valuesByLine(block)).slice(0, 2)).toEqual([
    ["price * qty * 2", "60"],
    ["round(price * qty * 1.19, 2)", "71.4"],
  ]);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(block.locator(".lua-block-status")).toHaveText("Ran");
  await expect(block).not.toHaveClass(/lua-block--stale/);
  expect((await valuesByLine(block)).slice(0, 2)).toEqual([
    ["price * qty * 2", "120"],
    ["qty + 1", "4"],
  ]);
  // A block with results still counts as a Lua block.
  await expect(page.locator(".ProseMirror-menu-dropdown.type-dropdown")).toHaveText("Lua block");

  // Clear removes them.
  await block.locator(".lua-block-clear").click();
  await expect(block.locator(".lua-line-value")).toHaveCount(0);
});

test("errors name their line, underline it and give a beginner hint", async ({ page, request }) => {
  await openCard(page, request, "Lua Errors", "price = 20\ntotal = pricee * 2", "x = 1\nif x != 2 then end");
  const [typo, syntax] = [editor(page).locator(".lua-block").nth(0), editor(page).locator(".lua-block").nth(1)];

  await typo.locator(".lua-block-run").click();
  await expect(typo.locator(".lua-block-status")).toHaveText("Error");
  await expect(typo.locator(".lua-block-error")).toHaveText(
    "Line 2: attempt to perform arithmetic on a nil value (global 'pricee')",
  );
  const underlined = (block: Locator) =>
    block.locator(".lua-error-line").evaluateAll((els) => els.map((e) => e.textContent).join(""));
  await expect.poll(() => underlined(typo)).toBe("total = pricee * 2");
  const hint = typo.locator(".lua-block-hint");
  await expect(hint).toBeVisible();
  await expect(hint.locator("code", { hasText: /^price$/ })).toHaveCount(1);

  await syntax.locator(".lua-block-run").click();
  await expect(syntax.locator(".lua-block-error")).toContainText("Line 2:");
  await expect.poll(() => underlined(syntax)).toBe("if x != 2 then end");
  await expect(syntax.locator(".lua-block-hint code", { hasText: "~=" })).toHaveCount(1);

  // Fixing the line and re-running clears the error, its underline and the hint.
  await syntax.locator(".lua-block-code").click({ position: { x: 4, y: 6 } });
  await page.keyboard.press("ArrowDown");
  for (let k = 0; k < "if x != 2 then end".length; k++) await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.type("x ~= 2");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(syntax.locator(".lua-block-status")).toHaveText("Ran");
  await expect(syntax.locator(".lua-block-error")).toBeHidden();
  await expect(syntax.locator(".lua-block-hint")).toBeHidden();
  await expect(syntax.locator(".lua-error-line")).toHaveCount(0);
  await expect(syntax.locator(".lua-line-value")).toHaveText(["true"]);
});

const menu = (page: Page) => page.locator(".table-menu");

test("Lua menu: only Lua actions with their keys and shortcuts; run, comment, clear, delete + undo", async ({
  page,
  request,
}) => {
  await openCard(page, request, "Lua Menu", "x = 1\nx * 2");
  const block = editor(page).locator(".lua-block");
  await block.locator(".lua-block-code").click({ position: { x: 4, y: 6 } });

  await page.keyboard.press("ControlOrMeta+k");
  await expect(menu(page)).toBeVisible();
  const run = menu(page).locator(".table-menu-item", { hasText: /^Run/ }).first();
  await expect(run.locator("kbd:not(.table-menu-chord)")).toHaveText("R");
  await expect(run.locator("kbd.table-menu-chord")).toHaveText(/^(⌘|Ctrl\+)Enter$/);
  await expect(menu(page).locator(".table-menu-item", { hasText: "Delete Lua block" })).toHaveClass(/--danger/);
  // General items that can't apply in code are gone.
  await expect(menu(page).getByText("Insert table (3×3)")).toHaveCount(0);
  await expect(menu(page).getByText("Inline code")).toHaveCount(0);
  // Of the text styles only "Code block" makes sense for a Lua block.
  await expect(menu(page).getByText("Code block")).toHaveCount(1);
  for (const style of ["Heading 1", "Plain text", "Lua block"]) await expect(menu(page).getByText(style, { exact: true })).toHaveCount(0);
  await page.keyboard.press("r");
  await expect(menu(page)).toHaveCount(0);
  await expect(block.locator(".lua-line-value")).toHaveText(["2"]);

  // Right-click opens the same menu; C comments the caret's line.
  await block.locator(".lua-block-code").click({ button: "right", position: { x: 4, y: 6 } });
  await expect(menu(page).getByText("Comment line(s)")).toBeVisible();
  await page.keyboard.press("c");
  await expect(block.locator(".lua-block-code")).toContainText("-- x = 1");

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("x");
  await expect(block.locator(".lua-line-value")).toHaveCount(0);
  await expect(block.locator(".lua-block-status")).toHaveText("");

  // Delete (L) removes the block; Undo brings it back.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("l");
  await expect(editor(page).locator(".lua-block")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor(page).locator(".lua-block")).toHaveCount(1);
  await expect(block.locator(".lua-block-code")).toContainText("-- x = 1");
});

test("Lua snippets: filter and pick; appended to the end of the block, value selected, nothing run", async ({
  page,
  request,
}) => {
  await openCard(page, request, "Lua Snippets", "x = 1\nx * 2");
  const blocks = editor(page).locator(".lua-block");
  const code = blocks.first().locator(".lua-block-code");
  // Caret on the first line: snippets still go to the end.
  await code.click({ position: { x: 4, y: 6 } });

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("s");
  const picker = page.locator(".lua-snippet-menu");
  await expect(picker).toBeVisible();
  await expect(picker.locator(".lua-snippet-group")).toHaveText(["Lua basics", "Calculations"]);
  await page.keyboard.type("bill");
  await expect(picker.locator(".lua-snippet-item")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(picker).toHaveCount(0);
  // The bill is selected: typing replaces it.
  await page.keyboard.type("100");
  await expect(code).toHaveText("x = 1\nx * 2\nlocal bill, people = 100, 4\nround(bill * 1.1 / people, 2)");

  // 1 picks the first (Lua basics come first): appended below, not run.
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("s");
  await expect(picker).toBeVisible();
  await page.keyboard.press("1");
  await expect(blocks).toHaveCount(1);
  await expect(code).toContainText("round(bill * 1.1 / people, 2)\n1 ~= 2 -- not !=");
  await expect(blocks.first().locator(".lua-block-status")).toHaveText("");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(blocks.first().locator(".lua-line-value")).toHaveText(["2", "27.5", "true", "ab", "2", "true"]);
});

test("completions on request: Tab after a name, Ctrl/Cmd+Shift+Space; docs for the name at the caret; Ctrl/Cmd+I does nothing", async ({
  page,
  request,
}) => {
  await openCard(page, request, "Lua Completion Keys", "math.floor(2.5)");
  const block = editor(page).locator(".lua-block");
  const code = block.locator(".lua-block-code");
  const ac = page.locator(".lua-autocomplete");

  // Docs for the name at the caret (inside "floor").
  await code.click({ position: { x: 4, y: 6 } });
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(menu(page).getByText("Docs for “math.floor”")).toBeVisible();
  await page.keyboard.press("d");
  await expect(ac.locator(".lua-ac-doc")).toContainText("math.floor");
  await page.keyboard.press("Escape");
  await expect(ac).toHaveCount(0);

  // Tab right after a name opens the list; Tab again accepts.
  // From inside "floor" (column 7) to the end of the line, not past the block.
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.keyboard.type("r");
  await expect(ac).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(ac).toBeVisible();
  await expect(ac.locator(".lua-autocomplete-item").first()).toContainText(/^.*r/);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");

  // Tab on an empty line still indents.
  await page.keyboard.press("Tab");
  await expect(ac).toHaveCount(0);
  await expect(code).toHaveText(/\n\s+$/);
  await page.keyboard.press("Shift+Tab");

  // The shortcut opens the whole list with nothing typed.
  await page.keyboard.press("ControlOrMeta+Shift+Space");
  await expect(ac).toBeVisible();
  await expect(ac.locator(".lua-autocomplete-item", { hasText: "round" })).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Italic does nothing in code.
  await page.keyboard.type("x");
  await page.keyboard.press("ControlOrMeta+i");
  await page.keyboard.type("y");
  await expect(code).toHaveText("math.floor(2.5)\nxy");
  await expect(block.locator("em, i")).toHaveCount(0);
});

test("run all, go to the error line, insert a result below", async ({ page, request }) => {
  await openCard(page, request, "Lua Run All", "a = 6\na * 7", "b = 1\nb + nope");
  const blocks = editor(page).locator(".lua-block");
  await blocks.first().locator(".lua-block-code").click({ position: { x: 4, y: 6 } });

  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(blocks.nth(0).locator(".lua-block-status")).toHaveText("Ran");
  await expect(blocks.nth(1).locator(".lua-block-status")).toHaveText("Error");

  // Insert result below, from the line showing 42.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("v");
  await expect(editor(page).locator(":scope > p", { hasText: /^42$/ })).toHaveCount(1);

  // G jumps to the error line's end: typing lands there.
  await blocks.nth(1).locator(".lua-block-code").click({ position: { x: 4, y: 6 } });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("g");
  await page.keyboard.type("!");
  await expect(blocks.nth(1).locator(".lua-block-code")).toHaveText("b = 1\nb + nope!");
});

test("Enter keeps the indentation in Lua and code blocks; three Enters at the end still exit", async ({
  page,
  request,
}) => {
  await openCard(page, request, "Lua Indent");
  const pm = editor(page);
  await pm.click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("e");
  await page.keyboard.type("for i = 1, 3 do");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("print(i)");
  await page.keyboard.press("Enter");
  await page.keyboard.type("x = i");
  const lua = pm.locator(".lua-block-code");
  await expect(lua).toHaveText("for i = 1, 3 do\n  print(i)\n  x = i");

  // Blank indented lines leave no trailing spaces; the third Enter exits below.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(lua).toHaveText("for i = 1, 3 do\n  print(i)\n  x = i");
  await page.keyboard.type("after");
  await expect(pm.locator(":scope > p", { hasText: "after" })).toHaveCount(1);

  // Same in a code block.
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("b");
  await page.keyboard.press("Tab");
  await page.keyboard.type("a");
  await page.keyboard.press("Enter");
  await page.keyboard.type("b");
  await expect(pm.locator(":scope > pre")).toHaveText("  a\n  b");
});
