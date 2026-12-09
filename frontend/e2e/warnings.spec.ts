import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { WARNINGS_PORT } from "../playwright.config";

// Dedicated server (playwright.config.ts): warnings cover the whole data tree,
// so the files planted here would put a banner on every shared-server page.
test.use({ baseURL: `http://127.0.0.1:${WARNINGS_PORT}` });
test.describe.configure({ mode: "serial" });

/** Past the 5-minute garbage grace (ADR-0004): younger files may be mid-sync. */
const OLD = new Date(Date.now() - 10 * 60 * 1000);

const planted: string[] = [];

function plant(path: string, content: string | Buffer, old = true) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (old) utimesSync(path, OLD, OLD);
  planted.push(path);
}

async function seed(request: APIRequestContext) {
  const { data_dir } = await (await request.get("/api/settings")).json();
  const board = await (await request.post("/api/boards", { data: { title: `Warnings ${randomUUID()}` } })).json();
  const list = await (await request.post(`/api/boards/${board.id}/lists`, { data: { title: "L" } })).json();
  const card = await (await request.post(`/api/lists/${list.id}/cards`, { data: { title: "Original" } })).json();
  const boardDir = join(data_dir, "boards", board.id);
  const cardsDir = join(boardDir, "lists", list.id, "cards");
  return { dataDir: data_dir as string, board, card, boardDir, cardsDir };
}

const banner = (page: Page) => page.locator(".warning-banner");
const group = (page: Page, kind: string) => banner(page).locator(`.warning-banner-group[data-kind="${kind}"]`);

test.afterEach(async ({ request }) => {
  for (const p of planted.splice(0)) rmSync(p, { force: true, recursive: true });
  // Planted attachment dirs: whatever cleanup didn't take.
  await request.post("/api/cleanup");
  await expect.poll(async () => (await (await request.get("/api/warnings")).json()).warnings).toEqual([]);
});

test("grouped banner, conflict copies not shown as cards, Clean up, dismissal", async ({ page, request }) => {
  const s = await seed(request);
  const cardFile = join(s.cardsDir, `${s.card.id}.json`);
  const copy = JSON.parse(readFileSync(cardFile, "utf8"));
  copy.title = "Conflicting title";
  const syncthing = `${s.card.id}.sync-conflict-20260101-120000-ABCDEFG.json`;
  const dropbox = `${s.card.id} (conflicted copy 2026-01-01).json`;
  plant(join(s.cardsDir, syncthing), JSON.stringify(copy), false);
  plant(join(s.cardsDir, dropbox), JSON.stringify(copy), false);
  const deletedCard = join(s.boardDir, "attachments", randomUUID());
  const att = randomUUID();
  plant(join(deletedCard, att), "blob");
  plant(join(deletedCard, `${att}.json`), "{}");
  const oldTmp = join(s.boardDir, `.board.json.${randomUUID()}.tmp`);
  plant(oldTmp, "{}");
  const youngTmp = join(s.boardDir, `.board.json.${randomUUID()}.tmp`);
  plant(youngTmp, "{}", false);
  plant(join(s.cardsDir, `${randomUUID()}.json`), "{ broken");
  plant(join(s.boardDir, ".DS_Store"), "noise");

  const rel = (p: string) => p.slice(s.dataDir.length + 1).replaceAll("\\", "/");

  // Home: one banner, a headline per kind, entries with paths.
  await page.goto("/");
  await expect(banner(page)).toBeVisible();
  await expect(banner(page).locator(".warning-banner-title")).toHaveText([
    "2 sync conflicts need your attention",
    "1 file could not be read",
    "2 leftover files can be cleaned up",
  ]);
  await expect(group(page, "conflict").locator(".warning-banner-path")).toHaveText(
    [rel(join(s.cardsDir, dropbox)), rel(join(s.cardsDir, syncthing))],
  );
  await expect(group(page, "conflict").locator(".warning-banner-message").first()).toContainText(
    `Sync conflict copy of ${s.card.id}.json`,
  );
  await expect(group(page, "leftover").locator(".warning-banner-path")).toHaveText(
    [rel(oldTmp), `${rel(deletedCard)}/`].sort(),
  );
  await expect(banner(page)).not.toContainText(".DS_Store");
  await expect(banner(page)).not.toContainText(rel(youngTmp));

  // Board: same banner; the copies hold the card's id but aren't cards.
  await page.goto(`/board/${s.board.id}`);
  await expect(page.locator(".card")).toHaveCount(1);
  await expect(page.locator(`.card[data-card-id="${s.card.id}"]`)).toContainText("Original");
  await expect(page.getByText("Conflicting title")).toHaveCount(0);
  await expect(group(page, "conflict")).toBeVisible();

  // Clean up (by keyboard) removes exactly the leftovers.
  const cleanUp = group(page, "leftover").getByRole("button", { name: "Clean up" });
  await cleanUp.focus();
  await expect(cleanUp).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(group(page, "leftover")).toHaveCount(0);
  await expect(banner(page).locator(".warning-banner-title")).toHaveText([
    "2 sync conflicts need your attention",
    "1 file could not be read",
  ]);
  expect(existsSync(deletedCard)).toBe(false);
  expect(existsSync(oldTmp)).toBe(false);
  expect(existsSync(youngTmp)).toBe(true);
  expect(existsSync(join(s.cardsDir, syncthing))).toBe(true);
  expect(existsSync(join(s.cardsDir, dropbox))).toBe(true);
  await expect(page.locator(".card")).toHaveCount(1);

  // Dismissal holds for the session (reloads, navigation) …
  await banner(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(banner(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".card")).toHaveCount(1);
  await expect(banner(page)).toHaveCount(0);
  await page.goto("/");
  await expect(page.locator(`.board-card[data-board-id="${s.board.id}"]`)).toBeVisible();
  await expect(banner(page)).toHaveCount(0);

  // … until the set changes.
  plant(join(s.cardsDir, `${s.card.id} (1).json`), JSON.stringify(copy), false);
  await page.reload();
  await expect(group(page, "conflict").locator(".warning-banner-title")).toHaveText(
    "3 sync conflicts need your attention",
  );
});

test("long groups collapse behind Show more", async ({ page, request }) => {
  const s = await seed(request);
  for (let i = 0; i < 7; i++) plant(join(s.boardDir, `stray-${i}.txt`), "x");

  await page.goto(`/board/${s.board.id}`);
  const strays = group(page, "unexpected");
  await expect(strays.locator(".warning-banner-title")).toHaveText("7 unexpected items in the data folder");
  await expect(strays.locator("li")).toHaveCount(5);
  const more = strays.getByRole("button", { name: "Show 2 more" });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(strays.locator("li")).toHaveCount(7);
  await expect(strays.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  await expect(strays.locator(".warning-banner-message").first()).toContainText("Not part of Synkban's data layout");
  // No cleanup for strays.
  await expect(strays.getByRole("button", { name: "Clean up" })).toHaveCount(0);
});

test("deleting a list holding a conflict copy is refused with the reason", async ({ page, request }) => {
  const s = await seed(request);
  const copyName = `${s.card.id}.sync-conflict-20260101-120000-ABCDEFG.json`;
  const copy = join(s.cardsDir, copyName);
  plant(copy, readFileSync(join(s.cardsDir, `${s.card.id}.json`)), false);

  await page.goto(`/board/${s.board.id}`);
  await expect(page.locator(".card", { hasText: "Original" })).toBeVisible();
  await page.locator(".list [title='Delete list']").click();
  await page.locator(".unsaved-dialog").getByRole("button", { name: "Delete" }).click();

  await expect(page.locator(".network-banner")).toContainText(copyName);
  await expect(page.locator(".list")).toHaveCount(1);
  await expect(page.locator(".card", { hasText: "Original" })).toBeVisible();
  expect(existsSync(copy)).toBe(true);
});
