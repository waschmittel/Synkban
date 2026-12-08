// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemo, createRoot, createSignal } from "solid-js";
import { api, triggerReconnect } from "../shared/api";
import { createCardDraft, DRAFT_DELAY_MS } from "./cardDraft";
import type { DraftContent } from "../shared/types";

const content = (title: string): DraftContent => ({ title, description: "", labels: "", due: "", checklist: "[]" });

function mount(opts: { boardId?: string; restored?: boolean } = {}) {
  return createRoot((dispose) => {
    const base = content("a");
    const [title, setTitle] = createSignal("a");
    const current = () => content(title());
    const dirty = createMemo(() => title() !== base.title);
    createCardDraft({ cardId: "c", boardId: "boardId" in opts ? opts.boardId : "b", base: () => base, current, dirty, restored: !!opts.restored });
    return { setTitle, dispose };
  });
}

describe("createCardDraft", () => {
  let save: ReturnType<typeof vi.spyOn>;
  let del: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    save = vi.spyOn(api, "saveDraft").mockResolvedValue(undefined);
    del = vi.spyOn(api, "deleteDraft").mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("stores the dirty card once the edits pause", async () => {
    const m = mount();
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(save).not.toHaveBeenCalled();
    m.setTitle("ab");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS - 1);
    m.setTitle("abc");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toMatchObject({ card_id: "c", board_id: "b", base: content("a"), draft: content("abc") });
    m.dispose();
  });

  it("drops a stored draft once clean again, and on close", async () => {
    const m = mount();
    m.setTitle("ab");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    m.setTitle("a");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(del).toHaveBeenCalledTimes(1);
    m.setTitle("ab");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    m.dispose();
    expect(del).toHaveBeenCalledTimes(2);
  });

  it("drops a restored draft on a clean close without having stored it", () => {
    mount({ restored: true }).dispose();
    expect(del).toHaveBeenCalledWith("c");
    mount().dispose();
    expect(del).toHaveBeenCalledTimes(1);
  });

  it("sends the pending draft with keepalive on pagehide", () => {
    const m = mount();
    m.setTitle("ab");
    window.dispatchEvent(new Event("pagehide"));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ draft: content("ab") }), true);
    m.dispose();
  });

  it("re-sends a dirty draft on reconnect, but not after close", async () => {
    const m = mount();
    m.setTitle("ab");
    triggerReconnect();
    expect(save).toHaveBeenCalledTimes(1);
    m.dispose();
    triggerReconnect();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("stores nothing without a board", async () => {
    const m = mount({ boardId: undefined });
    m.setTitle("ab");
    await vi.advanceTimersByTimeAsync(DRAFT_DELAY_MS);
    expect(save).not.toHaveBeenCalled();
    m.dispose();
  });
});
