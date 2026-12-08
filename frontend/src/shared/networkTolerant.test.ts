import { describe, it, expect, vi } from "vitest";
import { ApiError } from "./api";
import { keepOnNetworkError } from "./networkTolerant";

const offline = () => new ApiError("offline", 0, { network: true });
const notFound = () => new ApiError("gone", 404);

describe("keepOnNetworkError", () => {
  it("passes through results and fails before anything loaded", async () => {
    const fetch = vi.fn().mockResolvedValue("a");
    const fetcher = keepOnNetworkError(fetch);
    expect(await fetcher(true, { value: undefined })).toBe("a");
    expect(fetch).toHaveBeenCalledWith(true);

    const fresh = keepOnNetworkError<boolean, string>(() => Promise.reject(offline()));
    await expect(fresh(true, { value: "stale" })).rejects.toThrow("offline");
  });

  it("keeps the last value across network errors once loaded", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(["b"]).mockRejectedValue(offline());
    const fetcher = keepOnNetworkError(fetch);
    const loaded = await fetcher(true, { value: undefined });
    expect(await fetcher(true, { value: loaded })).toBe(loaded);
    expect(await fetcher(true, { value: loaded })).toBe(loaded);
    // Nothing to keep yet.
    await expect(fetcher(true, { value: undefined })).rejects.toThrow("offline");
  });

  it("does not mask non-network errors, and they reset the guard", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce("a")
      .mockRejectedValueOnce(notFound())
      .mockRejectedValueOnce(offline());
    const fetcher = keepOnNetworkError(fetch);
    await fetcher(true, { value: undefined });
    await expect(fetcher(true, { value: "a" })).rejects.toThrow("gone");
    // A deleted board must not come back from the stale value.
    await expect(fetcher(true, { value: "a" })).rejects.toThrow("offline");
  });

  it("keeps a value only for the source it was loaded for", async () => {
    type B = { id: string };
    const fetch = vi.fn<(id: string) => Promise<B>>((id) =>
      id === "a" ? Promise.resolve({ id }) : Promise.reject(offline()),
    );
    const fetcher = keepOnNetworkError(fetch, (b, id) => b.id === id);
    const a = await fetcher("a", { value: undefined });
    // Switched to another board: no stale board "a" under "b".
    await expect(fetcher("b", { value: a })).rejects.toThrow("offline");

    fetch.mockImplementation(() => Promise.reject(offline()));
    expect(await fetcher("a", { value: a })).toBe(a);
    // Last load was "a", but the resource still holds another board's value.
    await expect(fetcher("a", { value: { id: "c" } })).rejects.toThrow("offline");
  });

  it("keeps a network error from resetting the guard", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce("a")
      .mockRejectedValueOnce(offline())
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const fetcher = keepOnNetworkError(fetch);
    await fetcher(true, { value: undefined });
    await expect(fetcher(true, { value: undefined })).rejects.toThrow("offline");
    expect(await fetcher(true, { value: "a" })).toBe("a");
  });
});
