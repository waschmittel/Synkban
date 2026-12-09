import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  actionError,
  api,
  ApiError,
  clearActionError,
  errorMessage,
  isNetworkError,
  isNotFoundError,
  NETWORK_ERROR_MESSAGE,
  onReconnect,
  reportActionError,
  resetNetworkState,
  serverUnreachable,
} from "./api";

function mockFetch(response: Partial<Response>) {
  const fn = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({}),
    ...response,
  });
  globalThis.fetch = fn;
  return fn;
}

beforeEach(() => {
  vi.restoreAllMocks();
  resetNetworkState();
});

describe("URL builders", () => {
  it("getAttachmentUrl builds correct path", () => {
    expect(api.getAttachmentUrl("card-1", "att-2")).toBe(
      "/api/cards/card-1/attachments/att-2"
    );
  });

  it("getAttachmentThumbUrl builds correct path", () => {
    expect(api.getAttachmentThumbUrl("card-1", "att-2")).toBe(
      "/api/cards/card-1/attachments/att-2/thumb"
    );
  });
});

describe("request helper", () => {
  it("sends GET with JSON content-type", async () => {
    const boards = [{ id: "1", title: "Board" }];
    const fn = mockFetch({ json: () => Promise.resolve(boards) });
    const result = await api.listBoards();
    expect(result).toEqual(boards);
    expect(fn).toHaveBeenCalledWith(
      "/api/boards",
      expect.objectContaining({
        headers: { "Content-Type": "application/json" },
      })
    );
  });

  it("throws on non-ok response with error message", async () => {
    mockFetch({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: () => Promise.resolve({ error: "Board not found" }),
    });
    await expect(api.getBoard("fake")).rejects.toThrow("Board not found");
  });

  it("throws with statusText when error JSON fails", async () => {
    mockFetch({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: () => Promise.reject(new Error("parse fail")),
    });
    await expect(api.listBoards()).rejects.toThrow("Internal Server Error");
  });

  it("returns undefined for 204 responses", async () => {
    mockFetch({ status: 204 });
    const result = await api.deleteBoard("id");
    expect(result).toBeUndefined();
  });
});

describe("board operations", () => {
  it("createBoard sends POST with title", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({ id: "1" }) });
    await api.createBoard("My Board");
    expect(fn).toHaveBeenCalledWith(
      "/api/boards",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "My Board" }),
      })
    );
  });

  it("updateBoard sends PUT with color", async () => {
    const fn = mockFetch({});
    await api.updateBoard("id", { title: "Title", color: "#ff0000" });
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/id",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ title: "Title", color: "#ff0000" }),
      })
    );
  });

  it("updateBoard sends null color to clear", async () => {
    const fn = mockFetch({});
    await api.updateBoard("id", { title: "Title", color: null });
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/id",
      expect.objectContaining({
        body: JSON.stringify({ title: "Title", color: null }),
      })
    );
  });

  it("deleteBoard sends DELETE", async () => {
    const fn = mockFetch({ status: 204 });
    await api.deleteBoard("board-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/board-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("checkChanges calls correct endpoint", async () => {
    const fn = mockFetch({ json: () => Promise.resolve({ mtime: 123, boards: { "b-1": 123 } }) });
    const result = await api.checkChanges();
    expect(result).toEqual({ mtime: 123, boards: { "b-1": 123 } });
    expect(fn).toHaveBeenCalledWith("/api/changes", expect.anything());
  });

  it("getWarnings calls correct endpoint", async () => {
    const warnings = [{ kind: "conflict", path: "boards/b/board (1).json", message: "m" }];
    const fn = mockFetch({ json: () => Promise.resolve({ warnings }) });
    const result = await api.getWarnings();
    expect(result).toEqual({ warnings });
    expect(fn).toHaveBeenCalledWith("/api/warnings", expect.anything());
  });

  it("cleanup posts to the cleanup endpoint", async () => {
    const fn = mockFetch({ json: () => Promise.resolve({ removed: 3 }) });
    expect(await api.cleanup()).toEqual({ removed: 3 });
    expect(fn).toHaveBeenCalledWith("/api/cleanup", expect.objectContaining({ method: "POST" }));
  });

  it("getArchivedCards uses board-scoped path", async () => {
    const fn = mockFetch({ json: () => Promise.resolve([]) });
    await api.getArchivedCards("board-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/board-1/archive",
      expect.anything()
    );
  });

  it("reorderBoards sends PUT with ordered ids", async () => {
    const fn = mockFetch({ status: 204 });
    await api.reorderBoards(["c", "a", "b"]);
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/order",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ ids: ["c", "a", "b"] }),
      })
    );
  });
});

describe("list operations", () => {
  it("createList sends POST to board-scoped path", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({}) });
    await api.createList("board-1", "To Do");
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/board-1/lists",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "To Do" }),
      })
    );
  });

  it("updateList sends PUT", async () => {
    const fn = mockFetch({});
    await api.updateList("list-1", { title: "Done", position: 2.5 });
    expect(fn).toHaveBeenCalledWith(
      "/api/lists/list-1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ title: "Done", position: 2.5 }),
      })
    );
  });

  it("deleteList sends DELETE", async () => {
    const fn = mockFetch({ status: 204 });
    await api.deleteList("list-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/lists/list-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });
});

describe("card operations", () => {
  it("createCard sends POST to list-scoped path", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({}) });
    await api.createCard("list-1", "Task");
    expect(fn).toHaveBeenCalledWith(
      "/api/lists/list-1/cards",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "Task" }),
      })
    );
  });

  it("updateCard sends PUT with fields", async () => {
    const fn = mockFetch({});
    await api.updateCard("card-1", { title: "New", archived: true });
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ title: "New", archived: true }),
      })
    );
  });

  it("archiveCard sends PUT with archived:true", async () => {
    const fn = mockFetch({});
    await api.archiveCard("card-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({
        body: JSON.stringify({ archived: true }),
      })
    );
  });

  it("restoreCard without listId", async () => {
    const fn = mockFetch({});
    await api.restoreCard("card-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({
        body: JSON.stringify({ archived: false }),
      })
    );
  });

  it("restoreCard with listId", async () => {
    const fn = mockFetch({});
    await api.restoreCard("card-1", "list-2");
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({
        body: JSON.stringify({ archived: false, list_id: "list-2" }),
      })
    );
  });

  it("deleteCard sends DELETE", async () => {
    const fn = mockFetch({ status: 204 });
    await api.deleteCard("card-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });
});

describe("checklist (persisted via updateCard)", () => {
  it("updateCard sends the checklist array as card content", async () => {
    const fn = mockFetch({});
    const checklist = [
      { id: "i1", text: "a", done: false },
      { id: "i2", text: "b", done: true },
    ];
    await api.updateCard("card-1", { checklist });
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ checklist }),
      })
    );
  });
});

describe("label operations", () => {
  it("createLabel sends POST to board-scoped path", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({}) });
    await api.createLabel("board-1", "Bug");
    expect(fn).toHaveBeenCalledWith(
      "/api/boards/board-1/labels",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Bug" }),
      })
    );
  });

  it("updateLabel sends PUT", async () => {
    const fn = mockFetch({});
    await api.updateLabel("label-1", { name: "Feature", merge: false });
    expect(fn).toHaveBeenCalledWith(
      "/api/labels/label-1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ name: "Feature", merge: false }),
      })
    );
  });

  it("updateLabel sends the merge confirmation only when asked", async () => {
    const fn = mockFetch({});
    await api.updateLabel("label-1", { name: "Bug", merge: true });
    expect(fn).toHaveBeenCalledWith(
      "/api/labels/label-1",
      expect.objectContaining({ body: JSON.stringify({ name: "Bug", merge: true }) })
    );
  });

  it("updateLabel can update color only", async () => {
    const fn = mockFetch({});
    await api.updateLabel("label-1", { color: "#1d4ed8" });
    expect(fn).toHaveBeenCalledWith(
      "/api/labels/label-1",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ color: "#1d4ed8" }),
      })
    );
  });

  it("deleteLabel sends DELETE", async () => {
    const fn = mockFetch({ status: 204 });
    await api.deleteLabel("label-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/labels/label-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });
});

describe("attachment operations", () => {
  it("deleteAttachment sends DELETE to nested path", async () => {
    const fn = mockFetch({ status: 204 });
    await api.deleteAttachment("card-1", "att-1");
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1/attachments/att-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("uploadAttachment posts file as raw body with filename query + content-type header", async () => {
    const att = { id: "att-1", filename: "doc.pdf", size: 4, content_type: "application/pdf", created_at: "x" };
    const fn = mockFetch({ status: 201, json: () => Promise.resolve(att) });
    const file = new File(["data"], "doc.pdf", { type: "application/pdf" });
    const result = await api.uploadAttachment("card-1", file);
    expect(result).toEqual(att);
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1/attachments?filename=doc.pdf",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: file,
      })
    );
  });

  it("uploadAttachment URL-encodes filename with spaces", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({}) });
    const file = new File(["x"], "my file.txt", { type: "text/plain" });
    await api.uploadAttachment("card-1", file);
    expect(fn).toHaveBeenCalledWith(
      "/api/cards/card-1/attachments?filename=my%20file.txt",
      expect.anything()
    );
  });

  it("uploadAttachment falls back to application/octet-stream when file.type is empty", async () => {
    const fn = mockFetch({ status: 201, json: () => Promise.resolve({}) });
    const file = new File(["x"], "raw.bin", { type: "" });
    await api.uploadAttachment("card-1", file);
    expect(fn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: { "Content-Type": "application/octet-stream" },
      })
    );
  });

  it("uploadAttachment throws on non-ok response with error message", async () => {
    mockFetch({
      ok: false,
      status: 413,
      statusText: "Payload Too Large",
      json: () => Promise.resolve({ error: "File too large (max 50 MB)" }),
    });
    const file = new File(["big"], "big.bin", { type: "application/octet-stream" });
    await expect(api.uploadAttachment("card-1", file)).rejects.toThrow("File too large");
  });

  it("uploadAttachment falls back to statusText when error JSON fails", async () => {
    mockFetch({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
      json: () => Promise.reject(new Error("nope")),
    });
    const file = new File(["x"], "f.txt", { type: "text/plain" });
    await expect(api.uploadAttachment("card-1", file)).rejects.toThrow("Internal Server Error");
  });
});

describe("network and error classification", () => {
  it("classifies fetch rejection as network ApiError and marks server unreachable", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    let caught: unknown;
    try {
      await api.getBoard("b1");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(0);
    expect((caught as ApiError).network).toBe(true);
    expect((caught as ApiError).message).toBe(NETWORK_ERROR_MESSAGE);
    expect(isNetworkError(caught)).toBe(true);
    expect(isNotFoundError(caught)).toBe(false);
    expect(serverUnreachable()).toBe(true);
  });

  it("classifies 404 as not-found and not a network error", async () => {
    mockFetch({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: () => Promise.resolve({ error: "Board not found" }),
    });
    let caught: unknown;
    try {
      await api.getBoard("missing");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).network).toBe(false);
    expect(isNotFoundError(caught)).toBe(true);
    expect(isNetworkError(caught)).toBe(false);
    expect(serverUnreachable()).toBe(false);
  });

  it("classifies 502, 503, 504 as network errors", async () => {
    for (const status of [502, 503, 504]) {
      resetNetworkState();
      mockFetch({
        ok: false,
        status,
        statusText: "Gateway Error",
        json: () => Promise.reject(new Error("html body")),
      });
      let caught: unknown;
      try {
        await api.listBoards();
      } catch (e) {
        caught = e;
      }
      expect(isNetworkError(caught)).toBe(true);
      expect(serverUnreachable()).toBe(true);
    }
  });

  it("clears serverUnreachable and fires onReconnect on subsequent success", async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError("NetworkError"));
    await expect(api.listBoards()).rejects.toThrow(NETWORK_ERROR_MESSAGE);
    expect(serverUnreachable()).toBe(true);

    reportActionError(new ApiError(NETWORK_ERROR_MESSAGE, 0, { network: true }), "Could not save");
    expect(actionError()).toBe(`Could not save: ${NETWORK_ERROR_MESSAGE}`);

    const reconnected = vi.fn();
    const unsub = onReconnect(reconnected);
    mockFetch({ json: () => Promise.resolve([]) });
    await api.listBoards();

    expect(serverUnreachable()).toBe(false);
    expect(actionError()).toBeNull();
    expect(reconnected).toHaveBeenCalledTimes(1);
    unsub();
  });

  it("formats errors cleanly with errorMessage and clearActionError", () => {
    expect(errorMessage(new TypeError("Failed to fetch"))).toBe(NETWORK_ERROR_MESSAGE);
    expect(errorMessage(new Error("Validation failed"))).toBe("Validation failed");
    expect(errorMessage("raw", "Fallback")).toBe("Fallback");

    reportActionError(new Error("Validation failed"), "Save failed");
    expect(actionError()).toBe("Save failed: Validation failed");
    expect(serverUnreachable()).toBe(false);
    clearActionError();
    expect(actionError()).toBeNull();
  });

  it("ignores stale responses from requests started before a newer network failure", async () => {
    let resolveStale!: (r: Partial<Response>) => void;
    const stalePromise = new Promise<Partial<Response>>((r) => {
      resolveStale = r;
    });
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(stalePromise)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve([]) });
    globalThis.fetch = fetchMock;

    const staleReq = api.listBoards();
    await expect(api.createCard("list-1", "Offline")).rejects.toThrow(NETWORK_ERROR_MESSAGE);
    reportActionError(new ApiError(NETWORK_ERROR_MESSAGE, 0, { network: true }), "Could not add card");
    expect(serverUnreachable()).toBe(true);

    resolveStale({ ok: true, status: 200, json: () => Promise.resolve([]) });
    await staleReq;

    expect(serverUnreachable()).toBe(true);
    expect(actionError()).toBe(`Could not add card: ${NETWORK_ERROR_MESSAGE}`);

    await api.listBoards();
    expect(serverUnreachable()).toBe(false);
    expect(actionError()).toBeNull();
  });
});
