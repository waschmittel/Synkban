import { isNetworkError } from "./api";

/// Wraps a `createResource` fetcher so a view that has loaded survives a
/// transient outage (ADR-0026): a network failure returns the previous value
/// instead of erroring (which tears the view down). Only after a successful
/// load for the same source, and only if `isFor` says the value belongs to
/// it; any other failure (e.g. 404) resets that guard.
export function keepOnNetworkError<S, T>(
  fetch: (source: S) => Promise<T>,
  isFor: (value: T, source: S) => boolean = () => true,
) {
  let loaded: { source: S } | null = null;
  return async (source: S, { value }: { value: T | undefined }): Promise<T> => {
    try {
      const res = await fetch(source);
      loaded = { source };
      return res;
    } catch (err) {
      if (value !== undefined && loaded?.source === source && isFor(value, source) && isNetworkError(err))
        return value;
      if (!isNetworkError(err)) loaded = null;
      throw err;
    }
  };
}
