// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { createFocusRestoration } from "./focusRestoration";

const cardEl = (id: string) => {
  const el = document.createElement("div");
  el.tabIndex = 0;
  el.dataset.cardId = id;
  document.body.append(el);
  return el;
};

describe("createFocusRestoration", () => {
  afterEach(() => (document.body.innerHTML = ""));

  it("restore focuses the card at once, unless the user is typing", () => {
    const focus = createFocusRestoration();
    const card = cardEl("a");
    focus.restore("a");
    expect(document.activeElement).toBe(card);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    focus.restore("a");
    expect(document.activeElement).toBe(input);
  });

  it("keep re-focuses a card whose node the update replaced, and leaves a moved-on focus alone", async () => {
    const focus = createFocusRestoration();
    cardEl("a").focus();
    await focus.keep(() => {
      document.querySelector("[data-card-id='a']")!.remove();
      cardEl("a");
    });
    expect((document.activeElement as HTMLElement).dataset.cardId).toBe("a");

    const other = cardEl("b");
    await focus.keep(() => other.focus());
    expect(document.activeElement).toBe(other);
  });
});
