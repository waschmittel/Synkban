interface Props {
  class: string;
  value: string;
  size?: number;
  /// Enter (`byEnter`) or blur.
  onCommit: (value: string, byEnter: boolean) => void;
  onCancel: () => void;
}

/// Inline title rename (lists, Notes tabs): focused and selected on mount,
/// Enter commits, Esc cancels, blur commits.
export default function RenameInput(props: Props) {
  // Enter/Esc settle a rename; the blur from the input unmounting mustn't commit again.
  let settled = false;
  return (
    <input
      ref={(el) => requestAnimationFrame(() => { el.focus(); el.select(); })}
      class={props.class}
      type="text"
      value={props.value}
      size={props.size}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          settled = true;
          props.onCommit(e.currentTarget.value, true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          settled = true;
          props.onCancel();
        }
      }}
      onBlur={(e) => !settled && props.onCommit(e.currentTarget.value, false)}
    />
  );
}
