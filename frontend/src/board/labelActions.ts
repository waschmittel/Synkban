import { api, reportActionError } from "../shared/api";
import type { ConfirmHelper } from "../shared/confirm";
import { findLabel } from "./quickAdd";
import type { Label, ListWithCards } from "../shared/types";
import { boardWrites } from "./boardWrites";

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
  boardId: () => string;
  labels: () => Label[];
  lists: () => ListWithCards[];
  refetch: () => unknown;
  confirm: ConfirmHelper;
}) {
  const { write } = boardWrites(o.refetch);

  const create = async (name: string) => {
    try {
      const label = await api.createLabel(o.boardId(), name);
      o.refetch();
      return label;
    } catch (err) {
      reportActionError(err, "Could not create label");
      throw err;
    }
  };

  const reorder = async (ids: string[]) => {
    try {
      await api.reorderLabels(o.boardId(), ids);
      await o.refetch();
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
    await write(() => api.updateLabel(labelId, { name, merge: !!(from && into) }), "Rename failed");
  };

  return {
    create,
    reorder,
    rename,
    changeColor: (labelId: string, color: string) =>
      write(() => api.updateLabel(labelId, { color }), "Color change failed"),
    remove: (labelId: string) => write(() => api.deleteLabel(labelId), "Could not delete label"),
  };
}
