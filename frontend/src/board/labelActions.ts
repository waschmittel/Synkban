import { reportActionError } from "../shared/api";
import type { ConfirmHelper } from "../shared/confirm";
import { findLabel } from "./quickAdd";
import type { Label, ListWithCards } from "../shared/types";
import { reported, type BoardStore } from "./boardStore";

/// Cards (of `lists`) carrying label `labelId`.
export const countLabelled = (lists: ListWithCards[], labelId: string) =>
  lists.reduce((n, l) => n + l.cards.filter((c) => c.label_ids.includes(labelId)).length, 0);

/// Confirmation for renaming label `from` to `name`, the name of `into`.
export function mergeLabelsMessage(from: Label, into: Label, name: string, cardCount: number) {
  const strip = (s: string) => s.replace(/\*+/g, "");
  const cards = cardCount === 1 ? "1 card" : `${cardCount} cards`;
  return `Merge “${strip(from.name)}” into “${strip(into.name)}”? “${strip(from.name)}” is deleted and its ${cards} (and archived ones) get “${strip(name)}” instead. This can't be undone.`;
}

/// The label drawer's writes.
export function createLabelActions(o: {
  store: Pick<BoardStore, "createLabel" | "updateLabel" | "deleteLabel" | "reorderLabels">;
  labels: () => Label[];
  lists: () => ListWithCards[];
  confirm: ConfirmHelper;
}) {
  const create = async (name: string) => {
    try {
      return await o.store.createLabel(name);
    } catch (err) {
      reportActionError(err, "Could not create label");
      throw err;
    }
  };

  const reorder = async (ids: string[]) => {
    try {
      await o.store.reorderLabels(ids);
    } catch (err) {
      reportActionError(err, "Could not reorder labels");
      throw err;
    }
  };

  /// Renaming onto another label's name (case, spaces, dashes aside) merges
  /// the two, after asking: the server relabels every card (ADR-0014).
  const rename = async (labelId: string, name: string) => {
    const labels = o.labels();
    const from = labels.find((l) => l.id === labelId);
    const into = findLabel(labels.filter((l) => l.id !== labelId), name);
    if (from && into) {
      const ok = await o.confirm.ask({
        message: mergeLabelsMessage(from, into, name, countLabelled(o.lists(), labelId)),
        confirmLabel: "Merge labels",
        danger: true,
      });
      if (!ok) return;
    }
    // The server merges only with the flag (409 for a clash we didn't see).
    await reported(() => o.store.updateLabel(labelId, { name, merge: !!(from && into) }), "Rename failed");
  };

  return {
    create,
    reorder,
    rename,
    changeColor: (labelId: string, color: string) =>
      reported(() => o.store.updateLabel(labelId, { color }), "Color change failed"),
    remove: (labelId: string) => reported(() => o.store.deleteLabel(labelId), "Could not delete label"),
  };
}
