/// Sends values one at a time; whatever is pushed meanwhile collapses into the
/// latest value (each supersedes the previous, e.g. a whole board order), so
/// the backend never handles two concurrently and the newest one wins.
export function createLatestQueue<T>(o: {
  send: (value: T) => Promise<unknown>;
  onError: (err: unknown) => void;
  /// Once the queue is empty again (after errors too).
  onDrain: () => void;
}) {
  let queued: { value: T } | null = null;
  let inFlight = false;

  const flush = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      while (queued) {
        const { value } = queued;
        queued = null;
        try {
          await o.send(value);
        } catch (err) {
          o.onError(err);
        }
      }
    } finally {
      inFlight = false;
      o.onDrain();
    }
  };

  return {
    push(value: T) {
      queued = { value };
      void flush();
    },
    /// Sending, or something still waiting to be sent.
    busy: () => inFlight || queued !== null,
  };
}
