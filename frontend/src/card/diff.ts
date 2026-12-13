export type DiffKind = "same" | "removed" | "added";
export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/**
 * Line diff from `a` (the older text) to `b` (the newer one) via the longest
 * common subsequence. Removed lines are in `a` only, added lines in `b` only.
 */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  // Trim the common prefix/suffix first: edits are usually local, and it
  // shrinks the quadratic table to the part that actually changed.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;

  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] =
        midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (midA[i] === midB[j]) {
      out.push({ kind: "same", text: midA[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "removed", text: midA[i++] });
    } else {
      out.push({ kind: "added", text: midB[j++] });
    }
  }
  while (i < n) out.push({ kind: "removed", text: midA[i++] });
  while (j < m) out.push({ kind: "added", text: midB[j++] });
  for (const text of a.slice(endA)) out.push({ kind: "same", text });
  return out;
}

/** Same as `diffLines` for unordered values (labels, attachment names). */
export function diffSets(a: string[], b: string[]): DiffLine[] {
  const inA = new Set(a);
  const inB = new Set(b);
  return [
    ...a.map((text): DiffLine => ({ kind: inB.has(text) ? "same" : "removed", text })),
    ...b.filter((t) => !inA.has(t)).map((text): DiffLine => ({ kind: "added", text })),
  ];
}

export function hasChanges(lines: DiffLine[]): boolean {
  return lines.some((l) => l.kind !== "same");
}

/**
 * Plain-text lines of a card description (ProseMirror doc JSON): one line per
 * block, list items prefixed with a bullet/number, indented per nesting level.
 */
export function descriptionLines(description: string): string[] {
  if (!description) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(description);
  } catch {
    return description.split("\n");
  }
  const lines: string[] = [];

  // Assign 1-based numbers to footnotes by order of first reference in the body.
  const fnNumbers = new Map<string, number>();
  const fnDefs = new Set<string>();
  const rawContent: any[] = (doc as any)?.content ?? [];
  const fnList = rawContent.find((n) => n?.type === "footnote_list");
  for (const d of fnList?.content ?? []) {
    if (typeof d?.attrs?.id === "string") fnDefs.add(d.attrs.id);
  }
  const scanRefs = (node: any) => {
    if (!node || node.type === "footnote_list") return;
    if (node.type === "footnote_ref") {
      const id = node.attrs?.id;
      if (typeof id === "string" && fnDefs.has(id) && !fnNumbers.has(id)) {
        fnNumbers.set(id, fnNumbers.size + 1);
      }
      return;
    }
    for (const c of node.content ?? []) scanRefs(c);
  };
  for (const n of rawContent) scanRefs(n);

  const inline = (node: any): string => {
    if (typeof node?.text === "string") return node.text;
    if (node?.type === "hard_break") return " ";
    if (node?.type === "image") return `[image: ${node.attrs?.alt ?? ""}]`;
    if (node?.type === "footnote_ref") {
      const n = fnNumbers.get(node.attrs?.id);
      return n !== undefined ? `[${n}]` : "[?]";
    }
    return (node?.content ?? []).map(inline).join("");
  };

  const block = (node: any, indent: string, marker: string | null) => {
    switch (node?.type) {
      case "bullet_list":
      case "ordered_list": {
        const ordered = node.type === "ordered_list";
        (node.content ?? []).forEach((item: any, idx: number) =>
          block(item, indent, ordered ? `${(node.attrs?.order ?? 1) + idx}. ` : "• ")
        );
        return;
      }
      case "list_item": {
        // First child carries the marker; nested blocks indent beneath it.
        (node.content ?? []).forEach((child: any, idx: number) =>
          block(child, idx === 0 ? indent : indent + "  ", idx === 0 ? marker : null)
        );
        return;
      }
      case "table": {
        const matrix = !!node.attrs?.matrix;
        // One markdown-style line per row (header gets a separator), so a row
        // or column change shows as a changed line instead of a pile of cells.
        (node.content ?? []).forEach((row: any, ri: number) => {
          const cells = (row.content ?? []).map((c: any, ci: number) => {
            const text = (c.content ?? []).map(inline).join(" ").trim();
            if (!matrix || ri === 0 || ci === 0) return text;
            const a = c.attrs?.align;
            return a === "center" ? `:${text}:` : a === "right" ? `${text}:` : a === "left" ? `:${text}` : text;
          });
          lines.push(indent + "| " + cells.join(" | ") + " |");
          // Header separator carries the column alignment, markdown-style.
          if (ri === 0) {
            const sep = (row.content ?? []).map((c: any) => {
              const a = matrix ? null : c.attrs?.align;
              return a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---";
            });
            lines.push(indent + "| " + sep.join(" | ") + " |");
          }
        });
        return;
      }
      case "code_block":
        lines.push(indent + (marker ?? "") + "```");
        for (const l of inline(node).split("\n")) lines.push(indent + l);
        lines.push(indent + "```");
        return;
      case "lua_block": {
        lines.push(indent + (marker ?? "") + "```lua");
        const values = new Map<number, string>(
          (Array.isArray(node.attrs?.values) ? node.attrs.values : []).map((v: { line: number; value: string }) => [
            v.line,
            v.value,
          ]),
        );
        inline(node)
          .split("\n")
          .forEach((l, i) => {
            const value = values.get(i + 1);
            lines.push(indent + l + (value === undefined ? "" : `  -- → ${value}`));
          });
        if (typeof node.attrs?.output === "string" && node.attrs.output.length > 0) {
          for (const l of node.attrs.output.split("\n")) lines.push(indent + "-- → " + l);
        }
        if (typeof node.attrs?.error === "string" && node.attrs.error.length > 0) {
          for (const l of node.attrs.error.split("\n")) lines.push(indent + "-- ! " + l);
        }
        lines.push(indent + "```");
        return;
      }
      case "blockquote":
        (node.content ?? []).forEach((child: any) => block(child, indent + "> ", null));
        return;
      case "alert": {
        const kind = typeof node.attrs?.kind === "string" ? node.attrs.kind.toUpperCase() : "NOTE";
        lines.push(`${indent}> [!${kind}]`);
        (node.content ?? []).forEach((child: any) => block(child, indent + "> ", null));
        return;
      }
      case "footnote_list":
        (node.content ?? []).forEach((def: any) => {
          const id = def?.attrs?.id;
          const n = fnNumbers.get(id);
          const tag = n !== undefined ? `[${n}] ` : "[—] ";
          (def?.content ?? []).forEach((para: any, pi: number) => {
            lines.push((pi === 0 ? tag : " ".repeat(tag.length)) + inline(para));
          });
        });
        return;
      default: {
        if (node?.content?.some((c: any) => c?.content && !("text" in c) && c.type !== "hard_break")) {
          (node.content as any[]).forEach((child) => block(child, indent, marker));
          return;
        }
        const prefix = node?.type === "heading" ? "#".repeat(node.attrs?.level ?? 1) + " " : "";
        lines.push(indent + (marker ?? "") + prefix + inline(node));
      }
    }
  };

  for (const node of (doc as any)?.content ?? []) block(node, "", null);
  return lines;
}

export function checklistLines(items: { text: string; done: boolean }[]): string[] {
  return items.map((i) => `${i.done ? "☑" : "☐"} ${i.text}`);
}
