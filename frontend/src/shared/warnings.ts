// Grouping, wording and dismissal of data-tree warnings (`WarningBanner`,
// ADR-0040).
import { createSignal } from "solid-js";
import type { Warning, WarningKind } from "./types";

export interface WarningGroup {
  kind: WarningKind;
  title: string;
  items: Warning[];
}

/** Display order: what needs a decision first, what cleanup handles last. */
const ORDER: WarningKind[] = ["conflict", "hidden", "unreadable", "unexpected", "leftover"];

const TITLES: Record<WarningKind, (n: number) => string> = {
  conflict: (n) => `${n} sync conflict${n === 1 ? " needs" : "s need"} your attention`,
  hidden: (n) => `${n} item${n === 1 ? " on disk is" : "s on disk are"} not shown`,
  unreadable: (n) => `${n} file${n === 1 ? "" : "s"} could not be read`,
  unexpected: (n) => `${n} unexpected item${n === 1 ? "" : "s"} in the data folder`,
  leftover: (n) => `${n} leftover file${n === 1 ? " can" : "s can"} be cleaned up`,
};

export function groupWarnings(warnings: readonly Warning[]): WarningGroup[] {
  return ORDER.flatMap((kind) => {
    const items = warnings.filter((w) => w.kind === kind);
    return items.length ? [{ kind, title: TITLES[kind](items.length), items }] : [];
  });
}

/** Identity of a warning set: dismissing hides exactly this set. */
export function warningsKey(warnings: readonly Warning[]): string {
  return warnings.map((w) => `${w.kind}\u0000${w.path}\u0000${w.message}`).join("\u0001");
}

const KEY = "synkban.dismissedWarnings";

function load(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

// Shared by Home and Board, kept for the tab's session (reloads included).
const [dismissed, setDismissedSignal] = createSignal<string | null>(load());

export { dismissed as dismissedWarnings };

export function dismissWarnings(warnings: readonly Warning[]): void {
  const key = warningsKey(warnings);
  setDismissedSignal(key);
  try {
    sessionStorage.setItem(KEY, key);
  } catch {
    // Storage unavailable (private mode): dismissal lasts until reload.
  }
}

/** Shown unless this exact set was dismissed; a changed set shows again. */
export function warningsVisible(warnings: readonly Warning[]): boolean {
  return warnings.length > 0 && dismissed() !== warningsKey(warnings);
}
