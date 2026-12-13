import { onCleanup } from "solid-js";

/// Which ends of a horizontal scroller hide content (1px tolerance for
/// fractional scroll positions).
export function hiddenEdges(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): { start: boolean; end: boolean } {
  return {
    start: scrollLeft > 1,
    end: scrollLeft + clientWidth < scrollWidth - 1,
  };
}

/// Keeps `scroll-more-start` / `scroll-more-end` on `el` while content is
/// hidden past that edge, so CSS can fade it (touch has no scrollbar to hint).
export function trackScrollEdges(el: HTMLElement): void {
  const update = () => {
    const { start, end } = hiddenEdges(el.scrollLeft, el.scrollWidth, el.clientWidth);
    el.classList.toggle("scroll-more-start", start);
    el.classList.toggle("scroll-more-end", end);
  };
  // Children resize on rename, come and go with lists; the strip with the window.
  const resize = new ResizeObserver(update);
  const observeAll = () => {
    resize.disconnect();
    resize.observe(el);
    for (const child of el.children) resize.observe(child);
    update();
  };
  const mutations = new MutationObserver(observeAll);
  mutations.observe(el, { childList: true });
  el.addEventListener("scroll", update, { passive: true });
  observeAll();
  onCleanup(() => {
    resize.disconnect();
    mutations.disconnect();
    el.removeEventListener("scroll", update);
  });
}
