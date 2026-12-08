import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot, createResource } from "solid-js";
import { api } from "../shared/api";
import { contentOf } from "../card/cardContent";
import type { BoardDetail, Card, Draft } from "../shared/types";
import { createCrashDraft } from "./crashDraft";

const card = { id: "c1", list_id: "l1", title: "T", description: "", label_ids: [], checklist: [] } as unknown as Card;
const board = { id: "b", lists: [{ id: "l1", cards: [card] }] } as unknown as BoardDetail;
const draft = (over: Partial<Draft> = {}): Draft => ({
  card_id: "c1",
  board_id: "b",
  base: contentOf(card),
  draft: { ...contentOf(card), title: "edited" },
  saved_at: 1,
  ...over,
});
const tick = () => new Promise((r) => setTimeout(r));

async function setup(busy = false) {
  const open = vi.fn();
  const d = createRoot(() => {
    const [res] = createResource(() => Promise.resolve(board));
    return createCrashDraft({ board: res, boardId: () => "b", busy: () => busy, open });
  });
  await tick();
  return { d, open };
}

describe("createCrashDraft", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reopens the draft's card, which takes it once", async () => {
    const stored = draft();
    vi.spyOn(api, "getDraft").mockResolvedValue(stored);
    const { d, open } = await setup();
    await d.reopen("b");
    expect(open).toHaveBeenCalledExactlyOnceWith(card);
    expect(d.take("other")).toBeUndefined();
    expect(d.take("c1")).toBe(stored);
    expect(d.take("c1")).toBeUndefined();
  });

  it("ignores other boards' drafts and a missing or unreadable draft", async () => {
    const get = vi.spyOn(api, "getDraft").mockResolvedValue(draft({ board_id: "other" }));
    const { d, open } = await setup();
    await d.reopen("b");
    get.mockResolvedValue(null);
    await d.reopen("b");
    get.mockRejectedValue(new Error("offline"));
    await d.reopen("b");
    // Entered another board meanwhile.
    get.mockResolvedValue(draft());
    await d.reopen("elsewhere");
    expect(open).not.toHaveBeenCalled();
  });

  it("drops a draft whose card changed or vanished", async () => {
    vi.spyOn(api, "getDraft").mockResolvedValue(draft({ base: { ...contentOf(card), title: "older" } }));
    const del = vi.spyOn(api, "deleteDraft").mockResolvedValue(undefined);
    const { d, open } = await setup();
    await d.reopen("b");
    expect(del).toHaveBeenCalledWith("c1");
    expect(open).not.toHaveBeenCalled();
  });

  it("leaves the draft stored while another card is open", async () => {
    vi.spyOn(api, "getDraft").mockResolvedValue(draft());
    const del = vi.spyOn(api, "deleteDraft");
    const { d, open } = await setup(true);
    await d.reopen("b");
    expect(open).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(d.take("c1")).toBeUndefined();
  });
});
