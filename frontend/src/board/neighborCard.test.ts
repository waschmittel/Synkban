// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { neighborCardId } from "./neighborCard";

function cards(html: string) {
  document.body.innerHTML = `<div class="cards-container">${html}</div>`;
  return (id: string) => document.querySelector(`[data-card-id="${id}"]`)!;
}

describe("neighborCardId", () => {
  it("prefers the next card, skipping non-card siblings", () => {
    const card = cards(`
      <div class="card" data-card-id="a"></div>
      <div class="card-drop-indicator"></div>
      <div class="card" data-card-id="b"></div>`);
    expect(neighborCardId(card("a"))).toBe("b");
  });

  it("falls back to the previous card at the end of the list", () => {
    const card = cards(`
      <div class="card" data-card-id="a"></div>
      <div class="card" data-card-id="b"></div>
      <div class="add-trigger"></div>`);
    expect(neighborCardId(card("b"))).toBe("a");
  });

  it("is null for the only card", () => {
    const card = cards(`<div class="card" data-card-id="a"></div><div class="add-trigger"></div>`);
    expect(neighborCardId(card("a"))).toBeNull();
  });
});
