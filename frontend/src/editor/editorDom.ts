/// Tiny DOM builders for the description editor's toolbar, popups and node views.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/// A `type="button"` button, so it never submits an enclosing form.
export function button(className: string, text?: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  if (className) btn.className = className;
  if (text !== undefined) btn.textContent = text;
  return btn;
}

/// Pressing `target` keeps focus, caret and selection in the editor (and the
/// touch keyboard open).
export function keepEditorFocus(target: HTMLElement): void {
  target.addEventListener("mousedown", (e) => e.preventDefault());
}
