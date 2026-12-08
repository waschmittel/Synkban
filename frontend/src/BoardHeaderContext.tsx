import { createContext, createSignal, useContext } from "solid-js";
import type { JSX, ParentProps } from "solid-js";

export interface BoardHeaderControls {
  left: () => JSX.Element;
  right: () => JSX.Element;
}

/// What the header's own buttons and inputs call on the page shown.
export interface HeaderActions {
  toggleHelp: () => void;
  /// Board: the inline title rename was committed (Enter or blur).
  commitRename?: () => void;
}

interface BoardHeaderContextValue {
  isOnBoard: () => boolean;
  setIsOnBoard: (v: boolean) => void;
  title: () => string;
  setTitle: (t: string) => void;
  renaming: () => boolean;
  setRenaming: (v: boolean) => void;
  renameValue: () => string;
  setRenameValue: (v: string) => void;
  controls: () => BoardHeaderControls | null;
  setControls: (c: BoardHeaderControls | null) => void;
  /// A page registers its actions while mounted; returns the unregister.
  registerActions: (a: HeaderActions) => () => void;
  toggleHelp: () => void;
  commitRename: () => void;
}

const BoardHeaderContext = createContext<BoardHeaderContextValue>();

export function BoardHeaderProvider(props: ParentProps) {
  const [isOnBoard, setIsOnBoard] = createSignal(false);
  const [title, setTitle] = createSignal("");
  const [renaming, setRenaming] = createSignal(false);
  const [renameValue, setRenameValue] = createSignal("");
  const [controls, setControls] = createSignal<BoardHeaderControls | null>(null);
  // Not a signal: read only when the header acts. Unregistering clears only
  // its own entry, so the next page's (mounted before this one's cleanup) stays.
  let actions: HeaderActions | null = null;
  const registerActions = (a: HeaderActions) => {
    actions = a;
    return () => {
      if (actions === a) actions = null;
    };
  };

  return (
    <BoardHeaderContext.Provider
      value={{
        isOnBoard,
        setIsOnBoard,
        title,
        setTitle,
        renaming,
        setRenaming,
        renameValue,
        setRenameValue,
        controls,
        setControls,
        registerActions,
        toggleHelp: () => actions?.toggleHelp(),
        commitRename: () => actions?.commitRename?.(),
      }}
    >
      {props.children}
    </BoardHeaderContext.Provider>
  );
}

export const useBoardHeader = () => useContext(BoardHeaderContext)!;
