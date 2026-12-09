// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Warning, WarningKind } from "./types";

const w = (kind: WarningKind, path: string, message = "m"): Warning => ({ kind, path, message });

async function fresh() {
  vi.resetModules();
  return import("./warnings");
}

beforeEach(() => sessionStorage.clear());

describe("groupWarnings", () => {
  it("groups by kind in display order with singular and plural headlines", async () => {
    const { groupWarnings } = await fresh();
    const groups = groupWarnings([
      w("leftover", "a"),
      w("unreadable", "b"),
      w("conflict", "c"),
      w("leftover", "d"),
      w("unexpected", "e"),
      w("hidden", "f"),
      w("conflict", "g"),
      w("leftover", "h"),
    ]);
    expect(groups.map((g) => [g.kind, g.title, g.items.map((i) => i.path)])).toEqual([
      ["conflict", "2 sync conflicts need your attention", ["c", "g"]],
      ["hidden", "1 item on disk is not shown", ["f"]],
      ["unreadable", "1 file could not be read", ["b"]],
      ["unexpected", "1 unexpected item in the data folder", ["e"]],
      ["leftover", "3 leftover files can be cleaned up", ["a", "d", "h"]],
    ]);
  });

  it("words each kind for one and many", async () => {
    const { groupWarnings } = await fresh();
    const title = (kind: WarningKind, n: number) =>
      groupWarnings(Array.from({ length: n }, (_, i) => w(kind, String(i))))[0].title;
    expect(title("conflict", 1)).toBe("1 sync conflict needs your attention");
    expect(title("hidden", 2)).toBe("2 items on disk are not shown");
    expect(title("unreadable", 2)).toBe("2 files could not be read");
    expect(title("unexpected", 2)).toBe("2 unexpected items in the data folder");
    expect(title("leftover", 1)).toBe("1 leftover file can be cleaned up");
  });

  it("is empty without warnings", async () => {
    const { groupWarnings } = await fresh();
    expect(groupWarnings([])).toEqual([]);
  });
});

describe("dismissal", () => {
  it("hides exactly the dismissed set and shows a changed one", async () => {
    const { dismissWarnings, warningsVisible } = await fresh();
    const set = [w("conflict", "a"), w("leftover", "b")];
    expect(warningsVisible([])).toBe(false);
    expect(warningsVisible(set)).toBe(true);
    dismissWarnings(set);
    expect(warningsVisible(set)).toBe(false);
    expect(warningsVisible([...set])).toBe(false);
    expect(warningsVisible([set[0]])).toBe(true);
    expect(warningsVisible([...set, w("hidden", "c")])).toBe(true);
    expect(warningsVisible([set[0], w("leftover", "b", "other message")])).toBe(true);
  });

  it("lasts for the tab session across page loads", async () => {
    const set = [w("unreadable", "x")];
    (await fresh()).dismissWarnings(set);
    const reloaded = await fresh();
    expect(reloaded.warningsVisible(set)).toBe(false);
    sessionStorage.clear();
    expect((await fresh()).warningsVisible(set)).toBe(true);
  });

  it("keys distinguish fields rather than concatenations", async () => {
    const { warningsKey } = await fresh();
    expect(warningsKey([w("conflict", "a", "bc")])).not.toBe(warningsKey([w("conflict", "ab", "c")]));
  });
});
