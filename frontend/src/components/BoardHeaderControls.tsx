import type { BoardMode } from "../shared/types";
import BoardColorPicker from "./BoardColorPicker";
import { tip } from "../shared/platform";

/// Title bar, left of a loaded board's title: the view switch and the filter.
export function BoardViewControls(props: {
  notes: boolean;
  filterActive: boolean;
  onSwitchMode: (mode: BoardMode) => void;
  onToggleFilter: () => void;
}) {
  return (
    <>
      <div class="board-mode-switch" role="group" aria-label="View">
        <button
          class="board-mode-btn"
          classList={{ "board-mode-btn--active": !props.notes }}
          aria-pressed={!props.notes}
          onClick={() => props.onSwitchMode("kanban")}
          title={tip("Board view", "V")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="4" width="5" height="16" rx="1" />
            <rect x="10" y="4" width="5" height="11" rx="1" />
            <rect x="17" y="4" width="4" height="7" rx="1" />
          </svg>
          <span class="header-btn-text">Board</span>
        </button>
        <button
          class="board-mode-btn"
          classList={{ "board-mode-btn--active": props.notes }}
          aria-pressed={props.notes}
          onClick={() => props.onSwitchMode("notes")}
          title={tip("Notes view", "V")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <line x1="9" y1="4" x2="9" y2="20" />
            <line x1="12" y1="9" x2="18" y2="9" />
            <line x1="12" y1="13" x2="18" y2="13" />
          </svg>
          <span class="header-btn-text">Notes</span>
        </button>
      </div>
      <button
        class="header-btn board-filter-btn"
        classList={{ "header-btn--active": props.filterActive }}
        onClick={() => props.onToggleFilter()}
        title={tip("Filter cards", "F")}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
        </svg>
        <span class="header-btn-text">Filter</span>
      </button>
    </>
  );
}

/// Title bar, right of a loaded board's title: archived cards and the board colour.
export function BoardToolControls(props: {
  color: string | undefined;
  colorPickerOpen: boolean;
  onOpenArchive: () => void;
  onToggleColorPicker: () => void;
  onSelectColor: (color: string | null) => void;
  onPreviewColor: (color: string) => void;
}) {
  return (
    <>
      <button
        class="header-btn header-btn--icon board-archive-btn"
        onClick={() => props.onOpenArchive()}
        title={tip("View archived cards", "A")}
        aria-label="View archived cards"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="21 8 21 21 3 21 3 8" />
          <rect x="1" y="3" width="22" height="5" />
          <line x1="10" y1="12" x2="14" y2="12" />
        </svg>
      </button>
      <BoardColorPicker
        open={props.colorPickerOpen}
        currentColor={props.color}
        onToggle={() => props.onToggleColorPicker()}
        onSelect={props.onSelectColor}
        onPreview={props.onPreviewColor}
      />
    </>
  );
}
