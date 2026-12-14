import { test, expect, type APIRequestContext, type Page } from "@playwright/test";

// Lua block autocomplete docs pane (ADR-0028): the highlighted completion's
// signature, description and example, from luaDocs.ts.

async function openLuaBlock(page: Page, request: APIRequestContext, name: string) {
  const board = await (await request.post("/api/boards", { data: { title: name } })).json();
  const list = await (
    await request.post(`/api/boards/${board.id}/lists`, { data: { title: "Todo" } })
  ).json();
  await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Lua card" } });
  await page.goto(`/board/${board.id}`);
  await page.locator(".card", { hasText: "Lua card" }).click();
  await expect(page.locator(".modal-title-input")).toBeFocused();
  const pm = page.locator(".editor-wrapper .ProseMirror");
  await pm.click();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("e");
  await expect(pm.locator(".lua-block")).toHaveCount(1);
  return pm;
}

test("lua completion: docs pane follows the highlight, helpers and keywords documented, keys unchanged", async ({
  page,
  request,
}) => {
  const pm = await openLuaBlock(page, request, "Lua Completion Docs");
  const ac = page.locator(".lua-autocomplete");
  const doc = ac.locator(".lua-ac-doc");
  const active = ac.locator(".lua-autocomplete-item--hi");

  await page.keyboard.type("return math.f");
  await expect(ac).toBeVisible();
  await expect(ac.locator(".lua-autocomplete-item")).toHaveText([/floor/, /fmod/]);
  await expect(doc).toBeVisible();
  await expect(doc.locator(".lua-ac-doc-sig")).toHaveText("math.floor(x)");
  await expect(doc.locator(".lua-ac-doc-text")).toHaveText("Rounds down to a whole number.");
  await expect(doc.locator(".lua-ac-doc-example code")).toHaveText("math.floor(3.7) → 3");
  // The active option is described by the pane.
  const docId = await doc.getAttribute("id");
  expect(docId).toBeTruthy();
  await expect(active).toHaveAttribute("aria-describedby", docId!);
  await expect(ac.locator('[role="listbox"] [role="option"]')).toHaveCount(2);

  // The popup stays capped and inside the viewport, docs under the list.
  const box = await ac.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const list = el.querySelector(".lua-autocomplete-list")!.getBoundingClientRect();
    const pane = el.querySelector(".lua-ac-doc")!.getBoundingClientRect();
    return { width: r.width, left: r.left, right: r.right, paneBelow: pane.top >= list.bottom - 1, vw: innerWidth };
  });
  expect(box.width).toBeLessThanOrEqual(340);
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(box.vw);
  expect(box.paneBelow).toBe(true);

  // ↓/↑ move the highlight and the docs with it; `code` spans render as <code>.
  await page.keyboard.press("ArrowDown");
  await expect(active).toContainText("fmod");
  await expect(doc.locator(".lua-ac-doc-sig")).toHaveText("math.fmod(x, y)");
  await expect(doc.locator(".lua-ac-doc-text code").first()).toHaveText("x");
  await expect(doc.locator(".lua-ac-doc-example code")).toHaveText("math.fmod(7, 3) → 1");
  await expect(active).toHaveAttribute("aria-describedby", docId!);
  await expect(ac.locator(".lua-autocomplete-item").first()).not.toHaveAttribute("aria-describedby");
  await page.keyboard.press("ArrowUp");
  await expect(doc.locator(".lua-ac-doc-sig")).toHaveText("math.floor(x)");

  // Esc still closes only the popup.
  await page.keyboard.press("Escape");
  await expect(ac).toHaveCount(0);
  await expect(page.locator(".modal-overlay")).toBeVisible();
  await expect(pm).toBeFocused();

  // Our helpers show their own docs; Tab still accepts.
  await page.keyboard.press("End");
  await page.keyboard.type("loor(1)\nlocal total = 1\nreturn rou");
  await expect(ac).toBeVisible();
  await expect(active).toContainText("round");
  await expect(doc.locator(".lua-ac-doc-sig")).toHaveText("round(x [, digits])");
  await expect(doc.locator(".lua-ac-doc-text")).toContainText("Rounds to digits decimals");
  await expect(doc.locator(".lua-ac-doc-text code")).toHaveText("digits");
  await expect(doc.locator(".lua-ac-doc-example code")).toHaveText("round(2.345, 2) → 2.35");
  await page.keyboard.press("Tab");
  await expect(ac).toHaveCount(0);
  await expect(pm.locator(".lua-block-code")).toContainText("return round");

  // A local has no docs: the pane hides; ↓ to a helper and a builtin shows theirs.
  await page.keyboard.type("(to");
  await expect(ac).toBeVisible();
  await expect(ac.locator(".lua-autocomplete-item")).toHaveText([/total/, /today/, /tostring/, /tonumber/]);
  await expect(doc).toBeHidden();
  await expect(active).not.toHaveAttribute("aria-describedby");
  await page.keyboard.press("ArrowDown");
  await expect(active).toContainText("today");
  await expect(doc).toBeVisible();
  await expect(doc.locator(".lua-ac-doc-text")).toHaveText("Today's date as YYYY-MM-DD.");
  await page.keyboard.press("ArrowDown");
  await expect(active).toContainText("tostring");
  await expect(doc.locator(".lua-ac-doc-text")).toHaveText("Converts any value to text.");

  // Enter accepts after arrow navigation, as before.
  await page.keyboard.press("Enter");
  await expect(ac).toHaveCount(0);
  await expect(pm.locator(".lua-block-code")).toContainText("return round(tostring");

  // Keywords get a one-liner.
  await page.keyboard.type(")\nwh");
  await expect(active).toContainText("while");
  await expect(doc.locator(".lua-ac-doc-text")).toHaveText("Loops as long as a condition holds.");
  await expect(doc.locator(".lua-ac-doc-sig")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(ac).toHaveCount(0);
});

test("lua completion: offers globals and table fields of the block", async ({ page, request }) => {
  const pm = await openLuaBlock(page, request, "Lua Completion Fields");
  const ac = page.locator(".lua-autocomplete");
  const items = ac.locator(".lua-autocomplete-item");

  await page.keyboard.type("config = { depth = 1, label = 'a' }\nconfig.mode = 2\nreturn config.");
  await expect(items).toHaveText([/depth/, /label/, /mode/]);
  await page.keyboard.type("la");
  await expect(items).toHaveText([/label/]);
  await page.keyboard.press("Tab");
  await expect(pm.locator(".lua-block")).toContainText("return config.label");
  await expect(ac).toHaveCount(0);

  await page.keyboard.type(" .. conf");
  await expect(items).toHaveText([/config/]);
});

for (const placement of ["below", "above"] as const) {
  test(`lua completion: the list stays put while docs change, ${placement} the caret`, async ({ page, request }) => {
    await openLuaBlock(page, request, `Lua Completion Stable ${placement}`);
    const ac = page.locator(".lua-autocomplete");
    const list = ac.locator(".lua-autocomplete-list");
    const items = ac.locator(".lua-autocomplete-item");

    // Above: a short viewport leaves no room below the caret, so the popup flips.
    if (placement === "above") await page.setViewportSize({ width: 1280, height: 420 });
    await page.keyboard.type("return string.");
    await expect(items.nth(1)).toBeVisible();
    const caret = await page.evaluate(() => getSelection()!.getRangeAt(0).getBoundingClientRect().top);
    const box = await ac.boundingBox();
    expect(box!.y < caret).toBe(placement === "above");

    const first = await list.boundingBox();
    const heights = new Set<number>();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("ArrowDown");
      const now = await list.boundingBox();
      expect([now!.x, now!.y]).toEqual([first!.x, first!.y]);
      heights.add((await ac.boundingBox())!.height);
    }
    // Docs of any length: the popup keeps one height.
    expect(heights.size).toBe(1);
  });
}
