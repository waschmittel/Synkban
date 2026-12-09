import { For, Show, createMemo, createSignal } from "solid-js";
import { api, reportActionError } from "../shared/api";
import type { Warning, WarningKind } from "../shared/types";
import { dismissWarnings, groupWarnings, warningsVisible } from "../shared/warnings";

interface Props {
  warnings: Warning[];
  /** After a successful cleanup: refresh warnings (and what they affect). */
  onCleaned: () => unknown;
}

/** Entries shown per group before "Show N more". */
const PREVIEW = 5;

/// Data-tree warnings (ADR-0040), grouped by kind with a headline each and
/// the entries' messages and paths; leftovers get a "Clean up" button.
/// Dismissal lasts for the session and is undone when the set changes.
export default function WarningBanner(props: Props) {
  const groups = createMemo(() => groupWarnings(props.warnings));
  const [expanded, setExpanded] = createSignal<ReadonlySet<WarningKind>>(new Set());
  const [cleaning, setCleaning] = createSignal(false);

  const toggle = (kind: WarningKind) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (!next.delete(kind)) next.add(kind);
      return next;
    });

  const cleanUp = async () => {
    setCleaning(true);
    try {
      await api.cleanup();
      await props.onCleaned();
    } catch (err) {
      reportActionError(err, "Could not clean up");
    } finally {
      setCleaning(false);
    }
  };

  return (
    <Show when={warningsVisible(props.warnings)}>
      <div class="warning-banner" role="alert">
        <svg class="warning-banner-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
        <div class="warning-banner-body">
          <For each={groups()}>
            {(g) => {
              const open = () => expanded().has(g.kind);
              const shown = () => (open() ? g.items : g.items.slice(0, PREVIEW));
              return (
                <section class="warning-banner-group" data-kind={g.kind}>
                  <div class="warning-banner-head">
                    <strong class="warning-banner-title">{g.title}</strong>
                    <Show when={g.kind === "leftover"}>
                      <button
                        type="button"
                        class="btn btn-sm warning-banner-action"
                        disabled={cleaning()}
                        onClick={() => void cleanUp()}
                      >
                        {cleaning() ? "Cleaning up…" : "Clean up"}
                      </button>
                    </Show>
                  </div>
                  <ul class="warning-banner-list">
                    <For each={shown()}>
                      {(w) => (
                        <li>
                          <code class="warning-banner-path">{w.path}</code>
                          <span class="warning-banner-message">{w.message}</span>
                        </li>
                      )}
                    </For>
                  </ul>
                  <Show when={g.items.length > PREVIEW}>
                    <button
                      type="button"
                      class="warning-banner-more"
                      aria-expanded={open()}
                      onClick={() => toggle(g.kind)}
                    >
                      {open() ? "Show less" : `Show ${g.items.length - PREVIEW} more`}
                    </button>
                  </Show>
                </section>
              );
            }}
          </For>
        </div>
        <button
          type="button"
          class="warning-banner-close"
          title="Dismiss"
          aria-label="Dismiss"
          onClick={() => dismissWarnings(props.warnings)}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    </Show>
  );
}
