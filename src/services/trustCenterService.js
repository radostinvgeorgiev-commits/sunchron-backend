/**
 * Т. 40 — Център за доверие
 * 1-клик преглед на данните, експорт JSON, изтриване с потвърждение.
 * Никога не записва пароли/токени.
 */

const SENSITIVE_KEYS = ['password', 'token', 'secret', 'apikey', 'api_key', 'cookie', 'authorization'];

function isSensitiveKey(key) {
  const k = String(key || '').toLowerCase();
  return SENSITIVE_KEYS.some(s => k.includes(s));
}

function sanitizeValue(value, depth = 0) {
  if (depth > 8) return null;
  if (value == null) return value;
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(v => sanitizeValue(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isSensitiveKey(k)) continue;
    out[k] = sanitizeValue(v, depth + 1);
  }
  return out;
}

/**
 * Събира преглед на данните на потребителя (без тайни).
 * @param {{ ownerId: string, profile?: object, memories?: array, conversations?: array, tasks?: array }}
 */
export function buildDataOverview({ ownerId, profile = {}, memories = [], conversations = [], tasks = [] } = {}) {
  if (!ownerId || typeof ownerId !== 'string') {
    throw new Error('ownerId is required');
  }

  const safeProfile = sanitizeValue(profile) || {};
  const safeMemories = (memories || [])
    .filter(m => m && m.ownerId === ownerId)
    .map(m => sanitizeValue(m));
  const safeConversations = (conversations || [])
    .filter(c => c && c.ownerId === ownerId)
    .map(c => sanitizeValue(c));
  const safeTasks = (tasks || [])
    .filter(t => t && t.ownerId === ownerId)
    .map(t => sanitizeValue(t));

  return {
    ownerId,
    generatedAt: new Date().toISOString(),
    counts: {
      memories: safeMemories.length,
      conversations: safeConversations.length,
      tasks: safeTasks.length
    },
    profile: safeProfile,
    memories: safeMemories,
    conversations: safeConversations,
    tasks: safeTasks
  };
}

/**
 * Експорт като JSON за сваляне.
 */
export function exportUserDataAsJson(overview) {
  if (!overview || !overview.ownerId) {
    throw new Error('overview with ownerId is required');
  }
  return {
    filename: `novarium-data-${overview.ownerId}-${Date.now()}.json`,
    mimeType: 'application/json; charset=utf-8',
    content: JSON.stringify(overview, null, 2)
  };
}

/**
 * Заявка за изтриване — изисква изрично потвърждение.
 * Връща само план; реалното триене е извън от този модул.
 */
export function requestFullDeletion({ ownerId, confirmed = false } = {}) {
  if (!ownerId || typeof ownerId !== 'string') {
    throw new Error('ownerId is required');
  }
  if (!confirmed) {
    throw new Error('Explicit confirmation required for full deletion');
  }
  return {
    ownerId,
    action: 'delete-all',
    status: 'pending-execution',
    requestedAt: new Date().toISOString(),
    message: 'Deletion confirmed. Execution is performed by the data layer after this plan.'
  };
}
