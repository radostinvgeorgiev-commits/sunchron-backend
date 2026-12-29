import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createRequireOwnerSession } from "../src/middleware/ownerAuth.js";
import { createTaskRunsRouter } from "../src/routes/taskRunsRouter.js";
import { createKnowledgeFilesRouter } from "../src/routes/knowledgeFilesRouter.js";
import { voiceRequestBinding } from "../src/utils/voiceBinding.js";

const A = { id: "a", memoryOwnerId: "fixture:a", authProvider: "identity-platform", role: "owner" };
const B = { id: "b", memoryOwnerId: "fixture:b", authProvider: "identity-platform", role: "member" };
test("the existing private lists fence the panel binding before reading the authenticated account", async () => {
  const calls = [];
  let current = A;
  const app = express();
  app.use(createRequireOwnerSession({ getUserSession: async () => ({user: current}), getSession: async () => null }));
  app.use("/api/task-runs", createTaskRunsRouter({ list: async ({ownerId}) => { calls.push(["tasks", ownerId]); return [{title: ownerId}]; } }));
  app.use("/api/knowledge-files", createKnowledgeFilesRouter({ service: { list: async ownerId => { calls.push(["uploads", ownerId]); return [{name: ownerId}]; } } }));
  const api = request(app);
  const paths = ["/api/task-runs?limit=10", "/api/knowledge-files"];
  for (const path of paths) await api.get(path).set("X-Novarium-Panel-Binding", voiceRequestBinding(A)).expect(200).expect("Cache-Control", "no-store");
  assert.deepEqual(calls, [["tasks", A.memoryOwnerId], ["uploads", A.memoryOwnerId]]);
  current = B;
  for (const path of paths) {
    await api.get(path).set("X-Novarium-Panel-Binding", voiceRequestBinding(A)).expect(409);
    await api.get(path).set("X-Novarium-Panel-Binding", "").expect(409);
    await api.get(path).set("X-Novarium-Panel-Binding", voiceRequestBinding({...B,role:"owner"})).expect(409);
    await api.get(path).set("X-Novarium-Panel-Binding", voiceRequestBinding({...B,authProvider:"google"})).expect(409);
  }
  assert.equal(calls.length, 2);
  for (const path of paths) await api.get(path).set("X-Novarium-Panel-Binding", voiceRequestBinding(B)).expect(200);
  for (const path of paths) await api.get(path).expect(200); // existing authenticated clients unchanged
  assert.deepEqual(calls.slice(2), [["tasks",B.memoryOwnerId],["uploads",B.memoryOwnerId],["tasks",B.memoryOwnerId],["uploads",B.memoryOwnerId]]);
});
