// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { api, ApiError } from "../shared/api";
import type { Board } from "../shared/types";
import { createBoardCycling, ringIndex } from "./boardCycling";

const boards = (...ids: string[]) => ids.map((id) => ({ id, title: id })) as Board[];
const tick = () => new Promise((r) => setTimeout(r));

function setup(current: string) {
  const open = vi.fn();
  const [id, setId] = createSignal(current);
  let c!: ReturnType<typeof createBoardCycling>;
  const dispose = createRoot((d) => {
    c = createBoardCycling(id, open);
    return d;
  });
  return { c, open, setId, dispose };
}

describe("ringIndex", () => {
  it("wraps both ways, also over several laps", () => {
    expect(ringIndex(0, 1, 3)).toBe(1);
    expect(ringIndex(2, 1, 3)).toBe(0);
    expect(ringIndex(0, -1, 3)).toBe(2);
    expect(ringIndex(1, -5, 3)).toBe(2);
    expect(ringIndex(1, 7, 3)).toBe(2);
  });
});

describe("createBoardCycling", () => {
  afterEach(() => vi.restoreAllMocks());

  it("runs steps requested before the list loaded once it has", async () => {
    vi.spyOn(api, "listBoards").mockResolvedValue(boards("a", "b", "c"));
    const { c, open, dispose } = setup("a");
    c.cycle(1);
    c.cycle(1);
    expect(open).not.toHaveBeenCalled();
    await tick();
    expect(open).toHaveBeenCalledExactlyOnceWith("c");
    expect(c.list().map((b) => b.id)).toEqual(["a", "b", "c"]);
    dispose();
  });

  it("wraps around and steps back", async () => {
    vi.spyOn(api, "listBoards").mockResolvedValue(boards("a", "b", "c"));
    const { c, open, setId, dispose } = setup("c");
    await tick();
    c.cycle(1);
    expect(open).toHaveBeenLastCalledWith("a");
    setId("a");
    c.cycle(-1);
    expect(open).toHaveBeenLastCalledWith("c");
    dispose();
  });

  it("does nothing with fewer than two boards or an unknown current board", async () => {
    const list = vi.spyOn(api, "listBoards").mockResolvedValue(boards("a"));
    const one = setup("a");
    await tick();
    one.c.cycle(1);
    expect(one.open).not.toHaveBeenCalled();
    one.dispose();

    list.mockResolvedValue(boards("a", "b"));
    const archived = setup("gone");
    await tick();
    archived.c.cycle(1);
    expect(archived.open).not.toHaveBeenCalled();
    archived.dispose();
  });

  it("drops steps when the load fails and retries the load on the next step", async () => {
    const list = vi.spyOn(api, "listBoards").mockRejectedValue(new ApiError("boom", 500));
    const { c, open, dispose } = setup("a");
    c.cycle(1);
    await tick();
    expect(c.all.error).toBeTruthy();
    expect(c.list()).toEqual([]);
    expect(open).not.toHaveBeenCalled();

    list.mockResolvedValue(boards("a", "b"));
    c.cycle(1);
    await tick();
    expect(list).toHaveBeenCalledTimes(2);
    // The earlier, failed step is gone: one step, not two.
    expect(open).toHaveBeenCalledExactlyOnceWith("b");
    dispose();
  });

  it("keeps the loaded list across a network failure", async () => {
    const list = vi.spyOn(api, "listBoards").mockResolvedValue(boards("a", "b"));
    const { c, dispose } = setup("a");
    await tick();
    list.mockRejectedValue(new ApiError("offline", 0, { network: true }));
    c.refetch();
    await tick();
    expect(c.all.error).toBeUndefined();
    expect(c.list().map((b) => b.id)).toEqual(["a", "b"]);
    dispose();
  });
});
