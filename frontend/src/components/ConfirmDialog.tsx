/// Centered confirmation dialog with Confirm/Cancel buttons.
/// Confirm button auto-focuses; Enter activates the focused button and
/// Escape cancels. Used for archive-card and delete-list flows.
/// Enter/Escape are owned via dialogKeys so they work even before the
/// auto-focus lands (next animation frame).

import { onCleanup } from "solid-js";
import { modalDialog } from "../shared/modalDialog";
import { dialogKeys } from "../shared/dialogKeys";
import { tip } from "../shared/platform";

interface Props {
  message: string;
  confirmLabel: string;
  /// Destructive: red confirm button, Cancel focused (Enter doesn't confirm).
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog(props: Props) {
  onCleanup(
    dialogKeys((e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        props.onCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const active = document.activeElement as HTMLElement | null;
        if (active?.tagName === "BUTTON" && active.closest(".unsaved-dialog")) {
          active.click();
        } else {
          props.onConfirm();
        }
      }
    })
  );

  return (
    <dialog
      class="dialog-overlay unsaved-overlay archive-overlay"
      ref={(el) => onCleanup(modalDialog(el))}
      onClick={(e) => { if (e.target === e.currentTarget) props.onCancel(); }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div class="dialog-surface unsaved-dialog">
        <p>{props.message}</p>
        <div class="unsaved-dialog-actions">
          <button
            ref={(el) => !props.danger && requestAnimationFrame(() => el.focus())}
            class="btn"
            classList={{ "btn-primary": !props.danger, "btn-danger": props.danger }}
            onClick={props.onConfirm}
          >
            {props.confirmLabel}
          </button>
          <button
            ref={(el) => props.danger && requestAnimationFrame(() => el.focus())}
            class="btn btn-cancel"
            onClick={props.onCancel}
            title={tip("Cancel", "Esc")}
          >
            Cancel
          </button>
        </div>
      </div>
    </dialog>
  );
}
