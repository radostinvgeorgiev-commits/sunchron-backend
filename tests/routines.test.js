import test from "node:test";
import assert from "node:assert/strict";

import {
  createRoutinesService,
  STARTER_ROUTINES,
} from "../src/services/routinesService.js";

function memoryStore() {
  const docs = new Map();
  return {
    async get(collection, id) {
      const data = docs.get(`${collection}/${id}`);
      return data ? { data: structuredClone(data) } : null;
    },
    async commitOperations([op]) {
      docs.set(`${op.collection}/${op.id}`, structuredClone(op.data));
    },
  };
}

test("routines service creates, toggles, runs, and removes routines per account", async () => {
  const service = createRoutinesService({ store: memoryStore(), now: () => 5000 });
  assert.ok(STARTER_ROUTINES.length >= 4);

  let items = await service.create("maria", {
    title: "Сутрешен план",
    prompt: "Подготви 3 приоритета за днес",
    schedule: "daily",
    specialist: "business",
  });
  assert.equal(items.length, 1);
  assert.equal(items[0].specialist, "business");
  assert.equal(items[0].enabled, true);

  // Other account has isolated routines.
  assert.deepEqual(await service.list("ivan"), []);

  items = await service.toggle("maria", items[0].id, false);
  assert.equal(items[0].enabled, false);

  const ran = await service.run("maria", items[0].id);
  assert.equal(ran.routine.lastRunAt, 5000);

  items = await service.remove("maria", items[0].id);
  assert.equal(items.length, 0);
});
