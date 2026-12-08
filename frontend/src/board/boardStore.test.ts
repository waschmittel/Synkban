import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot } from "solid-js";
import { api, ApiError } from "../shared/api";
import type { BoardDetail, Card, Label, List } from "../shared/types";
import { createBoardStore } from "./boardStore";

const tick = () => new Promise((r) => setTimeout(r));
const card = (id: string, list_id: string, position: number, over: Partial<Card> = {}) =>
  ({ id, list_id, title: id, description: "", position, archived: false, label_ids: [], attachments: [], checklist: [], ...over }) as Card;
const detail = (): BoardDetail => ({
  id: "b",
  title: "Board",
  created_at: "",
  mode: "kanban",
  labels: [{ id: "x", name: "x", color: "#fff" }, { id: "y", name: "y", color: "#fff" }],
  lists: [
    { id: "l1", board_id: "b", title: "L1", position: 1, created_at: "", collapsed: false, cards: [card("a", "l1", 1), card("b", "l1", 2)] },
    { id: "l2", board_id: "b", title: "L2", position: 2, created_at: "", collapsed: false, cards: [] },
  ],
});

async function setup() {
  const getBoard = vi.spyOn(api, "getBoard").mockImplementation(async () => detail());
  const r = createRoot((dispose) => ({ store: createBoardStore(() => "b"), dispose }));
  await tick();
  getBoard.mockClear();
  return { ...r, getBoard };
}
const ids = (b: BoardDetail | undefined) => b!.lists.map((l) => [l.id, l.cards.map((c) => c.id)]);

describe("createBoardStore", () => {
  afterEach(() => vi.restoreAllMocks());

  it("applies card writes from their responses, without refetching", async () => {
    const { store, getBoard, dispose } = await setup();
    const b = store.board()!.lists[0].cards[1];
    vi.spyOn(api, "updateCard").mockResolvedValue(card("a", "l2", 1, { title: "moved" }));
    await store.updateCard("a", { list_id: "l2", position: 1 });
    expect(ids(store.board())).toEqual([["l1", ["b"]], ["l2", ["a"]]]);
    expect(store.board()!.lists[0].cards[0]).toBe(b); // untouched row, same proxy
    // Into another list it is a new row there (`<For>` re-creates it per list anyway).
    expect(store.board()!.lists[1].cards[0]).toMatchObject({ id: "a", title: "moved" });
    vi.spyOn(api, "updateCard").mockResolvedValue(card("b", "l1", 2, { title: "renamed" }));
    await store.updateCard("b", { title: "renamed" });
    expect(store.board()!.lists[0].cards[0]).toBe(b); // edited in place
    expect(b.title).toBe("renamed");

    vi.spyOn(api, "createCard").mockResolvedValue(card("n", "l1", 5));
    await store.createCard("l1", "n");
    vi.spyOn(api, "archiveCard").mockResolvedValue(card("b", "l1", 2, { archived: true }));
    await store.archiveCard("b");
    expect(ids(store.board())).toEqual([["l1", ["n"]], ["l2", ["a"]]]);
    expect(getBoard).not.toHaveBeenCalled();
    dispose();
  });

  it("applies list, board and label writes", async () => {
    const { store, getBoard, dispose } = await setup();
    const list = (over: Partial<List>): List => ({ id: "l3", board_id: "b", title: "L3", position: 3, created_at: "", collapsed: false, ...over });
    vi.spyOn(api, "createList").mockResolvedValue(list({}));
    await store.createList("L3");
    vi.spyOn(api, "updateList").mockResolvedValue(list({ id: "l1", title: "L1", position: 4 }));
    await store.updateList("l1", { position: 4 });
    vi.spyOn(api, "deleteList").mockResolvedValue(undefined);
    await store.deleteList("l2");
    expect(ids(store.board())).toEqual([["l3", []], ["l1", ["a", "b"]]]);

    vi.spyOn(api, "updateBoard").mockResolvedValue({ id: "b", title: "New", color: "#123456", mode: "kanban" } as never);
    await store.updateBoard({ title: "New" });
    expect(store.board()).toMatchObject({ title: "New", color: "#123456" });

    const z: Label = { id: "z", name: "z", color: "#fff" };
    vi.spyOn(api, "createLabel").mockResolvedValue(z);
    await store.createLabel("z");
    vi.spyOn(api, "reorderLabels").mockResolvedValue(undefined);
    await store.reorderLabels(["z", "x"]);
    vi.spyOn(api, "updateLabel").mockResolvedValue({ ...z, color: "#000" });
    await store.updateLabel("z", { color: "#000" });
    vi.spyOn(api, "deleteLabel").mockResolvedValue(undefined);
    await store.deleteLabel("x");
    expect(store.board()!.labels.map((l) => [l.id, l.color])).toEqual([["z", "#000"], ["y", "#fff"]]);
    expect(getBoard).not.toHaveBeenCalled();
    dispose();
  });

  it("reloads (reconciled) after a label merge, whose relabelling the response doesn't carry", async () => {
    const { store, getBoard, dispose } = await setup();
    const kept = store.board()!.lists[0].cards[0];
    vi.spyOn(api, "updateLabel").mockResolvedValue({ id: "y", name: "y", color: "#fff" });
    await store.updateLabel("x", { name: "y", merge: true });
    expect(getBoard).toHaveBeenCalledOnce();
    expect(store.board()!.lists[0].cards[0]).toBe(kept);
    dispose();
  });

  it("leaves the board as it was when a write fails", async () => {
    const { store, dispose } = await setup();
    const before = JSON.stringify(store.board());
    vi.spyOn(api, "updateCard").mockRejectedValue(new ApiError("down", 0, { network: true }));
    await expect(store.updateCard("a", { title: "x" })).rejects.toThrow("down");
    expect(JSON.stringify(store.board())).toBe(before);
    dispose();
  });

  it("tracks attachments the card dialog saves itself, inline references included", async () => {
    const { store, dispose } = await setup();
    const att = { id: "p", filename: "p.png", size: 1, content_type: "image/png", created_at: "" };
    store.attachmentAdded("a", att);
    expect(store.board()!.lists[0].cards[0].attachments).toEqual([att]);
    store.attachmentRemoved("a", "p");
    expect(store.board()!.lists[0].cards[0].attachments).toEqual([]);
    dispose();
  });
});
