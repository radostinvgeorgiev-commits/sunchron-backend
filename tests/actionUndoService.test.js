import { test } from "node:test";
import assert from "node:assert/strict";
import {
  recordAction,
  listRecentActions,
  undoLastAction,
  _clearStore,
} from "../src/services/actionUndoService.js";

test("записва действие и връща пълния запис", () => {
  _clearStore();
  const action = recordAction("user1", {
    actionType: "theme-change",
    label: "Смяна на тема",
    beforeState: { theme: "cosmos" },
    afterState: { theme: "day" },
  });
  assert.equal(typeof action.id, "string");
  assert.equal(action.ownerId, "user1");
  assert.equal(action.actionType, "theme-change");
  assert.equal(action.label, "Смяна на тема");
  assert.deepEqual(action.beforeState, { theme: "cosmos" });
  assert.deepEqual(action.afterState, { theme: "day" });
  assert.equal(typeof action.createdAt, "string");
  assert.equal(action.undoneAt, null);
});

test("спазва лимита от 50 действия на потребител", () => {
  _clearStore();
  for (let i = 0; i < 60; i++) {
    recordAction("user1", {
      actionType: "task-add",
      label: `Задача ${i}`,
      beforeState: null,
      afterState: { id: i },
    });
  }
  const recent = listRecentActions("user1", 100);
  assert.equal(recent.length, 50);
  assert.equal(recent[0].label, "Задача 59");
  assert.equal(recent[49].label, "Задача 10");
});

test("изолира действията между различни потребители", () => {
  _clearStore();
  recordAction("userA", { actionType: "memory-archive", label: "Архив A" });
  recordAction("userB", { actionType: "memory-archive", label: "Архив B" });
  recordAction("userA", { actionType: "task-add", label: "Задача A" });

  const a = listRecentActions("userA", 10);
  const b = listRecentActions("userB", 10);
  assert.equal(a.length, 2);
  assert.equal(b.length, 1);
  assert.equal(a[0].label, "Задача A");
  assert.equal(b[0].label, "Архив B");
});

test("успешно undo връща beforeState и маркира undoneAt", () => {
  _clearStore();
  const action = recordAction("user1", {
    actionType: "move-item",
    label: "Преместване",
    beforeState: { pos: 1 },
    afterState: { pos: 2 },
  });
  const restored = undoLastAction("user1", action.id);
  assert.deepEqual(restored, { pos: 1 });
  const listed = listRecentActions("user1", 1)[0];
  assert.equal(typeof listed.undoneAt, "string");
});

test("отказва повторно undo на вече върнато действие", () => {
  _clearStore();
  const action = recordAction("user1", {
    actionType: "theme-change",
    beforeState: { theme: "cosmos" },
    afterState: { theme: "gold" },
  });
  undoLastAction("user1", action.id);
  assert.throws(() => undoLastAction("user1", action.id), /already undone/);
});

test("отказва запис с пароли, токени или вложени тайни", () => {
  _clearStore();
  assert.throws(
    () =>
      recordAction("user1", {
        actionType: "login",
        beforeState: { password: "secret" },
        afterState: null,
      }),
    /Sensitive data/,
  );
  assert.throws(
    () =>
      recordAction("user1", {
        actionType: "api",
        beforeState: null,
        afterState: { nested: { api_key: "xyz" } },
      }),
    /Sensitive data/,
  );
});
