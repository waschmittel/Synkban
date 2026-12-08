import { reportActionError } from "../shared/api";

/// Write helpers around the board resource's `refetch`.
export function boardWrites(refetch: () => unknown) {
  return {
    /// Writes, then refetches; a failure is reported (ADR-0026), not thrown.
    write: async (op: () => Promise<unknown>, failure: string) => {
      try {
        await op();
        refetch();
      } catch (err) {
        reportActionError(err, failure);
      }
    },
    /// Refetches and waits; a failure surfaces via the resource (`board.error`).
    reload: async () => {
      try {
        await refetch();
      } catch {
        /* board error surfaces via resource */
      }
    },
  };
}
