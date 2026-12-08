import { describe, it, expect, vi } from "vitest";
import { createEffect, createRoot, createSignal } from "solid-js";
import { ApiError } from "./api";
import { createStoreResource } from "./storeResource";

type Row = { id: string; title: string };
type Doc = { id: string; rows: Row[] };

const tick = () => new Promise((r) => setTimeout(r));

function setup(fetch: (id: string) => Promise<Doc>, initial = "d") {
  return createRoot((dispose) => {
    const [id, setId] = createSignal(initial);
    const r = createStoreResource<Doc, string>(id, fetch, (v, src) => v.id === src);
    return { ...r, setId, dispose };
  });
}

describe("createStoreResource", () => {
  it("reconciles a refetch by id: unchanged rows keep their identity, changed ones update in place", async () => {
    let rows: Row[] = [{ id: "a", title: "A" }, { id: "b", title: "B" }];
    const s = setup(async (id) => ({ id, rows: rows.map((r) => ({ ...r })) }));
    await tick();
    const [a, b] = s.resource()!.rows;
    const v = s.version();
    rows = [{ id: "b", title: "B2" }, { id: "a", title: "A" }, { id: "c", title: "C" }];
    await s.refetch();
    const next = s.resource()!.rows;
    expect(next.map((r) => r.title)).toEqual(["B2", "A", "C"]);
    expect(next[0]).toBe(b);
    expect(next[1]).toBe(a);
    expect(s.version()).toBeGreaterThan(v);
    s.dispose();
  });

  it("replaces the root for another id (a board switch renders afresh)", async () => {
    const s = setup(async (id) => ({ id, rows: [{ id: "a", title: id }] }));
    await tick();
    const first = s.resource();
    s.setId("e");
    await tick();
    expect(s.resource()).not.toBe(first);
    expect(s.resource()!.rows[0].title).toBe("e");
    s.dispose();
  });

  it("applies pure updates in place and notifies only what changed", async () => {
    const s = setup(async (id) => ({ id, rows: [{ id: "a", title: "A" }, { id: "b", title: "B" }] }));
    await tick();
    const runs = { a: 0, b: 0 };
    const [a, b] = s.resource()!.rows;
    createRoot(() => {
      createEffect(() => (void a.title, runs.a++));
      createEffect(() => (void b.title, runs.b++));
    });
    s.apply((d) => ({ ...d, rows: d.rows.map((r) => (r.id === "a" ? { ...r, title: "A2" } : r)) }));
    expect(s.resource()!.rows[0]).toBe(a);
    expect(a.title).toBe("A2");
    expect(runs).toEqual({ a: 2, b: 1 });
    s.dispose();
  });

  it("refetches when a local apply lands during a fetch, so it isn't rolled back", async () => {
    let title = "old";
    let gate: Promise<void> | undefined;
    let open = () => {};
    const fetch = vi.fn(async (id: string) => {
      const snapshot = title; // what the server had when the GET was answered
      await gate;
      return { id, rows: [{ id: "a", title: snapshot }] };
    });
    const s = setup(fetch);
    await tick();
    gate = new Promise((r) => (open = r));
    const polled = s.refetch();
    // A write lands (server and store) while the poll's answer is in flight.
    title = "new";
    s.apply((d) => ({ ...d, rows: [{ id: "a", title: "new" }] }));
    gate = undefined;
    open();
    await polled;
    expect(s.resource()!.rows[0].title).toBe("new");
    expect(fetch).toHaveBeenCalledTimes(3);
    s.dispose();
  });

  it("keeps the last value on a network error, errors otherwise", async () => {
    let fail: Error | null = null;
    const s = setup(async (id) => {
      if (fail) throw fail;
      return { id, rows: [{ id: "a", title: "A" }] };
    });
    await tick();
    const loaded = s.resource();
    fail = new ApiError("down", 0, { network: true });
    await s.refetch();
    expect(s.resource.error).toBeUndefined();
    expect(s.resource()).toBe(loaded);
    fail = new ApiError("gone", 404);
    await Promise.resolve(s.refetch()).catch(() => {});
    await tick();
    expect(s.resource.error).toBeInstanceOf(ApiError);
    // Nothing to apply to while errored.
    const v = s.version();
    s.apply((d) => ({ ...d, rows: [] }));
    expect(s.version()).toBe(v);
    s.dispose();
  });
});
