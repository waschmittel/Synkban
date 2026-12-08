import { createEffect, For } from "solid-js";
import { DEFAULT_BOARD_COLOR } from "../shared/colorContrast";
import { tip } from "../shared/platform";
import type { Board } from "../shared/types";

/// A dot per board, for switching boards.
export default function BoardDock(props: { boards: Board[]; activeId: string; onOpen: (boardId: string) => void }) {
  let nav!: HTMLElement;
  // The dock scrolls once there are more boards than fit the window, so the
  // dot for the board you're actually on has to be brought back into it.
  createEffect(() => {
    props.activeId;
    props.boards;
    nav.querySelector(".board-dock-dot--active")?.scrollIntoView({ block: "nearest", inline: "center" });
  });
  return (
    <nav ref={nav} class="board-dock" aria-label="Switch board">
      <For each={props.boards}>
        {(bd) => (
          <button
            class="board-dock-dot"
            classList={{ "board-dock-dot--active": bd.id === props.activeId }}
            style={{ "--dot-color": bd.color ?? DEFAULT_BOARD_COLOR }}
            data-board-id={bd.id}
            title={tip(bd.title, ", / .")}
            aria-label={bd.title}
            aria-current={bd.id === props.activeId ? "true" : undefined}
            onClick={() => props.onOpen(bd.id)}
          />
        )}
      </For>
    </nav>
  );
}
