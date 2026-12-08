import { describe, expect, it, vi } from "vitest";
import { createLatestQueue } from "./latestQueue";

const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

describe("createLatestQueue", () => {
  it("sends one at a time and collapses waiting values into the latest", async () => {
    const pending: ReturnType<typeof deferred>[] = [];
    const send = vi.fn(() => {
      const d = deferred();
      pending.push(d);
      return d.promise;
    });
    const onDrain = vi.fn();
    const q = createLatestQueue<number>({ send, onError: vi.fn(), onDrain });

    q.push(1);
    q.push(2);
    q.push(3);
    expect(send.mock.calls).toEqual([[1]]);
    expect(q.busy()).toBe(true);

    pending[0].resolve();
    await vi.waitFor(() => expect(send.mock.calls).toEqual([[1], [3]]));
    expect(onDrain).not.toHaveBeenCalled();

    pending[1].resolve();
    await vi.waitFor(() => expect(onDrain).toHaveBeenCalledTimes(1));
    expect(q.busy()).toBe(false);
  });

  it("reports a failed send and goes on with the next", async () => {
    const d = deferred();
    const send = vi.fn().mockReturnValueOnce(d.promise).mockResolvedValue(undefined);
    const onError = vi.fn();
    const onDrain = vi.fn();
    const q = createLatestQueue<string>({ send, onError, onDrain });

    q.push("a");
    q.push("b");
    d.reject(new Error("boom"));
    await vi.waitFor(() => expect(onDrain).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith(new Error("boom"));
    expect(send.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("is idle before anything is pushed", () => {
    expect(createLatestQueue({ send: vi.fn(), onError: vi.fn(), onDrain: vi.fn() }).busy()).toBe(false);
  });
});
