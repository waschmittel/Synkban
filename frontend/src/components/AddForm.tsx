import { createSignal, onCleanup, Show, type JSX } from "solid-js";
import { tip } from "../shared/platform";
import { handleIconCodeBackspace, handleIconCodeInput } from "../shared/iconCodes";

interface Props {
  placeholder: string;
  buttonText: string;
  onAdd: (value: string) => void | Promise<void>;
  draftKey?: string;
  /// Key that opens this form; advertised in the trigger's tooltip.
  shortcut?: string;
  /// Shown under the input while typing (quick-add tokens).
  preview?: (value: string) => JSX.Element;
  /// Rejects a submit (e.g. nothing left but tokens).
  valid?: (value: string) => boolean;
  /// Typed icon codes like `(/)` become icons (card titles, ADR-0041).
  iconCodes?: boolean;
}

// The form is re-created whenever its list is (a Notes tab switch, the other
// mode, leaving the board and coming back; board updates keep it, ADR-0039).
// The draft text and the open state outlive that in module scope, keyed by
// `draftKey`, rather than in the instance.
const drafts = new Map<string, string>();
const openForms = new Set<string>();
// Only one form is open at a time: opening one closes the others, like Escape.
// Each instance registers its `close` under its key (a re-created instance
// simply replaces the old registration).
const closers = new Map<string, () => void>();

export default function AddForm(props: Props) {
  const readDraft = () => (props.draftKey ? drafts.get(props.draftKey) ?? "" : "");
  const writeDraft = (v: string) => {
    if (!props.draftKey) return;
    if (v) drafts.set(props.draftKey, v);
    else drafts.delete(props.draftKey);
  };

  const markOpen = (open: boolean) => {
    if (!props.draftKey) return;
    if (open) openForms.add(props.draftKey);
    else openForms.delete(props.draftKey);
  };

  const [active, setActive] = createSignal(!!props.draftKey && openForms.has(props.draftKey));
  const [value, setValue] = createSignal(readDraft());
  let openedByUser = false;

  const updateValue = (v: string) => {
    setValue(v);
    writeDraft(v);
  };

  const open = () => {
    for (const [key, closeOther] of closers) {
      if (key !== props.draftKey && openForms.has(key)) closeOther();
    }
    openedByUser = true;
    setValue(readDraft());
    setActive(true);
    markOpen(true);
  };

  // Cancel keeps the draft so reopening the form restores the text.
  const close = () => {
    setActive(false);
    markOpen(false);
  };

  if (props.draftKey) {
    const key = props.draftKey;
    closers.set(key, close);
    onCleanup(() => {
      if (closers.get(key) === close) closers.delete(key);
    });
  }

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const v = value().trim();
    if (!v || props.valid?.(v) === false) return;
    updateValue("");
    close();
    try {
      await props.onAdd(v);
    } catch {
      updateValue(v);
      open();
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") close();
  };

  // Only a form the user opened takes the caret; a re-created one doesn't.
  const focusRef = (el: HTMLInputElement) => {
    if (!openedByUser) return;
    openedByUser = false;
    requestAnimationFrame(() => el.focus());
  };

  return (
    <Show
      when={active()}
      fallback={
        <button
          class="add-trigger"
          onClick={open}
          title={props.shortcut ? tip(props.buttonText, props.shortcut) : undefined}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
          </svg>
          <span>{props.buttonText}</span>
        </button>
      }
    >
      <form class="add-form" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
        <input
          ref={focusRef}
          type="text"
          placeholder={props.placeholder}
          value={value()}
          onInput={(e) => {
            if (props.iconCodes) handleIconCodeInput(e);
            updateValue(e.currentTarget.value);
          }}
          onKeyDown={(e) => props.iconCodes && handleIconCodeBackspace(e)}
        />
        {props.preview?.(value())}
        <div class="add-form-actions">
          <button type="submit" class="btn btn-primary">
            Add
          </button>
          <button type="button" class="btn btn-icon" onClick={close} title="Cancel (Esc)">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </form>
    </Show>
  );
}
