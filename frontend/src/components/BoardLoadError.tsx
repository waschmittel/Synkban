import { Show } from "solid-js";
import { A } from "@solidjs/router";
import { errorMessage, isNetworkError, isNotFoundError } from "../shared/api";

/// Why a board didn't load: gone (404), or unreachable/failed with Retry —
/// never "not found" for an outage (ADR-0026).
export default function BoardLoadError(props: { error: unknown; onRetry: () => void }) {
  return (
    <Show
      when={isNotFoundError(props.error)}
      fallback={
        <div class="board-error" role="alert">
          <h2>{isNetworkError(props.error) ? "Cannot reach the server" : "Could not load board"}</h2>
          <p>
            {isNetworkError(props.error)
              ? "Could not load this board. Check your connection and that Synkban is running."
              : errorMessage(props.error, "Could not load this board.")}
          </p>
          <div class="board-error-actions">
            <button type="button" class="btn btn-primary board-error-retry" onClick={() => props.onRetry()}>
              Retry
            </button>
            <A href="/" class="board-error-home">Back to boards</A>
          </div>
        </div>
      }
    >
      <div class="board-error">
        <h2>Board not found</h2>
        <p>This board may have been deleted, or the link is no longer valid.</p>
        <A href="/" class="board-error-home">Back to boards</A>
      </div>
    </Show>
  );
}
