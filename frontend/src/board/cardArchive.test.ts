import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot } from "solid-js";
import { api, ApiError, clearActionError } from "../shared/api";
import type { Card, ListWithCards } from "../shared/types";
import { createCardArchive } from "./cardArchive";

const card = (id: string, list_id: string) => ({ id, list_id, title: id }) as Card;

function setup(lists: string[]) {
  const onRestored = vi.fn();
  const archive = createRoot(() =>
    createCardArchive({
      boardId: () => "b",
      lists: () => lists.map((id) => ({ id, cards: [] }) as unknown as ListWithCards),
      onRestored,
    }),
  );
  return { archive, onRestored };
}

describe("createCardArchive", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearActionError();
  });

  it("opens, loads and toggles", async () => {
    const get = vi.spyOn(api, "getArchivedCards").mockResolvedValue([card("c1", "l1")]);
    const { archive } = setup(["l1"]);
    const opening = archive.toggle();
    expect(archive.isOpen()).toBe(true);
    expect(archive.loading()).toBe(true);
    await opening;
    expect(get).toHaveBeenCalledWith("b");
    expect(archive.loading()).toBe(false);
    expect(archive.cards().map((c) => c.id)).toEqual(["c1"]);
    archive.toggle();
    expect(archive.isOpen()).toBe(false);
  });

  it("shows a load failure, not an empty archive", async () => {
    vi.spyOn(api, "getArchivedCards").mockRejectedValue(new ApiError("offline", 0, { network: true }));
    const { archive } = setup(["l1"]);
    await archive.open();
    expect(archive.error()).toMatch(/reach the server/);
    expect(archive.loading()).toBe(false);
  });

  it("restores in place, and orphans into the first list", async () => {
    vi.spyOn(api, "getArchivedCards").mockResolvedValue([card("here", "l2"), card("orphan", "gone")]);
    const restore = vi.spyOn(api, "restoreCard").mockResolvedValue(card("x", "l1"));
    const { archive, onRestored } = setup(["l1", "l2"]);
    await archive.open();
    await archive.restore("here");
    expect(restore).toHaveBeenLastCalledWith("here", undefined);
    await archive.restore("orphan");
    expect(restore).toHaveBeenLastCalledWith("orphan", "l1");
    expect(archive.cards()).toEqual([]);
    expect(onRestored).toHaveBeenCalledTimes(2);
  });

  it("can't restore an orphan onto a board without lists", async () => {
    vi.spyOn(api, "getArchivedCards").mockResolvedValue([card("orphan", "gone")]);
    const restore = vi.spyOn(api, "restoreCard");
    const { archive, onRestored } = setup([]);
    await archive.open();
    await archive.restore("orphan");
    expect(restore).not.toHaveBeenCalled();
    expect(archive.error()).toMatch(/no lists/);
    expect(archive.cards()).toHaveLength(1);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("keeps cards whose restore or delete failed", async () => {
    vi.spyOn(api, "getArchivedCards").mockResolvedValue([card("c1", "l1")]);
    vi.spyOn(api, "restoreCard").mockRejectedValue(new ApiError("locked", 409));
    const del = vi.spyOn(api, "deleteCard").mockRejectedValueOnce(new ApiError("busy", 500));
    const { archive, onRestored } = setup(["l1"]);
    await archive.open();
    await archive.restore("c1");
    expect(archive.error()).toBe("Restore failed: locked");
    expect(onRestored).not.toHaveBeenCalled();
    await archive.remove("c1");
    expect(archive.error()).toBe("Delete failed: busy");
    expect(archive.cards()).toHaveLength(1);

    del.mockResolvedValueOnce(undefined);
    await archive.remove("c1");
    expect(archive.error()).toBeNull();
    expect(archive.cards()).toEqual([]);
  });
});
