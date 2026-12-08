/// Link helpers: URL allow-list, locating the whole link around the selection,
/// and the edit dialog (used by the toolbar, Cmd/Ctrl+click, right-click and
/// the Accel+K menu).

import { EditorState, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Mark as PmMark, MarkType } from "prosemirror-model";
import { modalDialog } from "../shared/modalDialog";
import { dialogKeys } from "../shared/dialogKeys";
import { el } from "./editorDom";
import { markExtent } from "./pmHelpers";
import schemaSpec from "./schema.json";

const ALLOWED_LINK_PROTOCOLS: readonly string[] = schemaSpec.allowedLinkProtocols;

export function isValidLinkHref(href: string): boolean {
  if (!href || /\s/.test(href)) return false;
  const okPrefix = ALLOWED_LINK_PROTOCOLS.some((p) => {
    const prefix = p === "http:" || p === "https:" ? `${p}//` : p;
    return href.length > prefix.length && href.slice(0, prefix.length).toLowerCase() === prefix;
  });
  if (!okPrefix) return false;
  try {
    const url = new URL(href);
    return ALLOWED_LINK_PROTOCOLS.includes(url.protocol);
  } catch {
    return false;
  }
}

/// Returns a normalized safe href, or null if the URL is relative or uses a
/// disallowed scheme (e.g. javascript:, data:). The URL constructor strips
/// surrounding whitespace and lowercases the protocol, so obfuscated schemes
/// like " JaVaScRiPt:" are caught too.
export function sanitizeLinkHref(raw: string): string | null {
  const candidate = /^www\./i.test(raw) ? `https://${raw}` : raw;
  return isValidLinkHref(candidate) ? candidate : null;
}

/// Finds the contiguous range of `markType` (a link) surrounding document
/// position `pos`, plus the mark itself, or null if `pos` isn't inside one.
/// Used to turn a click on a link into a full-link selection for editing.
export function linkRangeAt(
  state: EditorState,
  pos: number,
  markType: MarkType,
): { mark: PmMark; from: number; to: number } | null {
  const $pos = state.doc.resolve(pos);
  const mark =
    markType.isInSet($pos.marks()) ||
    ($pos.nodeBefore && markType.isInSet($pos.nodeBefore.marks)) ||
    ($pos.nodeAfter && markType.isInSet($pos.nodeAfter.marks)) ||
    null;
  return mark ? { mark, ...markExtent($pos, mark) } : null;
}

export interface LinkDialogOptions {
  prefillUrl: string;
  /// Apply a (sanitized) href — caller dispatches the mark change.
  apply: (href: string) => void;
  /// When set, the dialog shows a "Remove link" button wired to this.
  remove?: () => void;
}

export function showLinkDialog(view: EditorView, opts: LinkDialogOptions) {
  const overlay = el("dialog", "link-dialog-overlay");
  const dialog = el("div", "link-dialog");
  const label = el("label", "link-dialog-label", "URL");

  const input = el("input", "link-dialog-input");
  input.type = "text";
  input.placeholder = "https://…";
  input.value = opts.prefillUrl;

  const errorMsg = el("div", "link-dialog-error", "Only http, https and mailto links are allowed.");
  errorMsg.style.display = "none";

  const actions = el("div", "link-dialog-actions");
  const saveBtn = el("button", "btn btn-primary btn-sm", "Apply");
  const cancelBtn = el("button", "btn btn-cancel btn-sm", "Cancel");
  // Remove sits on the left (margin-auto pushes Apply/Cancel right) so the
  // destructive action is visually separated from the confirm pair.
  const removeBtn = opts.remove ? el("button", "btn btn-cancel btn-sm link-dialog-remove", "Remove link") : null;
  if (removeBtn) actions.appendChild(removeBtn);
  actions.append(saveBtn, cancelBtn);
  dialog.append(label, input, errorMsg, actions);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);

  const releaseModal = modalDialog(overlay);
  const close = () => {
    releaseKeys();
    releaseModal();
    overlay.remove();
  };
  const closeWith = (action?: () => void) => {
    close();
    action?.();
    view.focus();
  };
  // Keys are the dialog's: Escape must not also close the card modal.
  const escapeCloses = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    closeWith();
  };
  const releaseKeys = dialogKeys(escapeCloses);

  requestAnimationFrame(() => {
    input.focus();
    if (opts.prefillUrl) input.select();
  });

  const submit = () => {
    const raw = input.value.trim();
    if (!raw) return;
    const href = sanitizeLinkHref(raw);
    if (!href) {
      errorMsg.style.display = "";
      return;
    }
    closeWith(() => opts.apply(href));
  };

  saveBtn.addEventListener("click", submit);
  cancelBtn.addEventListener("click", () => closeWith());
  removeBtn?.addEventListener("click", () => closeWith(opts.remove));
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeWith();
  });
  input.addEventListener("input", () => {
    errorMsg.style.display = "none";
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      submit();
    }
    escapeCloses(e);
  });
}

export interface LinkTarget {
  from: number;
  to: number;
  /// The existing link, or null when the selection has none yet.
  mark: PmMark | null;
}

/// What a link edit applies to: the whole link when the cursor is inside one
/// or the selection touches one (extended to cover the selection too); a plain
/// non-empty selection (to add a link); otherwise null.
export function linkTarget(state: EditorState, markType: MarkType): LinkTarget | null {
  const { from, to, empty } = state.selection;
  if (empty) return linkRangeAt(state, from, markType);
  let hit = -1;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (hit < 0 && node.isText && markType.isInSet(node.marks)) hit = pos;
    return hit < 0;
  });
  if (hit < 0) return { from, to, mark: null };
  const r = linkRangeAt(state, Math.min(Math.max(hit, from), to), markType);
  if (!r) return { from, to, mark: null };
  return { from: Math.min(from, r.from), to: Math.max(to, r.to), mark: r.mark };
}

export function removeLink(view: EditorView, markType: MarkType): boolean {
  const t = linkTarget(view.state, markType);
  if (!t?.mark) return false;
  view.dispatch(view.state.tr.removeMark(t.from, t.to, markType));
  return true;
}

/// Opens the link dialog for the link at / around the selection (editing it,
/// with "Remove link"), or for adding one to a plain selection.
export function openLinkEditor(view: EditorView, markType: MarkType): boolean {
  const t = linkTarget(view.state, markType);
  if (!t) return false;
  const { from, to, mark } = t;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
  const text = view.state.doc.textBetween(from, to, " ").trim();
  const looksLikeUrl = /^https?:\/\//.test(text) || /^www\./.test(text);
  showLinkDialog(view, {
    prefillUrl: mark ? mark.attrs.href : looksLikeUrl ? text : "",
    apply: (href) =>
      view.dispatch(
        view.state.tr.removeMark(from, to, markType).addMark(from, to, markType.create({ href })),
      ),
    remove: mark ? () => view.dispatch(view.state.tr.removeMark(from, to, markType)) : undefined,
  });
  return true;
}
