import { randomUUID } from "node:crypto";

const groups = new Map(); // groupId -> Group
const byOwner = new Map(); // ownerId -> groupId[]

const ROLES = Object.freeze(["owner", "adult", "senior", "child"]);

export function createFamilyGroup(ownerId, name) {
  if (!ownerId || typeof ownerId !== "string") throw new Error("ownerId is required");
  if (!name || typeof name !== "string" || !name.trim()) throw new Error("name is required");

  const groupId = randomUUID();
  const group = {
    id: groupId,
    name: name.trim().slice(0, 120),
    ownerId,
    members: [{ memberId: ownerId, role: "owner" }],
    sharedItems: [],
    legacyRules: [],
    createdAt: new Date().toISOString(),
  };

  groups.set(groupId, group);
  if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
  byOwner.get(ownerId).push(groupId);
  return structuredClone(group);
}

export function addFamilyMember(ownerId, groupId, { memberId, role } = {}) {
  const group = groups.get(groupId);
  if (!group || group.ownerId !== ownerId) throw new Error("Group not found or access denied");
  if (!memberId || typeof memberId !== "string") throw new Error("memberId is required");
  if (!ROLES.includes(role)) throw new Error("Invalid role");
  if (group.members.some((m) => m.memberId === memberId)) throw new Error("Member already exists");

  group.members.push({ memberId, role });
  return { memberId, role };
}

export function shareItemWithFamily(ownerId, groupId, { itemId, scope } = {}) {
  const group = groups.get(groupId);
  if (!group || group.ownerId !== ownerId) throw new Error("Group not found or access denied");
  if (!itemId || typeof itemId !== "string") throw new Error("itemId is required");

  // Never share personal memory by default
  const safeScope = scope === "memory" ? "none" : scope || "selected";
  if (safeScope === "none") throw new Error("Personal memory cannot be shared by default");

  const entry = { itemId, scope: safeScope, sharedAt: new Date().toISOString() };
  group.sharedItems.push(entry);
  return { ...entry };
}

export function setLegacyRule(ownerId, groupId, { heirId, archiveIds, confirmed } = {}) {
  const group = groups.get(groupId);
  if (!group || group.ownerId !== ownerId) throw new Error("Group not found or access denied");
  if (confirmed !== true) throw new Error("Explicit confirmation required for digital legacy");
  if (!heirId || typeof heirId !== "string" || !Array.isArray(archiveIds)) {
    throw new Error("heirId and archiveIds required");
  }

  const rule = {
    heirId,
    archiveIds: archiveIds.filter((id) => typeof id === "string" && id.trim()),
    confirmed: true,
    setAt: new Date().toISOString(),
  };
  group.legacyRules.push(rule);
  return structuredClone(rule);
}

export function listFamilySummary(ownerId, groupId) {
  const group = groups.get(groupId);
  if (!group) return null;
  const isMember = group.members.some((m) => m.memberId === ownerId);
  if (!isMember && group.ownerId !== ownerId) return null;

  return {
    id: group.id,
    name: group.name,
    ownerId: group.ownerId,
    members: group.members.map((m) => ({ ...m })),
    sharedItemsCount: group.sharedItems.length,
    legacyRulesCount: group.legacyRules.length,
  };
}

export function _clearFamily() {
  groups.clear();
  byOwner.clear();
}
