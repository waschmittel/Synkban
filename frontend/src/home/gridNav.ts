/// Index an arrow key leads to in a grid of `count` items laid out in `cols`
/// columns (row-major), clamped to the ends; null for any other key.
export function gridStep(index: number, key: string, cols: number, count: number): number | null {
  switch (key) {
    case "ArrowRight": return Math.min(index + 1, count - 1);
    case "ArrowLeft": return Math.max(index - 1, 0);
    case "ArrowDown": return Math.min(index + cols, count - 1);
    case "ArrowUp": return Math.max(index - cols, 0);
    default: return null;
  }
}

/// Columns of a CSS grid as laid out right now (1 without a grid).
export const gridColumns = (grid: Element | null): number =>
  grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1;
