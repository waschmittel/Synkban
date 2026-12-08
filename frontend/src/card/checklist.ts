import type { ChecklistItem } from "../shared/types";
import { moveTo } from "../shared/reorder";

// Checklist is card content: edits live in CardDetail's local signal, feed the
// dirty memo, and persist as part of the card Save (UpdateCard.checklist). New
// item IDs are generated client-side; the backend stores the array as-is.

export const addItem = (items: ChecklistItem[], text: string, id: string = crypto.randomUUID()): ChecklistItem[] => [
  ...items,
  { id, text, done: false },
];

const updateItem = (items: ChecklistItem[], id: string, patch: Partial<ChecklistItem>) =>
  items.map((i) => (i.id === id ? { ...i, ...patch } : i));

export const setItemDone = (items: ChecklistItem[], id: string, done: boolean) => updateItem(items, id, { done });

export const renameItem = (items: ChecklistItem[], id: string, text: string) => updateItem(items, id, { text });

export const removeItem = (items: ChecklistItem[], id: string) => items.filter((i) => i.id !== id);

export const setAllDone = (items: ChecklistItem[], done: boolean) => items.map((i) => ({ ...i, done }));

/// Moves item `id` to `toIndex` (clamped); unknown ids leave the list as is.
export function moveItem(items: ChecklistItem[], id: string, toIndex: number): ChecklistItem[] {
  const from = items.findIndex((i) => i.id === id);
  if (from === -1) return items;
  return moveTo(items, from, Math.max(0, Math.min(toIndex, items.length - 1)));
}
