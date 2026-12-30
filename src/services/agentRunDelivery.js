// Tells an open conversation that the agent run it waits for has its result.
// The one existing run document is watched through Firestore's own change
// events, whichever server saves the result; nothing is read on a timer and
// nothing is ever started. No result text goes through here: the page reads
// the saved message through the usual owner check.

// Shorter than the server's request limit; the page then connects again.
const STREAM_MS = 240_000;
// Keeps proxies from closing a quiet stream. It reads nothing.
const BEAT_MS = 25_000;
const FIRST_MS = 10_000;

/**
 * Follows one run until it ends, the reader leaves or the stream gets old.
 * `watch(onState, onError)` gives the current state first and then each
 * change, and returns its stop. A state is null (not this person's run in
 * this conversation) or { state, ended, messageId? }.
 * Resolves to false when there was nothing to follow.
 */
export function followAgentRun({
  watch,
  open,
  send,
  beat,
  signal,
  streamMs = STREAM_MS,
  beatMs = BEAT_MS,
  firstMs = FIRST_MS,
}) {
  return new Promise((resolve, reject) => {
    let stop = null;
    let opened = false;
    let settled = false;
    let last = "";
    const timers = [];
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      signal?.removeEventListener("abort", leave);
      stop?.();
      settle(value);
    };
    const leave = () => finish(resolve, true);
    if (signal?.aborted) return leave();
    signal?.addEventListener("abort", leave);
    timers.push(
      setTimeout(leave, streamMs),
      setTimeout(() => {
        if (!opened) finish(reject, new Error("AGENT_RUN_WATCH_TIMEOUT"));
      }, firstMs),
      setInterval(() => opened && beat(), beatMs),
    );
    const onState = (run) => {
      if (settled) return;
      if (!opened) {
        if (!run) return finish(resolve, false);
        opened = true;
        open();
      }
      // Later null: released and handed out again from another conversation.
      if (!run || run.ended) {
        send(run?.messageId ? "ready" : "closed", run || { state: "closed" });
        return leave();
      }
      if (run.state !== last) send("state", run);
      last = run.state;
    };
    try {
      stop = watch(onState, (error) => finish(reject, error));
      // The first state may already have ended it.
      if (settled) stop();
    } catch (error) {
      finish(reject, error);
    }
  });
}
