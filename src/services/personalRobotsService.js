import { randomUUID } from "node:crypto";

const VALID_DECISIONS = new Set(["allow", "ask", "block"]);

const TEMPLATES = Object.freeze([
  Object.freeze({
    id: "morning-secretary",
    name: "Сутрешен секретар",
    description: "Обобщава деня, задачи и важни съобщения",
    defaultPermissions: Object.freeze({ read: "allow", write: "ask", send: "ask" }),
  }),
  Object.freeze({
    id: "deadline-watcher",
    name: "Пазач на срокове и сметки",
    description: "Следи срокове, сметки и напомняния",
    defaultPermissions: Object.freeze({ read: "allow", write: "ask", send: "ask" }),
  }),
  Object.freeze({
    id: "topic-digest",
    name: "Следене на теми",
    description: "Събира новини и обновления по избрани теми",
    defaultPermissions: Object.freeze({ read: "allow", write: "ask", send: "ask" }),
  }),
]);

const robots = new Map(); // ownerId -> Robot[]

function normalizePermissions(overrides = {}) {
  const merged = { read: "allow", write: "ask", send: "ask" };
  if (overrides && typeof overrides === "object") {
    for (const [action, decision] of Object.entries(overrides)) {
      merged[action] = VALID_DECISIONS.has(decision) ? decision : "ask";
    }
  }
  return merged;
}

export function listRobotTemplates() {
  return TEMPLATES.map((t) => ({
    ...t,
    defaultPermissions: { ...t.defaultPermissions },
  }));
}

export function createUserRobot(ownerId, opts = {}) {
  if (!ownerId || typeof ownerId !== "string") throw new Error("ownerId is required");
  const template = TEMPLATES.find((t) => t.id === opts.templateId);
  if (!template) throw new Error("Unknown template");

  const scheduleTime =
    typeof opts.scheduleTime === "string" && /^\d{2}:\d{2}$/.test(opts.scheduleTime)
      ? opts.scheduleTime
      : "07:00";

  const robot = {
    id: randomUUID(),
    ownerId,
    templateId: template.id,
    name: template.name,
    scheduleTime,
    timeZone: typeof opts.timeZone === "string" && opts.timeZone.trim() ? opts.timeZone.trim() : "Europe/Sofia",
    enabled: opts.enabled !== false,
    permissions: normalizePermissions(opts.permissions),
    createdAt: new Date().toISOString(),
  };

  if (!robots.has(ownerId)) robots.set(ownerId, []);
  robots.get(ownerId).push(robot);
  return structuredClone(robot);
}

export function listUserRobots(ownerId) {
  return (robots.get(ownerId) || []).map((r) => structuredClone(r));
}

export function toggleUserRobot(ownerId, robotId, enabled) {
  const list = robots.get(ownerId) || [];
  const robot = list.find((r) => r.id === robotId);
  if (!robot) throw new Error("Robot not found");
  robot.enabled = Boolean(enabled);
  return structuredClone(robot);
}

export function evaluateRobotAction(robot, actionKind) {
  if (!robot || !robot.permissions) return "ask";
  const perm = robot.permissions[actionKind];
  if (VALID_DECISIONS.has(perm)) return perm;
  return "ask";
}

export function _clearRobots() {
  robots.clear();
}
