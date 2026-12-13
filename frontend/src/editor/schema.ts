/// The ProseMirror schema of card descriptions (derived from `schema.json`,
/// shared with `backend/src/schema.rs`), and the text styles (block types)
/// shared by the toolbar dropdown and the Accel+K menu.

import {
  Schema,
  Mark as PmMark,
  Node as PmNode,
  type AttributeSpec,
  type Attrs,
  type MarkSpec,
  type NodeSpec,
  type NodeType,
} from "prosemirror-model";
import type { EditorState } from "prosemirror-state";
import { schema as basicSchema } from "prosemirror-schema-basic";
import { addListNodes } from "prosemirror-schema-list";
import { tableNodeSpecs } from "./tables";
import { isValidLinkHref } from "./links";
import { ICONS } from "./tableIcons";
import { isTextStyleActive, setTextStyle } from "./textStyles";
import schemaSpec from "./schema.json";

export { schemaSpec };

const ALLOWED_ALIGNMENTS: ReadonlySet<string> = new Set(schemaSpec.allowedAlignments);
const ALLOWED_HIGHLIGHT_COLORS: ReadonlySet<string> = new Set(schemaSpec.allowedHighlightColors);
const ALLOWED_ALERT_KINDS: ReadonlySet<string> = new Set(schemaSpec.allowedAlertKinds);

export type HighlightColor = (typeof schemaSpec.allowedHighlightColors)[number];
export type AlertKind = (typeof schemaSpec.allowedAlertKinds)[number];

const isString = (v: unknown): v is string => typeof v === "string";
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const inSet = (set: ReadonlySet<string>) => (v: unknown) => isString(v) && set.has(v);
/// One calculator-mode result: `{ line, value }`, `line` 1-based (ADR-0028).
export interface LuaLineValue {
  line: number;
  value: string;
}

function isLuaValue(v: unknown): v is LuaLineValue {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  const { line, value } = v as Record<string, unknown>;
  return keys.length === 2 && Number.isInteger(line) && (line as number) >= 1 && isString(value);
}

/// Parses `data-values` (pasted HTML) leniently: invalid → null.
function parseLuaValues(raw: string | null): LuaLineValue[] | null {
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) && v.every(isLuaValue) ? v : null;
  } catch {
    return null;
  }
}

const orNull = (ok: (v: unknown) => boolean) => (v: unknown) => v === null || ok(v);

/// The attribute types of `schema.json`: a check and what it expects.
const ATTR_TYPES = new Map<string, [ok: (v: unknown) => boolean, expected: string]>(Object.entries({
  number: [isFiniteNumber, "number"],
  boolean: [(v) => typeof v === "boolean", "boolean"],
  string: [isString, "string"],
  "string|null": [orNull(isString), "string or null"],
  non_empty_string: [(v) => isString(v) && v.length > 0, "non-empty string"],
  colwidth: [orNull((v) => Array.isArray(v) && v.every(isFiniteNumber)), "colwidth array or null"],
  align: [orNull(inSet(ALLOWED_ALIGNMENTS)), "valid align or null"],
  link_href: [(v) => isString(v) && isValidLinkHref(v), "valid link href"],
  highlight_color: [inSet(ALLOWED_HIGHLIGHT_COLORS), "valid highlight color"],
  alert_kind: [inSet(ALLOWED_ALERT_KINDS), "valid alert kind"],
  lua_values: [orNull((v) => Array.isArray(v) && v.every(isLuaValue)), "Lua line values or null"],
}));

function attrValidator(type: string): (value: unknown) => void {
  const known = ATTR_TYPES.get(type);
  if (!known) throw new Error(`Unknown schema attribute type: ${type}`);
  const [ok, expected] = known;
  return (v) => {
    if (!ok(v)) throw new RangeError(`Expected ${expected}`);
  };
}

interface JsonAttrSpec {
  default?: unknown;
  type: string;
}

interface JsonNodeSpec {
  content?: string;
  group?: string;
  inline?: boolean;
  marks?: string;
  code?: boolean;
  attrs?: Record<string, JsonAttrSpec>;
}

interface JsonMarkSpec {
  excludes?: string;
  attrs?: Record<string, JsonAttrSpec>;
}

function buildAttrs(raw?: Record<string, JsonAttrSpec>): Record<string, AttributeSpec> | undefined {
  if (!raw) return undefined;
  const out: Record<string, AttributeSpec> = {};
  for (const [name, spec] of Object.entries(raw)) {
    const attr: AttributeSpec = { validate: attrValidator(spec.type) };
    if ("default" in spec) attr.default = spec.default;
    out[name] = attr;
  }
  return out;
}

/// `getAttrs` copying the DOM attribute `domAttr` into node attribute `attr`;
/// elements without it (or with a value `valid` rejects) don't match.
const requiredAttr =
  (domAttr: string, attr: string, valid: (value: string) => boolean = () => true) =>
  (dom: HTMLElement) => {
    const value = dom.getAttribute(domAttr);
    return value && valid(value) ? { [attr]: value } : false;
  };

/// Inline reference to an *image attachment* of the card (`att` = attachment
/// id), not a URL — the editor renders it from the attachment endpoints
/// (ADR-0020). Only `img[data-att]` parses, so foreign images never get in.
const imageSpec: NodeSpec = {
  draggable: true,
  parseDOM: [
    {
      tag: "img[data-att]",
      getAttrs: (dom) => ({
        att: (dom as HTMLElement).getAttribute("data-att"),
        alt: (dom as HTMLElement).getAttribute("alt") ?? "",
      }),
    },
  ],
  toDOM: (node) => ["img", { "data-att": node.attrs.att, alt: node.attrs.alt }],
};

const luaBlockSpec: NodeSpec = {
  defining: true,
  selectable: false,
  parseDOM: [
    {
      tag: "pre[data-lua]",
      preserveWhitespace: "full",
      priority: 60,
      getAttrs: (dom) => ({
        output: (dom as HTMLElement).getAttribute("data-output"),
        error: (dom as HTMLElement).getAttribute("data-error"),
        ran_hash: (dom as HTMLElement).getAttribute("data-ran-hash"),
        values: parseLuaValues((dom as HTMLElement).getAttribute("data-values")),
      }),
    },
  ],
  toDOM(node) {
    const attrs: Record<string, string> = { "data-lua": "" };
    if (node.attrs.output !== null) attrs["data-output"] = node.attrs.output;
    if (node.attrs.error !== null) attrs["data-error"] = node.attrs.error;
    if (node.attrs.ran_hash !== null) attrs["data-ran-hash"] = node.attrs.ran_hash;
    if (node.attrs.values !== null) attrs["data-values"] = JSON.stringify(node.attrs.values);
    return ["pre", attrs, ["code", 0]];
  },
};

const footnoteRefSpec: NodeSpec = {
  atom: true,
  selectable: true,
  parseDOM: [
    {
      tag: "sup.footnote-ref[data-fn-id]",
      getAttrs: requiredAttr("data-fn-id", "id"),
    },
  ],
  toDOM: (node) => ["sup", { class: "footnote-ref", "data-fn-id": node.attrs.id }, "[?]"],
};

const footnoteListSpec: NodeSpec = {
  defining: true,
  isolating: true,
  selectable: false,
  parseDOM: [{ tag: "section.footnote-list" }],
  toDOM: () => ["section", { class: "footnote-list" }, 0],
};

const footnoteDefSpec: NodeSpec = {
  defining: true,
  isolating: true,
  selectable: false,
  parseDOM: [
    {
      tag: "div.footnote-def[data-fn-id]",
      getAttrs: requiredAttr("data-fn-id", "id"),
    },
  ],
  toDOM: (node) => ["div", { class: "footnote-def", "data-fn-id": node.attrs.id }, 0],
};

const footnoteParagraphSpec: NodeSpec = {
  parseDOM: [{ tag: "p.footnote-para", priority: 60 }],
  toDOM: () => ["p", { class: "footnote-para" }, 0],
};

const alertSpec: NodeSpec = {
  defining: true,
  parseDOM: [
    {
      tag: "div.editor-alert[data-alert]",
      getAttrs: requiredAttr("data-alert", "kind", (kind) => ALLOWED_ALERT_KINDS.has(kind)),
    },
  ],
  toDOM: (node) => ["div", { class: "editor-alert", "data-alert": node.attrs.kind }, 0],
};

const highlightSpec: MarkSpec = {
  parseDOM: [
    {
      tag: "mark[data-highlight]",
      getAttrs: requiredAttr("data-highlight", "color", (color) => ALLOWED_HIGHLIGHT_COLORS.has(color)),
    },
  ],
  toDOM: (mark) => ["mark", { "data-highlight": mark.attrs.color }, 0],
};

const baseNodes = addListNodes(
  basicSchema.spec.nodes,
  schemaSpec.nodes.list_item.content,
  schemaSpec.nodes.ordered_list.group,
)
  .append(tableNodeSpecs)
  .append({
    alert: alertSpec,
    lua_block: luaBlockSpec,
    footnote_ref: footnoteRefSpec,
    footnote_list: footnoteListSpec,
    footnote_def: footnoteDefSpec,
    footnote_paragraph: footnoteParagraphSpec,
  })
  .update("image", imageSpec);

const GAP_CURSOR_BLOCKS = new Set(["code_block", "lua_block", "blockquote", "alert", "bullet_list", "ordered_list"]);
const NO_GAP_CURSOR_INSIDE = new Set(["list_item", "footnote_list", "footnote_def"]);

/// A gap cursor may sit beside blocks typing can't escape, anywhere at doc
/// level, and never inside list items or footnotes.
function gapCursorSpec(name: string): Partial<NodeSpec> {
  if (GAP_CURSOR_BLOCKS.has(name)) return { createGapCursor: true };
  if (name === "doc") return { allowGapCursor: true };
  if (NO_GAP_CURSOR_INSIDE.has(name)) return { allowGapCursor: false };
  return {};
}

const nodes: Record<string, NodeSpec> = {};
for (const [name, spec] of Object.entries(schemaSpec.nodes as Record<string, JsonNodeSpec>)) {
  const dom = baseNodes.get(name);
  if (!dom) throw new Error(`Missing DOM NodeSpec for ${name}`);
  nodes[name] = {
    ...dom,
    content: spec.content,
    group: spec.group,
    inline: spec.inline,
    marks: spec.marks,
    code: spec.code,
    attrs: buildAttrs(spec.attrs),
    ...gapCursorSpec(name),
  };
}

// Override the link mark's toDOM so rendered anchors carry target="_blank" and
// a safe rel. The editor opens links via handleClick (below), but the
// attributes keep the markup correct and serve as a fallback.
const linkSpec = basicSchema.spec.marks.get("link")!;
const baseMarks = basicSchema.spec.marks
  .update("link", {
    ...linkSpec,
    toDOM(mark: PmMark) {
      const { href, title } = mark.attrs;
      return ["a", { href, title, target: "_blank", rel: "noopener noreferrer" }, 0];
    },
  })
  .append({ highlight: highlightSpec });

const marks: Record<string, MarkSpec> = {};
for (const [name, spec] of Object.entries(schemaSpec.marks as Record<string, JsonMarkSpec>)) {
  const dom = baseMarks.get(name);
  if (!dom) throw new Error(`Missing DOM MarkSpec for ${name}`);
  marks[name] = {
    ...dom,
    excludes: spec.excludes,
    attrs: buildAttrs(spec.attrs),
  };
}

export const schema = new Schema({
  topNode: schemaSpec.topNode,
  nodes,
  marks,
});

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function checkRawAttrs(raw: unknown, allowed?: Record<string, JsonAttrSpec>) {
  if (raw === undefined || raw === null) return;
  if (!isPlainObject(raw)) throw new RangeError("attrs must be an object");
  for (const k of Object.keys(raw)) {
    if (!allowed || !(k in allowed)) throw new RangeError(`Unsupported attribute ${k}`);
  }
}

function checkRawNode(raw: unknown) {
  if (!isPlainObject(raw)) throw new RangeError("Node must be an object");
  if (typeof raw.type !== "string") throw new RangeError("Node missing string type");
  const spec = (schemaSpec.nodes as Record<string, JsonNodeSpec>)[raw.type];
  if (!spec) throw new RangeError(`Unknown node type ${raw.type}`);

  if (raw.marks !== undefined && raw.marks !== null) {
    if (!Array.isArray(raw.marks)) throw new RangeError("marks must be an array");
    for (const m of raw.marks) {
      if (!isPlainObject(m) || typeof m.type !== "string") throw new RangeError("Invalid mark");
      for (const k of Object.keys(m)) {
        if (k !== "type" && k !== "attrs") throw new RangeError(`Unsupported mark key ${k}`);
      }
      const mSpec = (schemaSpec.marks as Record<string, JsonMarkSpec>)[m.type];
      if (!mSpec) throw new RangeError(`Unknown mark type ${m.type}`);
      checkRawAttrs(m.attrs, mSpec.attrs);
    }
  }

  if (raw.type === "text") {
    for (const k of Object.keys(raw)) {
      if (k !== "type" && k !== "text" && k !== "marks")
        throw new RangeError(`Unsupported text node key ${k}`);
    }
    return;
  }

  for (const k of Object.keys(raw)) {
    if (k !== "type" && k !== "attrs" && k !== "content" && k !== "marks")
      throw new RangeError(`Unsupported node key ${k}`);
  }
  checkRawAttrs(raw.attrs, spec.attrs);
  if (raw.content !== undefined && raw.content !== null) {
    if (!Array.isArray(raw.content)) throw new RangeError("content must be an array");
    for (const child of raw.content) checkRawNode(child);
  }
}

/// Parses and validates a serialized description against `schema.json`,
/// matching `backend/src/schema.rs::validate_description`. Returns `null` for
/// the empty string `""`, or the validated ProseMirror `doc` node; throws on
/// any schema violation.
export function validateDescription(description: string): PmNode | null {
  if (!description) return null;
  const json: unknown = JSON.parse(description);
  checkRawNode(json);
  const doc = PmNode.fromJSON(schema, json);
  if (doc.type !== schema.topNodeType) throw new RangeError("Root node must be doc");
  if (doc.marks.length > 0) throw new RangeError("Root node cannot have marks");
  doc.check();
  return doc;
}

function textStyle(label: string, node: NodeType, attrs: Attrs | null, key: string, icon: string) {
  return {
    label,
    node,
    attrs,
    key,
    icon,
    /// Possible right now (false in table cells, and for the current style).
    command: setTextStyle(node, attrs),
    /// Whether the selection's block already has this style.
    active: (state: EditorState) => isTextStyleActive(state, node, attrs),
  };
}

/// The text styles of the toolbar dropdown and the Accel+K menu.
export const TEXT_STYLES = [
  textStyle("Heading 1", schema.nodes.heading, { level: 1 }, "1", ICONS.heading1),
  textStyle("Heading 2", schema.nodes.heading, { level: 2 }, "2", ICONS.heading2),
  textStyle("Heading 3", schema.nodes.heading, { level: 3 }, "3", ICONS.heading3),
  textStyle("Plain text", schema.nodes.paragraph, null, "0", ICONS.paragraph),
  textStyle("Code block", schema.nodes.code_block, null, "b", ICONS.codeBlock),
  textStyle("Lua block", schema.nodes.lua_block, null, "e", ICONS.luaBlock),
];
