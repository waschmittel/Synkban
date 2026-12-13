import { describe, it, expect } from "vitest";
import { runLua } from "./luaRunner";
import { LUA_SNIPPETS, type LuaSnippet } from "./luaSnippets";

const snippet = (label: string): LuaSnippet => {
  const s = LUA_SNIPPETS.find((x) => x.label === label);
  if (!s) throw new Error(`no snippet ${label}`);
  return s;
};
const run = (label: string) => runLua(snippet(label).code);
const calculations = LUA_SNIPPETS.filter((s) => s.group === "Calculations");
const basics = LUA_SNIPPETS.filter((s) => s.group === "Lua basics");

describe("LUA_SNIPPETS structure", () => {
  it("has 8 Lua basics, then 8 Calculations, with unique labels", () => {
    expect(LUA_SNIPPETS.map((s) => s.group)).toEqual([
      ...Array(8).fill("Lua basics"),
      ...Array(8).fill("Calculations"),
    ]);
    expect(new Set(LUA_SNIPPETS.map((s) => s.label)).size).toBe(LUA_SNIPPETS.length);
  });

  it.each(LUA_SNIPPETS.map((s) => [s.label, s] as const))("%s: short and tidy", (_, s) => {
    expect(s.description).not.toMatch(/\n/);
    expect(s.description.length).toBeGreaterThan(0);
    expect(s.description.length).toBeLessThanOrEqual(45);
    expect(s.code).not.toMatch(/\t|[ ]+$/m);
    expect(s.code).not.toMatch(/^\s|\s$/);
    expect(s.code.split("\n").length).toBeLessThanOrEqual(6);
    // No header comment repeating the name, and only `local` names (snippets
    // are appended to code that may use the same globals).
    expect(s.code).not.toMatch(/^--/);
    const locals = [...s.code.matchAll(/local\s+(?:function\s+)?([\w, ]+)/g)].flatMap((m) => m[1].split(",").map((n) => n.trim()));
    for (const [, name] of s.code.matchAll(/^\s*([A-Za-z_]\w*)\s*=[^=]/gm)) expect(locals, name).toContain(name);
  });

  it("repeats no line across snippets", () => {
    const seen = new Map<string, string>();
    for (const s of LUA_SNIPPETS) {
      for (const line of s.code.split("\n").map((l) => l.trim())) {
        if (line === "end") continue;
        expect(seen.get(line), `"${line}" in ${s.label}`).toBeUndefined();
        seen.set(line, s.label);
      }
    }
  });

  it("selects an editable value in every Calculation, never in Lua basics", () => {
    for (const s of calculations) expect(s.code.indexOf(s.select ?? "\0"), s.label).toBeGreaterThanOrEqual(0);
    for (const s of basics) expect(s.select, s.label).toBeUndefined();
  });
});

describe("LUA_SNIPPETS run in the sandbox", () => {
  it.each(LUA_SNIPPETS.map((s) => [s.label, s] as const))("%s runs without error", async (_, s) => {
    expect((await runLua(s.code)).error).toBeNull();
  });

  it("all of them still run appended one after another to one block", async () => {
    expect((await runLua(LUA_SNIPPETS.map((s) => s.code).join("\n"))).error).toBeNull();
  });

  it.each([
    ["Total and average", ["{ 120, 80, 45.5 }", "245.5", "81.83"]],
    ["Tax and discount", ["59.38", "53.44"]],
    ["Split a bill", ["23.76"]],
    ["Percent change", ["22.5"]],
    ["Convert units", ["69.8", "6.21"]],
    ["Add up times", ["2:15"]],
    ["Coming from JS or Python", ["true", "ab", "2", "true"]],
    ["Text", ["9", "AMSTERDAM", "Ams"]],
    ["Lists", ['{ "apple", "pear" }', "apple", "3"]],
    ["Loops", ["128"]],
    ["Functions", ["12"]],
    ["Nil and defaults", ["true", "0"]],
  ])("%s shows %j", async (label, expected) => {
    expect((await run(label)).values?.map((v) => v.value)).toEqual(expected);
  });

  it("Days until a date counts from today", async () => {
    const values = (await run("Days until a date")).values?.map((v) => v.value);
    expect(values?.[0]).toMatch(/^-?\d+$/);
    expect(values?.[1]).toBe("2027-04-14");
  });

  it("prints: a table, records with pairs, if/elseif, loops", async () => {
    expect((await run("Print a table")).output).toBe("Rent     950.00\nFood     320.50");
    expect((await run("Records")).output?.split("\n").sort()).toEqual(["name\tDesk", "price\t250"]);
    expect((await run("If, elseif, else")).output).toBe("B");
    expect((await run("Loops")).output).toBe("1\n2\n3\napple\npear");
  });

  it("a time sum pads minutes and carries hours", async () => {
    const code = snippet("Add up times").code.replace('"1:30", "0:45"', '"0:02", "0:03", "1:58"');
    expect((await runLua(code)).values?.at(-1)?.value).toBe("2:03");
  });
});
