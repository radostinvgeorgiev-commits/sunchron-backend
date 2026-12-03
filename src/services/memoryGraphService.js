const MAX_NODES = 200;

function isSensitive(value) {
  if (value == null || typeof value !== 'object') return false;
  const keys = Object.keys(value).map(k => k.toLowerCase());
  return keys.some(k =>
    k.includes('password') ||
    k.includes('token') ||
    k.includes('secret') ||
    k.includes('apikey') ||
    k.includes('api_key')
  );
}

function extractEntities(text) {
  if (typeof text !== 'string') return { people: [], projects: [], topics: [], decisions: [] };
  const lower = text.toLowerCase();
  const people = [];
  const projects = [];
  const topics = [];
  const decisions = [];

  // simple keyword extraction
  const personMatch = lower.match(/(?:среща с|разговор с|екипът на)\s+([\wа-яА-Я\s]{2,30})/g);
  if (personMatch) people.push(...personMatch.map(m => m.replace(/.*\s/, '').trim()));

  if (lower.includes('проект') || lower.includes('project')) {
    const m = text.match(/(?:проект|project)\s+([\wа-яА-Я0-9\s-]{2,40})/i);
    if (m) projects.push(m[1].trim());
  }
  if (lower.includes('тема') || lower.includes('topic') || lower.includes('за')) {
    topics.push(text.slice(0, 60).trim());
  }
  if (lower.includes('реших') || lower.includes('decided') || lower.includes('решение')) {
    decisions.push(text.slice(0, 80).trim());
  }

  return { people, projects, topics, decisions };
}

export function buildMemoryGraph({ ownerId, memories = [] } = {}) {
  if (!ownerId || typeof ownerId !== 'string') {
    throw new Error('ownerId is required');
  }

  const nodes = [];
  const edges = [];
  const seen = new Set();
  let nodeId = 0;

  const addNode = (type, label, sourceId) => {
    if (nodes.length >= MAX_NODES) return null;
    const key = `${type}:${label.toLowerCase()}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const id = `n${++nodeId}`;
    nodes.push({ id, type, label, sourceId });
    return id;
  };

  const filtered = memories.filter(m => m && m.ownerId === ownerId && !isSensitive(m));

  for (const mem of filtered) {
    const text = [mem.title, mem.content, mem.text].filter(Boolean).join(' ');
    if (!text || isSensitive({ text })) continue;

    const entities = extractEntities(text);
    const memNode = addNode('memory', mem.title || mem.id || 'memory', mem.id);

    for (const p of entities.people) {
      const id = addNode('person', p, mem.id);
      if (id && memNode) edges.push({ from: memNode, to: id, type: 'mentions' });
    }
    for (const p of entities.projects) {
      const id = addNode('project', p, mem.id);
      if (id && memNode) edges.push({ from: memNode, to: id, type: 'about' });
    }
    for (const t of entities.topics) {
      const id = addNode('topic', t.slice(0, 50), mem.id);
      if (id && memNode) edges.push({ from: memNode, to: id, type: 'related' });
    }
    for (const d of entities.decisions) {
      const id = addNode('decision', d.slice(0, 50), mem.id);
      if (id && memNode) edges.push({ from: memNode, to: id, type: 'contains' });
    }
  }

  return {
    ownerId,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    nodes,
    edges
  };
}
