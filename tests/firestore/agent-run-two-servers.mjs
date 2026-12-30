// Two separate processes over one real Firestore (Google's emulator): the
// first holds the open conversation, the second saves the agent's result.
// Not part of `npm test`, because it needs Java and the emulator:
//   java -jar cloud-firestore-emulator.jar --port 8089
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8089 node tests/firestore/agent-run-two-servers.mjs
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import express from "express";

import { createTaskRunsRouter } from "../../src/routes/taskRunsRouter.js";
import {
  completeClaudeAgentTask,
  dispatchClaudeAgentTask,
  watchClaudeAgentRun,
} from "../../src/services/claudeAgentSessionService.js";
import { createFirestoreDocumentStore } from "../../src/services/firestoreDocumentStore.js";
import { createFirestoreTaskStore } from "../../src/services/firestoreTaskStore.js";
import { createTaskDraft } from "../../src/services/taskManagementService.js";

const host = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host || "", /^(?:127\.0\.0\.1|localhost):\d+$/u, "only a local emulator is used");
const env = {
  GOOGLE_CLOUD_PROJECT: "test-project",
  CLAUDE_AGENT_ROUTINE_ID: "trig_01ABCDEFGHJKLMNOP",
  CLAUDE_AGENT_ROUTINE_TOKEN: `sk-ant-oat01-${"t".repeat(40)}`,
  MCP_CLAUDE_AGENT_RESULT_ENABLED: "true",
};
let restReads = 0;
const documentStore = createFirestoreDocumentStore({
  env,
  fetchImpl: (url, options) => {
    if (String(url).startsWith("http://metadata")) return Response.json({ access_token: "owner", expires_in: 3600 });
    restReads += 1;
    return fetch(String(url).replace("https://firestore.googleapis.com", `http://${host}`), {
      ...options,
      headers: { ...options.headers, Authorization: "Bearer owner" },
    });
  },
});
const ownerId = "owner-1";
const identity = {
  id: "subject-1", role: "owner", memoryOwnerId: ownerId, clientId: "synchron-claude", grantId: "grant-1",
  scopes: ["synchron:read", "synchron:agent.result"],
};
const SESSION = "session_01HJKLMNOPQRSTUVWXYZ";

if (process.send) {
  process.on("message", async (args) => {
    process.send(await completeClaudeAgentTask(identity, args, { env, documentStore }));
    process.disconnect();
  });
} else {
  await documentStore.set("synchron-mcp-oauth-grants-v1", identity.grantId, {
    ...identity, subject: identity.id, revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const client = createFirestoreTaskStore({ env, documentStore });
  const task = await createTaskDraft({ ownerId, title: "Провери main" }, { client });
  let text = "";
  let starts = 0;
  const { runId } = await dispatchClaudeAgentTask(
    { ownerId, role: "owner", sessionId: "chat-1", message: `Възложи задача ${task.id} на Claude агента` },
    {
      env, documentStore,
      executeWrite: ({ execute }) => execute(),
      fetchImpl: async (_url, { body }) => {
        starts += 1;
        ({ text } = JSON.parse(body));
        return Response.json({ type: "routine_fire", claude_code_session_id: SESSION });
      },
    },
  );
  let watching = 0;
  const app = express();
  app.use((req, _res, next) => { req.owner = { memoryOwnerId: req.get("X-Owner") }; next(); });
  app.use("/", createTaskRunsRouter({
    watchAgentRun: (key, onState, onError) => {
      watching += 1;
      const stop = watchClaudeAgentRun(key, onState, onError, { env, documentStore });
      return () => { watching -= 1; stop(); };
    },
  }));
  const server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const events = (owner, sessionId, signal) =>
    fetch(`http://127.0.0.1:${server.address().port}/${runId}/events?sessionId=${sessionId}`, { headers: { "X-Owner": owner }, signal });
  const firstChunk = async (response) => new TextDecoder().decode((await response.body.getReader().read()).value);

  assert.equal((await events("owner-2", "chat-1")).status, 404);
  assert.equal((await events(ownerId, "chat-2")).status, 404);

  // Leaving stops the watch.
  const leave = new AbortController();
  await firstChunk(await events(ownerId, "chat-1", leave.signal));
  assert.equal(watching, 1);
  leave.abort();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(watching, 0);

  const open = await events(ownerId, "chat-1");
  const heard = open.text().then((body) => ({ body, at: Date.now() }));
  await new Promise((resolve) => setTimeout(resolve, 6_000));
  const quiet = restReads;
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.equal(restReads, quiet, "nothing is read while it waits");

  const field = (name) => new RegExp(`^${name}: (.+)$`, "mu").exec(text)[1];
  const other = fork(fileURLToPath(import.meta.url));
  const saved = new Promise((resolve) => other.once("message", (answer) => resolve({ answer, at: Date.now() })));
  other.send({ taskId: field("taskId"), runId, ticket: field("ticket"), sessionId: SESSION, result: "main е на 0d7291a" });
  const [{ body, at }, { answer, at: savedAt }] = await Promise.all([heard, saved]);
  assert.equal(answer.status, "completed");
  assert.equal(body.match(/event: ready/gu).length, 1);
  assert.doesNotMatch(body, /0d7291a/u);
  // Connected again: the first snapshot already has the same message.
  const again = await (await events(ownerId, "chat-1")).text();
  const id = /"messageId":"([^"]+)"/u.exec(body)[1];
  assert.ok(again.includes(id));
  assert.equal(watching, 0);
  assert.equal(starts, 1);
  console.log(`ok: other process ${other.pid}, signal ${at - savedAt} ms after its answer, one result, one start`);
  process.exit(0);
}
