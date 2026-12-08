import { describe, it, expect } from "vitest";
import type { Attachment, Board, BoardDetail, Card, Label, List, ListWithCards } from "../shared/types";
import {
  withAttachment,
  withBoard,
  withCard,
  withLabel,
  withLabelOrder,
  withList,
  withoutAttachment,
  withoutCard,
  withoutLabel,
  withoutList,
} from "./boardUpdates";

const card = (id: string, list_id: string, position: number, over: Partial<Card> = {}): Card =>
  ({ id, list_id, title: id, description: "", position, label_ids: [], archived: false, attachments: [], checklist: [], ...over }) as Card;
const list = (id: string, position: number, cards: Card[]): ListWithCards =>
  ({ id, board_id: "b", title: id, position, collapsed: false, cards }) as ListWithCards;
const label = (id: string): Label => ({ id, name: id, color: "#ffffff" });

const a = card("a", "l1", 1);
const b = card("b", "l1", 2);
const c = card("c", "l2", 1);
const l1 = list("l1", 1, [a, b]);
const l2 = list("l2", 2, [c]);
const board: BoardDetail = {
  id: "b",
  title: "Board",
  created_at: "",
  labels: [label("x"), label("y"), label("z")],
  mode: "kanban",
  lists: [l1, l2],
};
const ids = (bd: BoardDetail) => bd.lists.map((l) => [l.id, l.cards.map((k) => k.id)]);

describe("withCard", () => {
  it("replaces a card in place, sharing every other row", () => {
    const next = withCard(board, { ...a, title: "A2" });
    expect(next.lists[0].cards[0].title).toBe("A2");
    expect(next.lists[0].cards[1]).toBe(b);
    expect(next.lists[1]).toBe(l2);
    expect(next.labels).toBe(board.labels);
    expect(board.lists[0].cards[0].title).toBe("a"); // input untouched
  });

  it("re-sorts by position within the list, stable on ties", () => {
    expect(ids(withCard(board, { ...a, position: 3 }))).toEqual([["l1", ["b", "a"]], ["l2", ["c"]]]);
    expect(ids(withCard(board, { ...b, position: 1 }))).toEqual([["l1", ["a", "b"]], ["l2", ["c"]]]);
  });

  it("moves a card to its new list at its position, and appends a new one", () => {
    expect(ids(withCard(board, { ...a, list_id: "l2", position: 0.5 }))).toEqual([["l1", ["b"]], ["l2", ["a", "c"]]]);
    expect(ids(withCard(board, card("n", "l2", 5)))).toEqual([["l1", ["a", "b"]], ["l2", ["c", "n"]]]);
  });

  it("drops an archived card, or one whose list this board lacks", () => {
    expect(ids(withCard(board, { ...b, archived: true }))).toEqual([["l1", ["a"]], ["l2", ["c"]]]);
    expect(ids(withCard(board, { ...a, list_id: "elsewhere" }))).toEqual([["l1", ["b"]], ["l2", ["c"]]]);
  });

  it("leaves the board as is for a card of another board", () => {
    expect(withCard(board, card("other", "elsewhere", 1))).toBe(board);
    expect(withoutCard(board, "missing")).toBe(board);
  });
});

describe("lists", () => {
  const response = (over: Partial<List>): List => ({ id: "l1", board_id: "b", title: "l1", position: 1, created_at: "", collapsed: false, ...over });

  it("updates a list's fields and keeps its cards (the response has none)", () => {
    const next = withList(board, response({ title: "Doing", collapsed: true }));
    expect(next.lists[0]).toMatchObject({ title: "Doing", collapsed: true });
    expect(next.lists[0].cards).toBe(l1.cards);
    expect(next.lists[1]).toBe(l2);
  });

  it("re-sorts lists on a move and inserts a created one empty", () => {
    expect(ids(withList(board, response({ position: 3 })))).toEqual([["l2", ["c"]], ["l1", ["a", "b"]]]);
    expect(ids(withList(board, response({ id: "l3", position: 1.5 })))).toEqual([
      ["l1", ["a", "b"]],
      ["l3", []],
      ["l2", ["c"]],
    ]);
  });

  it("ignores another board's list; a delete takes its cards along", () => {
    expect(withList(board, response({ board_id: "other" }))).toBe(board);
    expect(ids(withoutList(board, "l1"))).toEqual([["l2", ["c"]]]);
    expect(withoutList(board, "missing")).toBe(board);
  });
});

describe("labels", () => {
  it("upserts, removes (cards keep the id) and orders like the server", () => {
    expect(withLabel(board, { ...label("y"), name: "Y" }).labels.map((l) => l.name)).toEqual(["x", "Y", "z"]);
    expect(withLabel(board, label("n")).labels.map((l) => l.id)).toEqual(["x", "y", "z", "n"]);
    const tagged = withCard(board, { ...a, label_ids: ["x"] });
    const gone = withoutLabel(tagged, "x");
    expect(gone.labels.map((l) => l.id)).toEqual(["y", "z"]);
    expect(gone.lists[0].cards[0].label_ids).toEqual(["x"]);
    expect(withoutLabel(board, "missing")).toBe(board);
  });

  it("orders listed ids first; unlisted keep their order at the end, unknown ids are ignored", () => {
    expect(withLabelOrder(board, ["z", "nope", "x"]).labels.map((l) => l.id)).toEqual(["z", "x", "y"]);
    expect(withLabelOrder(board, []).labels.map((l) => l.id)).toEqual(["x", "y", "z"]);
  });
});

describe("withBoard", () => {
  const response = (over: Partial<Board>): Board =>
    ({ id: "b", title: "Board", created_at: "", archived: false, position: 1, mode: "kanban", ...over }) as Board;

  it("takes title, colour (cleared when absent) and mode; keeps lists and labels", () => {
    const coloured = withBoard(board, response({ title: "Renamed", color: "#112233", mode: "notes" }));
    expect(coloured).toMatchObject({ title: "Renamed", color: "#112233", mode: "notes" });
    expect(coloured.lists).toBe(board.lists);
    expect(withBoard(coloured, response({})).color).toBeUndefined();
  });

  it("ignores another board's response", () => {
    expect(withBoard(board, response({ id: "other", title: "X" }))).toBe(board);
  });
});

describe("attachments", () => {
  const att = (id: string): Attachment => ({ id, filename: `${id}.png`, size: 1, content_type: "image/png", created_at: "" });
  const image = (id: string) => ({ type: "image", attrs: { att: id } });
  const doc = (...ids: string[]) =>
    JSON.stringify({ type: "doc", content: [{ type: "paragraph", content: ids.map(image) }] });

  it("adds (replacing a same id) and removes, dropping the inline references", () => {
    const withTwo = withAttachment(withAttachment(board, "a", att("p")), "a", att("q"));
    expect(withTwo.lists[0].cards[0].attachments.map((x) => x.id)).toEqual(["p", "q"]);
    expect(withAttachment(withTwo, "a", { ...att("p"), size: 9 }).lists[0].cards[0].attachments.map((x) => [x.id, x.size])).toEqual([
      ["q", 1],
      ["p", 9],
    ]);
    const described = withCard(withTwo, { ...withTwo.lists[0].cards[0], description: doc("p", "q") });
    const removed = withoutAttachment(described, "a", "p").lists[0].cards[0];
    expect(removed.attachments.map((x) => x.id)).toEqual(["q"]);
    expect(removed.description).toBe(doc("q"));
    expect(withAttachment(board, "missing", att("p"))).toBe(board);
  });
});
