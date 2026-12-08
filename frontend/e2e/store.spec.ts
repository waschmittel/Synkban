import { test, expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// The board (and Home's board list) live in a store reconciled by id
// (ADR-0039): writes and polls update rows in place. These pin the mechanism:
// a marker expando set on a DOM node survives only if that very node does.

async function seed(request: APIRequestContext, lists: { title: string; cards: string[] }[]) {
  const board = await (await request.post("/api/boards", { data: { title: `Store ${Date.now()}` } })).json();
  const out: { id: string; cards: string[] }[] = [];
  for (const l of lists) {
    const list = await (await request.post(`/api/boards/${board.id}/lists`, { data: { title: l.title } })).json();
    const cards: string[] = [];
    for (const title of l.cards)
      cards.push((await (await request.post(`/api/lists/${list.id}/cards`, { data: { title } })).json()).id);
    out.push({ id: list.id, cards });
  }
  return { boardId: board.id as string, lists: out };
}

const card = (page: Page, id: string) => page.locator(`.card[data-card-id="${id}"]`);
const list = (page: Page, id: string) => page.locator(`.lists-container .list[data-list-id="${id}"]`);

const mark = (l: Locator) => l.evaluate((el) => ((el as unknown as { __mark: boolean }).__mark = true));
const marked = (l: Locator) => l.evaluate((el) => (el as unknown as { __mark?: boolean }).__mark === true);
/// Every locator still resolves to the node that was marked.
const allMarked = (ls: Locator[]) => Promise.all(ls.map(marked));

test("writes update the board in place: untouched cards and lists keep their DOM nodes", async ({ page, request }) => {
  const s = await seed(request, [
    { title: "Todo", cards: ["A", "B", "C"] },
    { title: "Done", cards: ["D"] },
  ]);
  const [a, b, c] = s.lists[0].cards;
  const [d] = s.lists[1].cards;
  await page.goto(`/board/${s.boardId}`);
  const nodes = [card(page, a), card(page, b), card(page, c), card(page, d), list(page, s.lists[0].id), list(page, s.lists[1].id)];
  for (const n of nodes) await mark(n);

  // Edit a card in the modal: only its own fields change.
  await card(page, a).click();
  const title = page.locator(".modal-title-input");
  await expect(title).toBeFocused();
  await title.fill("A edited");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".modal-overlay")).toHaveCount(0);
  await expect(card(page, a)).toContainText("A edited");
  await expect(card(page, a)).toBeFocused();
  expect(await allMarked(nodes)).toEqual(nodes.map(() => true));

  // Add a card, rename a list.
  await list(page, s.lists[1].id).locator(".add-trigger").click();
  await expect(page.locator(".add-form input")).toBeFocused();
  await page.keyboard.type("E", { delay: 25 });
  await page.keyboard.press("Enter");
  await expect(list(page, s.lists[1].id).locator(".card", { hasText: "E" })).toBeFocused();
  await list(page, s.lists[0].id).locator(".list-title").click();
  await page.locator(".list-title-input").fill("Doing");
  await page.keyboard.press("Enter");
  await expect(list(page, s.lists[0].id).locator(".list-title")).toHaveText("Doing");
  expect(await allMarked(nodes)).toEqual(nodes.map(() => true));

  // Move a card within its list by key: the same node moves and keeps focus.
  await card(page, b).focus();
  await page.keyboard.press("Shift+ArrowDown");
  await expect
    .poll(() => list(page, s.lists[0].id).locator(".card").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id"))))
    .toEqual([a, c, b]);
  await expect(card(page, b)).toBeFocused();
  expect(await allMarked(nodes)).toEqual(nodes.map(() => true));
});

test("the poller reconciles external changes in place and keeps the focused card", async ({ page, request }) => {
  test.setTimeout(45_000);
  const s = await seed(request, [
    { title: "Todo", cards: ["Focused", "Renamed elsewhere", "Archived elsewhere"] },
    { title: "Done", cards: ["Untouched"] },
  ]);
  const [focused, renamed, archived] = s.lists[0].cards;
  const [untouched] = s.lists[1].cards;
  await page.clock.install();
  await page.goto(`/board/${s.boardId}`);
  const nodes = [card(page, focused), card(page, renamed), card(page, untouched), list(page, s.lists[0].id)];
  for (const n of nodes) await mark(n);
  await card(page, focused).focus();

  await request.put(`/api/cards/${renamed}`, { data: { title: "Renamed v2" } });
  await request.put(`/api/cards/${archived}`, { data: { archived: true } });
  await request.post(`/api/lists/${s.lists[1].id}/cards`, { data: { title: "Added elsewhere" } });
  await page.clock.fastForward("00:20");

  await expect(card(page, renamed)).toContainText("Renamed v2");
  await expect(card(page, archived)).toHaveCount(0);
  await expect(list(page, s.lists[1].id).locator(".card", { hasText: "Added elsewhere" })).toBeVisible();
  expect(await allMarked(nodes)).toEqual(nodes.map(() => true));
  await expect(card(page, focused)).toBeFocused();
});

test("a card moved elsewhere keeps the keyboard focus when the poll moves its node", async ({ page, request }) => {
  test.setTimeout(45_000);
  const s = await seed(request, [{ title: "Todo", cards: ["First", "Second", "Third"] }]);
  const [first, second, third] = s.lists[0].cards;
  await page.clock.install();
  await page.goto(`/board/${s.boardId}`);
  await card(page, first).focus();
  const pos = (await (await request.get(`/api/boards/${s.boardId}`)).json()).lists[0].cards[2].position;
  await request.put(`/api/cards/${first}`, { data: { position: pos + 1 } });
  await page.clock.fastForward("00:20");
  await expect
    .poll(() => page.locator(".card").evaluateAll((els) => els.map((e) => e.getAttribute("data-card-id"))))
    .toEqual([second, third, first]);
  await expect(card(page, first)).toBeFocused();
});

test("Notes: an external change elsewhere leaves the pane's editor and the master nodes alone", async ({ page, request }) => {
  test.setTimeout(45_000);
  const s = await seed(request, [{ title: "Inbox", cards: ["Open", "Other"] }]);
  const [open, other] = s.lists[0].cards;
  await request.put(`/api/boards/${s.boardId}`, { data: { mode: "notes" } });
  await page.clock.install();
  await page.goto(`/board/${s.boardId}`);
  const editor = page.locator(".notes-detail .ProseMirror");
  await editor.click();
  await page.keyboard.type("half-typed", { delay: 25 });
  const nodes = [editor, page.locator(`.notes-master .card[data-card-id="${open}"]`), page.locator(`.notes-master .card[data-card-id="${other}"]`)];
  for (const n of nodes) await mark(n);

  await request.put(`/api/cards/${other}`, { data: { title: "Other v2" } });
  await page.clock.fastForward("00:20");
  await expect(page.locator(`.notes-master .card[data-card-id="${other}"]`)).toContainText("Other v2");
  expect(await allMarked(nodes)).toEqual(nodes.map(() => true));
  await expect(editor).toBeFocused();
  await expect(editor).toContainText("half-typed");
  await expect(page.locator(".pane-banner")).toHaveCount(0);
});

test("Esc with the focus outside the open card asks through its unsaved guard", async ({ page, request }) => {
  const s = await seed(request, [{ title: "Todo", cards: ["Guarded"] }]);
  await page.goto(`/board/${s.boardId}`);
  await card(page, s.lists[0].cards[0]).click();
  const title = page.locator(".modal-title-input");
  await expect(title).toBeFocused();
  await title.fill("Dirty");
  // The board keymap's route (focus on <body>), not the modal's own handler.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await expect(page.locator(".unsaved-dialog")).toBeVisible();
  await expect(page.locator(".modal-overlay")).toHaveCount(1);
});

test("the header's title rename commits on blur and updates the dock", async ({ page, request }) => {
  const s = await seed(request, [{ title: "Todo", cards: [] }]);
  const other = await (await request.post("/api/boards", { data: { title: `Dock peer ${Date.now()}` } })).json();
  await page.goto(`/board/${s.boardId}`);
  const dot = page.locator(`.board-dock-dot[data-board-id="${s.boardId}"]`);
  await expect(dot).toBeVisible();
  await page.locator(".app-logo--board").click();
  const input = page.locator(".header-rename-input");
  await expect(input).toBeFocused();
  await input.fill("Blurred title");
  await page.locator(".board-page").click({ position: { x: 5, y: 5 } });
  await expect(page.locator(".app-logo--board")).toHaveText("Blurred title");
  await expect(dot).toHaveAttribute("title", /Blurred title/);
  expect((await (await request.get(`/api/boards/${s.boardId}`)).json()).title).toBe("Blurred title");
  await request.put(`/api/boards/${other.id}`, { data: { archived: true } });
});

test("the header's ? button toggles the shortcut help on Home and on a board", async ({ page, request }) => {
  const s = await seed(request, [{ title: "Todo", cards: [] }]);
  await page.goto("/");
  await page.locator(".btn-header-shortcuts").click();
  await expect(page.locator(".shortcut-help-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".shortcut-help-overlay")).toHaveCount(0);
  await page.goto(`/board/${s.boardId}`);
  await page.locator(".btn-header-shortcuts").click();
  await expect(page.locator(".shortcut-help-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".shortcut-help-overlay")).toHaveCount(0);
});

test("Home: archiving, creating and polling keep the other tiles' nodes", async ({ page, request }) => {
  test.setTimeout(45_000);
  const keep = await (await request.post("/api/boards", { data: { title: `Keep ${Date.now()}` } })).json();
  const gone = await (await request.post("/api/boards", { data: { title: `Gone ${Date.now()}` } })).json();
  await page.clock.install();
  await page.goto("/");
  const tile = (id: string) => page.locator(`.board-card[data-board-id="${id}"]`);
  await mark(tile(keep.id));

  await tile(gone.id).hover();
  await tile(gone.id).locator(".board-card-delete").click();
  await page.locator(".archive-overlay .btn-primary").click();
  await expect(tile(gone.id)).toHaveCount(0);
  expect(await marked(tile(keep.id))).toBe(true);

  await page.locator(".add-board").click();
  await expect(page.locator(".add-board-form input")).toBeFocused();
  const freshTitle = `Fresh tile ${Date.now()}`;
  await page.keyboard.type(freshTitle, { delay: 10 });
  await page.keyboard.press("Enter");
  const fresh = page.locator(".board-card[data-board-id]", { hasText: freshTitle });
  await expect(fresh.locator(".board-card-count")).toHaveText("0 cards");
  expect(await marked(tile(keep.id))).toBe(true);

  await request.put(`/api/boards/${keep.id}`, { data: { title: "Kept v2" } });
  await page.clock.fastForward("00:20");
  await expect(tile(keep.id)).toContainText("Kept v2");
  expect(await marked(tile(keep.id))).toBe(true);
});
