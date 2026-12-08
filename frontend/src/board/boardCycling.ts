import { batch, createEffect, createResource, createSignal, untrack } from "solid-js";
import { api } from "../shared/api";
import { keepOnNetworkError } from "../shared/networkTolerant";
import type { Board } from "../shared/types";

/// Index `steps` away from `from` in a ring of `length` (wraps both ways).
export const ringIndex = (from: number, steps: number, length: number) =>
  (((from + steps) % length) + length) % length;

/// All active boards in Home-screen order (position ASC) — drives the bottom
/// dock and `,`/`.` board cycling (wraps).
export function createBoardCycling(currentId: () => string, open: (boardId: string) => void) {
  const [boards, { refetch }] = createResource<Board[]>(keepOnNetworkError(() => api.listBoards()));
  const list = () => (boards.error ? [] : boards() ?? []);

  // Steps requested before the list is (re)loaded run once it is: a quick '.'
  // right after opening a board must not be dropped. A failed load drops them.
  const [pending, setPending] = createSignal(0);
  const cycle = (dir: 1 | -1) =>
    batch(() => {
      if (boards.error) refetch();
      setPending((n) => n + dir);
    });
  createEffect(() => {
    const steps = pending();
    if (!steps || boards.loading) return;
    setPending(0);
    const all = untrack(list);
    if (all.length < 2) return;
    const idx = all.findIndex((b) => b.id === untrack(currentId));
    if (idx >= 0) open(all[ringIndex(idx, steps, all.length)].id);
  });

  return { all: boards, refetch, list, cycle };
}
