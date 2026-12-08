import { batch, createResource, createSignal, untrack, type Accessor, type Setter } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { keepOnNetworkError } from "./networkTolerant";

/// Same entity (rows of a list, or an object by `id`): reconcile into it, else replace.
const sameRoot = (a: object, b: object) =>
  Array.isArray(a) ? Array.isArray(b) : (a as { id?: unknown }).id === (b as { id?: unknown }).id;

/// A `createResource` whose value lives in a Solid store (ADR-0039). Every
/// update — a fetch, or `apply` with a server response — is `reconcile`d by
/// `id`, so unchanged rows keep their proxies and `<For>` keeps their DOM
/// (focus, scroll, half-typed inputs). A value for another `id` replaces the
/// root (a board switch renders afresh). Fetches keep the last value across
/// network errors (`keepOnNetworkError`, ADR-0026).
export function createStoreResource<T extends object, S>(
  source: () => S,
  fetch: (source: S) => Promise<T>,
  isFor?: (value: T, source: S) => boolean,
) {
  /// Bumped on every update: "the data was (re)applied", for effects that
  /// must run after each one (a store's root never changes on reconcile).
  const [version, setVersion] = createSignal(0);
  let applied = 0;

  const storage = (init?: T): [Accessor<T | undefined>, Setter<T | undefined>] => {
    const [s, set] = createStore<{ v: T | undefined }>({ v: init });
    const write = (next: unknown) => {
      const v = unwrap(typeof next === "function" ? next(unwrap(s.v)) : next) as T | undefined;
      const cur = unwrap(s.v);
      batch(() => {
        // `set("v", object)` would shallow-merge; `set({ v })` replaces.
        if (cur && v && sameRoot(cur, v)) set("v", reconcile(v, { key: "id" }));
        else set({ v });
        setVersion((n) => n + 1);
      });
      return s.v;
    };
    return [() => s.v, write as Setter<T | undefined>];
  };

  // A local apply that lands while a fetch is in flight may be newer than the
  // server's snapshot: fetch again rather than roll it back until the next poll.
  const fresh = async (src: S) => {
    for (;;) {
      const seen = applied;
      const v = await fetch(src);
      if (seen === applied) return v;
    }
  };

  const [resource, { refetch, mutate }] = createResource<T, S>(source, keepOnNetworkError(fresh, isFor), {
    storage: storage as never,
  });

  /// Applies `fn` (pure: returns a new value, sharing what it keeps) to the
  /// loaded value; a no-op while nothing is loaded or the load errored.
  const apply = (fn: (current: T) => T) => {
    if (resource.error) return;
    const cur = untrack(resource);
    if (!cur) return;
    applied++;
    mutate(() => fn(unwrap(cur)));
  };

  return { resource, refetch, apply, version };
}
