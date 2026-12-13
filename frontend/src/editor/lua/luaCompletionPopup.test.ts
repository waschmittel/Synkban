// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderLuaDoc } from "./luaCompletionPopup";

const html = (nodes: HTMLElement[]) => nodes.map((n) => n.outerHTML).join("");

describe("renderLuaDoc", () => {
  it("renders signature, text with `code` and the example", () => {
    expect(html(renderLuaDoc({ detail: "f(x)", text: "Rounds `x` down.", example: "f(3.7) → 3" }))).toBe(
      '<code class="lua-ac-doc-sig">f(x)</code>' +
        '<p class="lua-ac-doc-text">Rounds <code>x</code> down.</p>' +
        '<p class="lua-ac-doc-example"><span class="lua-ac-doc-label">Example</span><code>f(3.7) → 3</code></p>',
    );
  });

  it("leaves out what a doc lacks and handles edge backticks", () => {
    expect(html(renderLuaDoc({ text: "`a` and `b`" }))).toBe(
      '<p class="lua-ac-doc-text"><code>a</code> and <code>b</code></p>',
    );
    expect(html(renderLuaDoc({ text: "open `end" }))).toBe('<p class="lua-ac-doc-text">open <code>end</code></p>');
  });

  it("never parses text as HTML", () => {
    const [p] = renderLuaDoc({ text: "<img src=x onerror=alert(1)> `<b>`" });
    expect(p.querySelector("img, b")).toBeNull();
    expect(p.textContent).toBe("<img src=x onerror=alert(1)> <b>");
  });
});
