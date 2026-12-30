import { EventEmitter } from "node:events";

// Tells an open conversation that the agent run it waits for has its result.
// It reads one existing run document and never starts anything. It carries no
// result text: the page reads the saved message through the usual owner check.
const signals = new EventEmitter();
signals.setMaxListeners(0);

// The result may be saved by another server, whose signal is not heard here,
// so the one run is also read again after these growing pauses (ms), and only
// while a page holds the stream open.
const PAUSES = [2_000, 3_000, 5_000, 8_000, 13_000, 20_000, 25_000];
// Shorter than the server's request limit; the page then connects again.
const STREAM_MS = 240_000;

export function announceAgentRun(runId) {
  signals.emit(runId);
}

/**
 * Follows one run until it ends, the reader leaves or the stream gets old.
 * `read` returns null (not this person's run in this conversation) or
 * { state, ended, messageId? }. Returns false when there was nothing to follow.
 */
export async function followAgentRun({
  runId,
  read,
  open,
  send,
  beat,
  signal,
  pauses = PAUSES,
  streamMs = STREAM_MS,
}) {
  let news = false;
  let wake = () => {};
  const hear = () => {
    news = true;
    wake();
  };
  // Heard before the first read, so a result saved in between is not missed.
  signals.on(runId, hear);
  signal?.addEventListener("abort", hear);
  try {
    let run = await read();
    if (!run) return false;
    if (signal?.aborted) return true;
    open();
    const end = Date.now() + streamMs;
    for (let turn = 0, last = ""; !signal?.aborted; turn += 1) {
      if (run?.ended) {
        send(run.messageId ? "ready" : "closed", run);
        return true;
      }
      if (run && run.state !== last) send("state", run);
      else beat();
      last = run?.state || last;
      const left = end - Date.now();
      if (left <= 0) return true;
      if (!news) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, Math.min(pauses[Math.min(turn, pauses.length - 1)], left));
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      news = false;
      if (signal?.aborted) return true;
      try {
        // Released and handed out again from another conversation.
        run = (await read()) || { state: "closed", ended: true };
      } catch {
        // A passing storage fault: the next read decides.
        run = null;
      }
    }
    return true;
  } finally {
    signals.off(runId, hear);
    signal?.removeEventListener("abort", hear);
  }
}
