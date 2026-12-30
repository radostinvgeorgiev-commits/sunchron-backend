import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

import { announceAgentRun, followAgentRun } from "../src/services/agentRunDelivery.js";

const DONE = { state: "completed", ended: true, messageId: "claude-agent-1" };
const WORKING = { state: "started", ended: false };
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function reader(read, over = {}) {
  const sent = [];
  const gone = new AbortController();
  const ended = followAgentRun({
    runId: "run-1",
    read,
    open: () => sent.push("open"),
    send: (event, { messageId }) => sent.push(messageId ? `${event}:${messageId}` : event),
    beat: () => sent.push("beat"),
    signal: gone.signal,
    pauses: [60_000],
    ...over,
  });
  return { sent, gone, ended };
}

test("a result saved during the first read is not missed", async () => {
  let run = WORKING;
  const { sent, ended } = reader(async () => {
    const seen = run;
    if (seen === WORKING) {
      run = DONE;
      announceAgentRun("run-1");
    }
    return seen;
  });
  assert.equal(await ended, true);
  assert.deepEqual(sent, ["open", "state", "ready:claude-agent-1"]);
});

test("a result saved by another server is found by reading the same run again", async () => {
  const runs = [WORKING, new Error("storage"), WORKING, DONE];
  const { sent, ended } = reader(async () => {
    const run = runs.shift();
    if (run instanceof Error) throw run;
    return run;
  }, { pauses: [1] });
  await ended;
  assert.equal(sent.at(-1), "ready:claude-agent-1");
  assert.equal(sent.filter((event) => event === "state").length, 1);
  assert.equal(runs.length, 0);
});

test("a reader who leaves, an old stream and a foreign run stop the reading", async () => {
  let reads = 0;
  const left = reader(async () => { reads += 1; return WORKING; });
  await tick();
  left.gone.abort();
  await left.ended;
  announceAgentRun("run-1");
  await tick();
  assert.equal(reads, 1);
  assert.equal(await reader(async () => WORKING, { streamMs: 10 }).ended, true);
  const foreign = reader(async () => null);
  assert.equal(await foreign.ended, false);
  assert.deepEqual(foreign.sent, []);
});

const app = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
const code = app.slice(app.indexOf("const AGENT_WAIT_MS"), app.indexOf("async function restoreConversation("));

// The page's own code with a stand-in stream and server.
function page(t, { items = [], runs = [] } = {}) {
  const { window } = new JSDOM("");
  t.after(() => window.close());
  const streams = [];
  const shown = [];
  class EventSource extends window.EventTarget {
    readyState = 1;
    constructor(url) { super(); this.url = url; streams.push(this); }
    close() { this.readyState = 2; }
    say(type, data) { this.dispatchEvent(new window.MessageEvent(type, { data: JSON.stringify(data ?? {}) })); }
  }
  const state = { sessionId: "chat-1", chatBusy: false };
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    return Response.json({ items: url.startsWith("/api/task-runs") ? runs : items });
  };
  const api = new Function(
    "document", "globalThis", "EventSource", "fetch", "state", "appendMessage", "localizedNextLines",
    "rememberConversationMessage", "logAction", "loadTaskRuns",
    `${code}; return { followAgentRun, followUnfinishedAgentRuns, agentRuns, shownAgentMessages };`,
  )(window.document, window, EventSource, fetch, state, (_role, text) => shown.push(text), (text) => text, () => {}, () => {}, () => {});
  return { ...api, window, streams, shown, state, asked };
}
const RESULT = { id: "claude-agent-1", role: "assistant", content: "main е на 0d7291a" };

test("the open conversation shows the result once, without a reload or a second start", async (t) => {
  const p = page(t, { items: [RESULT] });
  p.state.chatBusy = true;
  p.followAgentRun("run-1");
  p.followAgentRun("run-1");
  assert.equal(p.streams.length, 1);
  assert.equal(p.streams[0].url, "/api/task-runs/run-1/events?sessionId=chat-1");
  p.streams[0].say("state");
  p.streams[0].say("ready", { messageId: RESULT.id });
  await tick(50);
  assert.deepEqual(p.shown, [], "an answer being written stays whole");
  p.state.chatBusy = false;
  await tick(350);
  assert.deepEqual(p.shown, [RESULT.content]);
  assert.equal(p.streams[0].readyState, 2);
  // Asked again, or connected again: the same message is not added twice.
  p.followAgentRun("run-1");
  p.streams[1].say("ready", { messageId: RESULT.id });
  await tick(20);
  assert.deepEqual(p.shown, [RESULT.content]);
  assert.ok(p.asked.every((url) => url === "/memory/conversation/chat-1"));
});

test("another conversation or a sign-out closes the stream and shows nothing", async (t) => {
  const p = page(t, { items: [RESULT] });
  p.followAgentRun("run-1");
  p.streams[0].say("ready", { messageId: RESULT.id });
  p.state.sessionId = "chat-2";
  p.window.document.dispatchEvent(new p.window.CustomEvent("novarium:conversation-session-changed"));
  await tick(20);
  assert.deepEqual(p.shown, []);
  assert.equal(p.streams[0].readyState, 2);
  assert.equal(p.agentRuns.size, 0);
});

test("a lost stream is opened again when the person returns to the page", async (t) => {
  const p = page(t, { items: [RESULT] });
  Object.defineProperty(p.window.document, "hidden", { value: false });
  p.followAgentRun("run-1");
  p.window.dispatchEvent(new p.window.Event("pagehide"));
  assert.equal(p.streams[0].readyState, 2);
  p.window.dispatchEvent(new p.window.Event("pageshow"));
  assert.equal(p.streams.length, 2);
  p.streams[1].say("ready", { messageId: RESULT.id });
  await tick(20);
  assert.deepEqual(p.shown, [RESULT.content]);
});

test("after a reload only this conversation's waiting or just finished runs are followed", async (t) => {
  const now = new Date().toISOString();
  const run = (id, over = {}) => ({ id, mode: "claude-agent", sessionId: "chat-1", status: "running", updatedAt: now, ...over });
  const p = page(t, {
    runs: [
      run("waiting"),
      run("just-finished", { status: "completed" }),
      run("in-history", { status: "completed", updatedAt: "2026-01-01T00:00:00.000Z" }),
      run("refused", { status: "failed" }),
      run("other-chat", { sessionId: "chat-2" }),
      run("chat-turn", { mode: "chat" }),
    ],
  });
  await p.followUnfinishedAgentRuns("chat-1", "2026-01-02T00:00:00.000Z");
  assert.deepEqual([...p.agentRuns.keys()], ["waiting", "just-finished"]);
});
