/// `list` with the item at `from` moved to `to`.
export function moveTo<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/// `list` with item `id` moved before `beforeId` (to the end when null or
/// unknown); null when `id` is unknown or nothing would change.
export function moveBefore<T extends { id: string }>(list: readonly T[], id: string, beforeId: string | null): T[] | null {
  const moved = list.find((b) => b.id === id);
  if (!moved) return null;
  const next = list.filter((b) => b.id !== id);
  const at = beforeId ? next.findIndex((b) => b.id === beforeId) : -1;
  next.splice(at < 0 ? next.length : at, 0, moved);
  return next.every((b, i) => b.id === list[i].id) ? null : next;
}
