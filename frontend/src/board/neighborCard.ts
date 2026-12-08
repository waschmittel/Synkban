type Step = "nextElementSibling" | "previousElementSibling";

function siblingCard(el: Element, step: Step): HTMLElement | null {
  let s = el[step];
  while (s && !s.classList.contains("card")) s = s[step];
  return s as HTMLElement | null;
}

/// The card that takes the focus when `card` goes away: the next one in its
/// list, else the previous one.
export const neighborCardId = (card: Element): string | null =>
  (siblingCard(card, "nextElementSibling") ?? siblingCard(card, "previousElementSibling"))?.dataset.cardId ?? null;
