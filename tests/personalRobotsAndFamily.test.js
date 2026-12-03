import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listRobotTemplates,
  createUserRobot,
  listUserRobots,
  toggleUserRobot,
  evaluateRobotAction,
  _clearRobots,
} from "../src/services/personalRobotsService.js";
import {
  createFamilyGroup,
  addFamilyMember,
  shareItemWithFamily,
  setLegacyRule,
  listFamilySummary,
  _clearFamily,
} from "../src/services/familyWorkspaceService.js";

test("шаблоните за роботи са налични", () => {
  const templates = listRobotTemplates();
  assert.equal(templates.length, 3);
  const ids = templates.map((t) => t.id);
  assert.ok(ids.includes("morning-secretary"));
  assert.ok(ids.includes("deadline-watcher"));
  assert.ok(ids.includes("topic-digest"));
});

test("създава, изброява и превключва робот", () => {
  _clearRobots();
  const robot = createUserRobot("user1", {
    templateId: "morning-secretary",
    scheduleTime: "06:30",
    enabled: true,
  });
  assert.equal(robot.templateId, "morning-secretary");
  assert.equal(robot.enabled, true);

  const list = listUserRobots("user1");
  assert.equal(list.length, 1);

  const toggled = toggleUserRobot("user1", robot.id, false);
  assert.equal(toggled.enabled, false);
});

test("fail-closed оценка на действия", () => {
  _clearRobots();
  const robot = createUserRobot("user1", { templateId: "deadline-watcher" });
  assert.equal(evaluateRobotAction(robot, "read"), "allow");
  assert.equal(evaluateRobotAction(robot, "write"), "ask");
  assert.equal(evaluateRobotAction(robot, "send"), "ask");
  assert.equal(evaluateRobotAction(robot, "unknown-action"), "ask");
  assert.equal(evaluateRobotAction(null, "read"), "ask");
});

test("семейни роли и изолация", () => {
  _clearFamily();
  const group = createFamilyGroup("owner1", "Семейство Георгиеви");
  assert.equal(group.members[0].role, "owner");

  addFamilyMember("owner1", group.id, { memberId: "adult1", role: "adult" });
  addFamilyMember("owner1", group.id, { memberId: "senior1", role: "senior" });
  addFamilyMember("owner1", group.id, { memberId: "child1", role: "child" });

  const summary = listFamilySummary("owner1", group.id);
  assert.equal(summary.members.length, 4);
  assert.ok(summary.members.some((m) => m.role === "senior"));
  assert.ok(summary.members.some((m) => m.role === "child"));
  assert.equal(listFamilySummary("stranger", group.id), null);
});

test("личната памет не се споделя по подразбиране", () => {
  _clearFamily();
  const group = createFamilyGroup("owner1", "Тест");
  assert.throws(
    () => shareItemWithFamily("owner1", group.id, { itemId: "mem1", scope: "memory" }),
    /Personal memory cannot be shared/,
  );

  const shared = shareItemWithFamily("owner1", group.id, {
    itemId: "task1",
    scope: "selected",
  });
  assert.equal(shared.scope, "selected");
});

test("дигиталното наследство изисква изрично потвърждение", () => {
  _clearFamily();
  const group = createFamilyGroup("owner1", "Наследство");
  assert.throws(
    () =>
      setLegacyRule("owner1", group.id, {
        heirId: "heir1",
        archiveIds: ["a1"],
        confirmed: false,
      }),
    /Explicit confirmation required/,
  );

  const rule = setLegacyRule("owner1", group.id, {
    heirId: "heir1",
    archiveIds: ["a1", "a2"],
    confirmed: true,
  });
  assert.equal(rule.confirmed, true);
  assert.equal(rule.archiveIds.length, 2);

  const summary = listFamilySummary("owner1", group.id);
  assert.equal(summary.legacyRulesCount, 1);
});
