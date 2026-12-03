import { randomUUID } from "node:crypto";

const MAX_ACTIONS_PER_USER = 50;
const store = new Map(); // ownerId -> Action[]

function containsSensitive(value, depth = 0) {
  if (value == null || typeof value !== "object" || depth > 6) return false;
  if (Array.isArray(value)) {
    return value.some((item) => containsSensitive(item, depth + 1));
  }
  for (const [key, nested] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (
      lower.includes("password") ||
      lower.includes("token") ||
      lower.includes("secret") ||
      lower.includes("apikey") ||
      lower.includes("api_key") ||
      lower.includes("authorization") ||
      lower.includes("cookie")
    ) {
      return true;
    }
    if (containsSensitive(nested, depth + 1)) return true;
  }
  return false;
}

export function recordAction(ownerId, entry) {
  if (!ownerId || typeof ownerId !== "string") {
    throw new Error("ownerId is required");
  }
  if (!entry || typeof entry.actionType !== "string" || !entry.actionType.trim()) {
    throw new Error("actionType is required");
  }
  if (containsSensitive(entry.beforeState) || containsSensitive(entry.afterState)) {
    throw new Error("Sensitive data (passwords/tokens) is not allowed");
  }

  const action = {
    id: randomUUID(),
    ownerId,
    actionType: entry.actionType.trim(),
    label: typeof entry.label === "string" ? entry.label.trim().slice(0, 200) : "",
    beforeState: entry.beforeState === undefined ? null : structuredClone(entry.beforeState),
    afterState: entry.afterState === undefined ? null : structuredClone(entry.afterState),
    createdAt: new Date().toISOString(),
    undoneAt: null,
  };

  if (!store.has(ownerId)) {
    store.set(ownerId, []);
  }
  const list = store.get(ownerId);
  list.push(action);
  if (list.length > MAX_ACTIONS_PER_USER) {
    list.splice(0, list.length - MAX_ACTIONS_PER_USER);
  }
  return structuredClone(action);
}

export function listRecentActions(ownerId, limit = 20) {
  if (!ownerId || typeof ownerId !== "string") return [];
  const list = store.get(ownerId) || [];
  const safeLimit = Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 20;
  const n = Math.max(0, Math.min(safeLimit, list.length));
  if (n === 0) return [];
  return list.slice(-n).reverse().map((item) => structuredClone(item));
}

export function undoLastAction(ownerId, actionId) {
  if (!ownerId || !actionId) {
    throw new Error("ownerId and actionId are required");
  }
  const list = store.get(ownerId) || [];
  const action = list.find((item) => item.id === actionId);
  if (!action) {
    throw new Error("Action not found");
  }
  if (action.undoneAt) {
    throw new Error("Action already undone");
  }
  action.undoneAt = new Date().toISOString();
  return structuredClone(action.beforeState);
}

export function _clearStore() {
  store.clear();
}
