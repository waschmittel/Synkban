/// ProseMirror editor setup for card descriptions: the schema with JSON
/// (de)serialization, plugins and keymaps, paste and click handling, and the
/// image node view. The menu bar lives in `editorToolbar.ts`.

import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView, type NodeViewConstructor } from "prosemirror-view";
import { GapCursor } from "prosemirror-gapcursor";
import {
  DOMParser as PmDOMParser,
  DOMSerializer,
  Node as PmNode,
  type Slice,
} from "prosemirror-model";
import { sinkListItem, liftListItem } from "prosemirror-schema-list";
import { enclosingList, toBulletList, toOrderedList } from "./lists";
import { exampleSetup } from "prosemirror-example-setup";
import { keymap } from "prosemirror-keymap";
import { autolinkInputRules, handleAutolinkPaste } from "./autolink";
import { iconCodeInputRules } from "./iconCodes";
import { blockEscapeKeymap, gapPosAtY, inListItem } from "./blockEscape";
import { createFootnoteDefView, createFootnoteRefView, footnotePlugins } from "./footnotes";
import { createLuaBlockView, luaPlugins } from "./lua/luaBlock";
import { createAlertView } from "./alerts";
import { tablePlugins } from "./tables";
import { tableBarPlugin } from "./tableBar";
import { schema, validateDescription } from "./schema";
import { api } from "../shared/api";
import { pastedImageFiles } from "./pasteImages";
import { resolvePastedImages } from "./pastedRefs";
import { insertImage, registerHooks, removeImages, type EditorHooks } from "./imagePicker";
import { openEditorMenu } from "./editorMenu";
import { toolbarContent } from "./editorToolbar";
import { linkRangeAt, openLinkEditor, sanitizeLinkHref } from "./links";
import { isMac } from "../shared/platform";
import { editorSearchPlugin } from "./editorSearch";

export { schema, validateDescription, insertImage, removeImages, sanitizeLinkHref };
export type { EditorHooks };

/// Opens an external link in a new tab. In a normal browser this is a new tab;
/// in the Electron shell window.open routes through setWindowOpenHandler →
/// shell.openExternal (OS default browser); in an installed PWA the OS browser
/// handles it. `noopener` severs the opener reference for security.
export function openExternalLink(href: string) {
  const safe = sanitizeLinkHref(href);
  if (safe) window.open(safe, "_blank", "noopener,noreferrer");
}

export function docFromDescription(description: string): PmNode {
  if (!description) {
    return schema.node("doc", null, [schema.node("paragraph")]);
  }
  try {
    return validateDescription(description)!;
  } catch {
    const el = document.createElement("div");
    el.textContent = description;
    return PmDOMParser.fromSchema(schema).parse(el);
  }
}

export function isDocEmpty(doc: PmNode): boolean {
  return (
    doc.childCount === 0 ||
    (doc.childCount === 1 && doc.firstChild!.isTextblock && doc.firstChild!.content.size === 0)
  );
}

/// Copies carry the source card (`data-att="<card>/<attachment>"`) so a paste
/// into another card can copy the attachment too (`resolvePastedImages`).
const clipboardSerializer = (cardId: string) =>
  new DOMSerializer(
    {
      ...DOMSerializer.nodesFromSchema(schema),
      image: (node) => ["img", { "data-att": `${cardId}/${node.attrs.att}`, alt: node.attrs.alt }],
    },
    DOMSerializer.marksFromSchema(schema),
  );

/// Stands in for an image whose attachment is gone (broken data, manual edit).
const MISSING_IMAGE =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="40"><rect x=".5" y=".5" width="95" height="39" rx="4" fill="#f3f4f6" stroke="#9ca3af" stroke-dasharray="4"/><text x="48" y="24" font-family="sans-serif" font-size="11" fill="#6b7280" text-anchor="middle">image missing</text></svg>',
  );

function imageView(hooks: EditorHooks): NodeViewConstructor {
  return (node) => {
    const img = document.createElement("img");
    img.className = "editor-image";
    img.alt = node.attrs.alt;
    img.title = node.attrs.alt;
    img.src = api.getAttachmentThumbUrl(hooks.cardId, node.attrs.att);
    // No thumbnail (GIF…): try the original once; then show that it is gone.
    const showMissing = () => {
      img.classList.add("editor-image--missing");
      img.title = `${node.attrs.alt} (attachment missing)`;
      img.src = MISSING_IMAGE;
    };
    const tryOriginal = () => {
      img.addEventListener("error", showMissing, { once: true });
      img.src = api.getAttachmentUrl(hooks.cardId, node.attrs.att);
    };
    img.addEventListener("error", tryOriginal, { once: true });
    return { dom: img };
  };
}

const listItem = schema.nodes.list_item;

const listKeymap = keymap({
  // In a list Tab/Shift+Tab always belong to the editor: an item that can't
  // move (the first one has nothing to nest under) is a no-op, not a focus
  // jump out of the description. Outside lists, tables and code blocks Tab moves on.
  "Tab": (state, dispatch) => inListItem(state) && (sinkListItem(listItem)(state, dispatch), true),
  "Shift-Tab": (state, dispatch) => inListItem(state) && (liftListItem(listItem)(state, dispatch), true),
  // Override exampleSetup's wrapInList chords so they convert the enclosing
  // list instead of nesting, and stay a no-op when already that list type.
  "Shift-Ctrl-8": (state, dispatch) =>
    enclosingList(state)?.node.type === schema.nodes.bullet_list ? true : toBulletList(state, dispatch),
  "Shift-Ctrl-9": (state, dispatch) =>
    enclosingList(state)?.node.type === schema.nodes.ordered_list ? true : toOrderedList(state, dispatch),
});

const editorMenuKeymap = keymap({
  // Opens the context menu (link, text style, table).
  "Mod-k": (_state, _dispatch, view) => {
    if (!view) return false;
    openEditorMenu(view);
    return true;
  },
  // Escape belongs to the card (close the modal, leave the Notes pane), not
  // to the base keymap's "select parent node": that selection outlived the
  // Escape and the next keystroke replaced the whole block.
  "Escape": () => true,
});

const autolinkPaste = handleAutolinkPaste(schema);

function pasteHandler(hooks: EditorHooks) {
  return (view: EditorView, event: ClipboardEvent, slice: Slice): boolean => {
    // Image without text (screenshot, "copy image"): attach + reference here.
    const files = pastedImageFiles(event.clipboardData);
    if (files.length) {
      hooks.onPasteImages(files);
      return true;
    }
    // Pasted references must point at this card's attachments: copy the
    // attachments of other cards over, drop the ones that don't exist.
    let hasImage = false;
    slice.content.descendants((n) => void (hasImage ||= n.type === schema.nodes.image));
    if (hasImage) {
      resolvePastedImages(slice, hooks.cardId, new Set(hooks.attachments().map((a) => a.id)), async (from, id) =>
        (await hooks.copyAttachment(from, id))?.id,
      ).then((resolved) => view.dispatch(view.state.tr.replaceSelection(resolved).scrollIntoView()));
      return true;
    }
    return autolinkPaste(view, event);
  };
}

const linkType = schema.marks.link;

/// Plain click on a link opens it (the common case). Cmd/Ctrl+click instead
/// opens an edit dialog (change the URL or remove the link) — placing the
/// cursor for text editing also works by clicking just outside the link or
/// arrowing in.
function handleLinkClick(view: EditorView, pos: number, event: MouseEvent): boolean {
  const anchor = (event.target as HTMLElement | null)?.closest?.("a");
  // Only the primary button acts on a link: ProseMirror also reports the
  // mouseup of a right-click here, which must leave opening to the menu.
  if (!anchor || event.button !== 0) return false;

  // Accel+click edits. On macOS Ctrl+click is a right-click (context menu).
  if (isMac ? event.metaKey : event.ctrlKey) {
    const range = linkRangeAt(view.state, pos, linkType);
    if (!range) return false;
    event.preventDefault();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.from, range.to)));
    return openLinkEditor(view, linkType);
  }

  const href = anchor.getAttribute("href");
  if (href) {
    event.preventDefault();
    openExternalLink(href);
    return true;
  }
  return false;
}

/// Clicking the editor padding above, between or below non-paragraph blocks
/// places a gap cursor there instead of snapping back inside.
function placeGapCursorOnPaddingClick(view: EditorView, event: MouseEvent): boolean {
  const plain = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
  if (!plain || event.target !== view.dom) return false;
  const gap = gapPosAtY(view, event.clientY);
  if (gap === null) return false;
  event.preventDefault();
  view.focus();
  view.dispatch(view.state.tr.setSelection(new GapCursor(view.state.doc.resolve(gap))));
  return true;
}

/// Right-click = Accel+K at the pointer. The caret moves there first (like a
/// native right-click) unless it lands inside the selection.
function openMenuAtPointer(view: EditorView, event: MouseEvent): boolean {
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!hit) return false;
  event.preventDefault();
  const { from, to, empty } = view.state.selection;
  if (empty || hit.pos < from || hit.pos > to) {
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))));
  }
  view.focus();
  openEditorMenu(view, { at: { x: event.clientX, y: event.clientY } });
  return true;
}

/// Creates an `EditorView` bound to `target`. Transactions go through
/// `onChange` (called with the new doc — used to mark the form dirty).
export function createCardEditor(
  target: HTMLElement,
  initialDoc: PmNode,
  onChange: (doc: PmNode) => void,
  hooks: EditorHooks,
): EditorView {
  const state = EditorState.create({
    doc: initialDoc,
    plugins: [
      editorSearchPlugin(hooks.onSearchStateChange),
      ...footnotePlugins(),
      ...luaPlugins(),
      editorMenuKeymap,
      ...tablePlugins(),
      tableBarPlugin(),
      blockEscapeKeymap,
      listKeymap,
      autolinkInputRules(schema),
      iconCodeInputRules(schema),
      ...exampleSetup({ schema, menuBar: true, menuContent: toolbarContent(hooks) }),
    ],
  });

  const view: EditorView = new EditorView(target, {
    state,
    dispatchTransaction(tr) {
      const newState = view.state.apply(tr);
      view.updateState(newState);
      if (tr.docChanged) onChange(newState.doc);
    },
    clipboardSerializer: clipboardSerializer(hooks.cardId),
    handlePaste: pasteHandler(hooks),
    nodeViews: {
      alert: createAlertView,
      lua_block: createLuaBlockView,
      footnote_ref: createFootnoteRefView,
      footnote_def: createFootnoteDefView,
      image: imageView(hooks),
    },
    handleClickOn(_view, _pos, node, _nodePos, event, direct) {
      if (direct && node.type === schema.nodes.image && event.button === 0) {
        if (!(event.target as HTMLElement).classList.contains("editor-image--missing")) {
          hooks.onImageClick(node.attrs.att);
        }
      }
      return false; // still selects the node
    },
    handleClick: handleLinkClick,
    handleDOMEvents: {
      mousedown: placeGapCursorOnPaddingClick,
      contextmenu: openMenuAtPointer,
    },
    attributes: { class: "prosemirror-editor" },
  });
  registerHooks(view, hooks);
  return view;
}
