import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

import { followAgentRun } from "../src/services/agentRunDelivery.js";
import { createFirestoreDocumentStore } from "../src/services/firestoreDocumentStore.js";

const DONE = { state: "completed", ended: true, messageId: "claude-agent-1" };
const WORKING = { state: "started", ended: false };
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function reader(first, over = {}) {
  const sent = [];
  const gone = new AbortController();
  const source = { stops: 0 };
  const ended = followAgentRun({
    watch: (onState, onError) => {
      Object.assign(source, { onState, onError });
      if (first !== undefined) onState(first);
      return () => { source.stops += 1; };
    },
    open: () => sent.push("open"),
    send: (event, { messageId }) => sent.push(messageId ? `${event}:${messageId}` : event),
    beat: () => sent.push("beat"),
    signal: gone.signal,
    ...over,
  });
  return { sent, gone, ended, source };
}

test("the state comes first, then each change, and the result ends the watch once", async () => {
  const { sent, ended, source } = reader(WORKING);
  source.onState(WORKING);
  source.onState(DONE);
  source.onState(DONE);
  assert.equal(await ended, true);
  assert.deepEqual(sent, ["open", "state", "ready:claude-agent-1"]);
  assert.equal(source.stops, 1);
  // Connected again after the result: the first state already has it.
  const again = reader(DONE);
  assert.equal(await again.ended, true);
  assert.deepEqual(again.sent, ["open", "ready:claude-agent-1"]);
  assert.equal(again.source.stops, 1);
});

test("a reader who leaves, an old stream, a foreign run and a fault stop the watch", async () => {
  const left = reader(WORKING);
  left.gone.abort();
  await left.ended;
  left.source.onState(DONE);
  assert.deepEqual(left.sent, ["open", "state"]);
  const old = reader(WORKING, { streamMs: 30, beatMs: 10 });
  assert.equal(await old.ended, true);
  assert.ok(old.sent.includes("beat"));
  const foreign = reader(null);
  assert.equal(await foreign.ended, false);
  assert.deepEqual(foreign.sent, []);
  const broken = reader(WORKING);
  broken.source.onError(new Error("gone"));
  await assert.rejects(broken.ended, /gone/u);
  const silent = reader(undefined, { firstMs: 10 });
  await assert.rejects(silent.ended);
  for (const { source } of [left, old, foreign, broken, silent]) assert.equal(source.stops, 1);
});

test("the Firestore store watches one exact document in the configured database", async () => {
  const seen = { stops: 0 };
  const store = createFirestoreDocumentStore({
    env: { NODE_ENV: "production", GOOGLE_CLOUD_PROJECT: "test-project", FIRESTORE_DATABASE_ID: "novarium-db" },
    fetchImpl: () => assert.fail("a watch reads nothing over REST"),
    listenClient: async (...database) => {
      seen.database = database;
      return {
        collection: (name) => ({
          doc: (id) => ({
            onSnapshot(next, fail) {
              Object.assign(seen, { path: [name, id], next, fail });
              return () => { seen.stops += 1; };
            },
          }),
        }),
      };
    },
  });
  const rows = [];
  const errors = [];
  const stop = store.watch("runs", "run-1", (row) => rows.push(row), (error) => errors.push(error.code));
  await tick();
  assert.deepEqual([seen.database, seen.path], [["test-project", "novarium-db"], ["runs", "run-1"]]);
  seen.next({ exists: true, id: "run-1", data: () => ({ a: 1 }) });
  seen.next({ exists: false });
  assert.deepEqual(rows, [{ id: "run-1", data: { a: 1 } }, null]);
  stop();
  seen.next({ exists: false });
  seen.fail(new Error("late"));
  assert.deepEqual([rows.length, errors.length, seen.stops], [2, 0, 1]);
  store.watch("runs", "run-1", assert.fail, (error) => errors.push(error.code));
  await tick();
  seen.fail(new Error("PERMISSION_DENIED secret detail"));
  assert.deepEqual(errors, ["FIRESTORE_UNAVAILABLE"]);
  // Left before the client was ready: no listener is ever opened.
  seen.path = null;
  store.watch("runs", "run-2", assert.fail, assert.fail)();
  await tick();
  assert.equal(seen.path, null);
  assert.throws(() => store.watch("runs", "a/b", assert.fail, assert.fail));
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

test("a message missing from the history for a moment is read again, without a second start", async (t) => {
  const items = [];
  const p = page(t, { items });
  Object.defineProperty(p.window.document, "hidden", { value: false });
  p.followAgentRun("run-1");
  p.streams[0].say("ready", { messageId: RESULT.id });
  await tick(20);
  assert.deepEqual(p.shown, []);
  assert.ok(p.agentRuns.has("run-1"), "the run stays followed");
  items.push(RESULT);
  p.window.document.dispatchEvent(new p.window.Event("visibilitychange"));
  p.streams[1].say("ready", { messageId: RESULT.id });
  await tick(20);
  assert.deepEqual(p.shown, [RESULT.content]);
  assert.equal(p.agentRuns.size, 0);
  assert.ok(p.asked.every((url) => url === "/memory/conversation/chat-1"));
});

test("a missing message is also read again by itself, a limited number of times", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = page(t);
  p.followAgentRun("run-1");
  for (let index = 0; index < 6; index += 1) {
    p.streams.at(-1).say("ready", { messageId: RESULT.id });
    for (let turn = 0; turn < 5; turn += 1) await new Promise(setImmediate);
    t.mock.timers.tick(20_000);
  }
  assert.equal(p.streams.length, 4);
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
