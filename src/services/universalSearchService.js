const MAX_LIMIT = 50;
const SNIPPET_LEN = 160;

function normalize(text) {
  if (typeof text !== "string") return "";
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

function getText(item) {
  return [
    item.title,
    item.name,
    item.fact,
    item.content,
    item.text,
    item.body,
    item.description,
    item.snippet,
  ]
    .filter((value) => typeof value === "string" && value.trim())
    .join(" ");
}

function getTitle(item) {
  return (
    (typeof item.title === "string" && item.title.trim()) ||
    (typeof item.name === "string" && item.name.trim()) ||
    (typeof item.fact === "string" && item.fact.trim().slice(0, 80)) ||
    ""
  );
}

function scoreItem(item, words, normQuery) {
  const title = normalize(getTitle(item));
  const full = normalize(getText(item));
  if (!full) return 0;

  let score = 0;
  const titleHits = words.filter((w) => title.includes(w)).length;
  const fullHits = words.filter((w) => full.includes(w)).length;
  if (titleHits === 0 && fullHits === 0) return 0;

  if (title.includes(normQuery) && normQuery.length > 1) score += 50;
  score += titleHits * 10;
  score += fullHits * 3;

  if (titleHits === words.length && words.length > 0) score += 15;
  if (fullHits === words.length && words.length > 0) score += 5;

  return score;
}

function makeSnippet(item, words) {
  const text = getText(item).replace(/\s+/g, " ").trim();
  if (!text) return "";
  const norm = normalize(text);
  let pos = -1;
  for (const w of words) {
    const i = norm.indexOf(w);
    if (i !== -1) {
      pos = i;
      break;
    }
  }
  if (pos === -1) pos = 0;
  const start = Math.max(0, pos - 40);
  const hasPrefix = start > 0;
  const maxBody = SNIPPET_LEN - (hasPrefix ? 1 : 0);
  const needsSuffix = start + maxBody < text.length;
  const bodyLen = maxBody - (needsSuffix ? 1 : 0);
  let snippet = text.slice(start, start + bodyLen).trim();
  if (hasPrefix) snippet = `…${snippet}`;
  if (needsSuffix) snippet = `${snippet}…`;
  return snippet.slice(0, SNIPPET_LEN);
}

export function searchUserWorkspace({
  ownerId,
  query,
  sources = {},
  limit = 20,
} = {}) {
  if (!ownerId || typeof ownerId !== "string") {
    throw new Error("ownerId is required");
  }

  const normQuery = normalize(query);
  if (!normQuery) return [];

  const words = normQuery.split(" ").filter((w) => w.length > 0);
  if (words.length === 0) return [];

  const safeLimit = Math.min(Math.max(1, Number(limit) | 0 || 20), MAX_LIMIT);

  const buckets = [
    ["memory", sources.memories || []],
    ["conversation", sources.conversations || []],
    ["file", sources.files || []],
    ["task", sources.tasks || []],
  ];

  const results = [];

  for (const [sourceType, list] of buckets) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || item.ownerId !== ownerId) continue;
      const score = scoreItem(item, words, normQuery);
      if (score <= 0) continue;
      results.push({
        sourceType,
        id: item.id,
        title: getTitle(item) || "(без заглавие)",
        snippet: makeSnippet(item, words),
        score,
        updatedAt: item.updatedAt || item.createdAt || null,
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ta = a.updatedAt ? Date.parse(a.updatedAt) || 0 : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) || 0 : 0;
    return tb - ta;
  });

  return results.slice(0, safeLimit);
}
