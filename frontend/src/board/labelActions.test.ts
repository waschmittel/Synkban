import { describe, it, expect, vi, afterEach } from "vitest";
import { api, ApiError, actionError, clearActionError } from "../shared/api";
import type { ConfirmHelper } from "../shared/confirm";
import type { Label, ListWithCards, UpdateLabel } from "../shared/types";
import { countLabelled, createLabelActions, mergeLabelsMessage } from "./labelActions";

const label = (id: string, name: string): Label => ({ id, name, color: "#ffffff" });
const lists = [
  { id: "l1", cards: [{ label_ids: ["x"] }, { label_ids: ["x", "y"] }, { label_ids: [] }] },
  { id: "l2", cards: [{ label_ids: ["x"] }] },
] as unknown as ListWithCards[];
const labels = [label("x", "**Bug**"), label("y", "feature")];

function setup(confirmed = true) {
  const store = {
    createLabel: vi.fn((name: string) => api.createLabel("b", name)),
    updateLabel: vi.fn(async (id: string, data: UpdateLabel) => void (await api.updateLabel(id, data))),
    deleteLabel: vi.fn((id: string) => api.deleteLabel(id)),
    reorderLabels: vi.fn((ids: string[]) => api.reorderLabels("b", ids)),
  };
  const ask = vi.fn().mockResolvedValue(confirmed);
  const actions = createLabelActions({
    store,
    labels: () => labels,
    lists: () => lists,
    confirm: { ask } as unknown as ConfirmHelper,
  });
  return { actions, store, ask };
}

describe("label helpers", () => {
  it("counts cards carrying a label across lists", () => {
    expect(countLabelled(lists, "x")).toBe(3);
    expect(countLabelled(lists, "y")).toBe(1);
    expect(countLabelled(lists, "z")).toBe(0);
  });

  it("words the merge without markdown and with the card count", () => {
    expect(mergeLabelsMessage(labels[0], labels[1], "Feature", 1)).toBe(
      "Merge “Bug” into “feature”? “Bug” is deleted and its 1 card (and archived ones) get “Feature” instead. This can't be undone.",
    );
    expect(mergeLabelsMessage(labels[0], labels[1], "feature", 3)).toContain("its 3 cards");
  });
});

describe("createLabelActions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearActionError();
  });

  it("renames without asking when the name is free", async () => {
    const update = vi.spyOn(api, "updateLabel").mockResolvedValue(label("x", "Defect"));
    const { actions, ask } = setup();
    await actions.rename("x", "Defect");
    expect(ask).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledExactlyOnceWith("x", { name: "Defect", merge: false });
  });

  it("merges onto another label's name only after confirming", async () => {
    const update = vi.spyOn(api, "updateLabel").mockResolvedValue(label("y", "feature"));
    const declined = setup(false);
    await declined.actions.rename("x", "Feature");
    expect(declined.ask).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Merge labels", danger: true }));
    expect(update).not.toHaveBeenCalled();

    const { actions } = setup(true);
    await actions.rename("x", " FEATURE ");
    expect(update).toHaveBeenCalledExactlyOnceWith("x", { name: " FEATURE ", merge: true });
  });

  it("reports failed writes instead of throwing", async () => {
    vi.spyOn(api, "deleteLabel").mockRejectedValue(new ApiError("nope", 500));
    const { actions, store } = setup();
    await expect(actions.remove("x")).resolves.toBeUndefined();
    expect(store.deleteLabel).toHaveBeenCalledWith("x");
    expect(actionError()).toContain("nope");
  });

  it("rethrows failed creates and reorders so the drawer keeps its input", async () => {
    vi.spyOn(api, "createLabel").mockRejectedValue(new ApiError("dup", 400));
    vi.spyOn(api, "reorderLabels").mockRejectedValue(new ApiError("bad", 400));
    const { actions } = setup();
    await expect(actions.create("x")).rejects.toThrow("dup");
    await expect(actions.reorder(["y", "x"])).rejects.toThrow("bad");
  });
});
