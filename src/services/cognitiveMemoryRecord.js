const LAYERS = new Set(["episodic", "semantic", "procedural"]);
const KINDS = new Set([
  "fact",
  "relation",
  "decision",
  "goal",
  "event",
  "attempt",
  "outcome",
  "rule",
  "preference",
  "style",
  "lesson",
]);
const STATUSES = new Set(["proposed", "active", "superseded", "archived"]);
const CONFIDENCE_VALUES = new Set([
  "user-confirmed",
  "user-stated",
  "observed",
  "inferred",
  "system",
]);

const MAX_SOURCE_REFS = 8;
const MAX_HINTS = 16;
const MAX_HINT_LENGTH = 80;
const MAX_REFERENCE_ID_LENGTH = 200;

function clean(value, maxLength) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxLength);
}

function unique(values) {
  return [...new Set(values.map(String).filter(Boolean))];
}

export function normalizeCognitiveSourceRefs(value) {
  if (!Array.isArray(value)) return [];
  const refs = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const type = clean(item.type, 40).replace(/[^A-Za-z0-9._:-]/gu, "");
    const id = clean(item.id, MAX_REFERENCE_ID_LENGTH);
    if (!type || !id) continue;
    refs.push({ type, id });
    if (refs.length >= MAX_SOURCE_REFS) break;
  }
  return refs.filter(
    (item, index) =>
      refs.findIndex(
        (candidate) =>
          candidate.type === item.type && candidate.id === item.id,
      ) === index,
  );
}

export function normalizeCognitiveIndexHints(value) {
  return unique(
    (Array.isArray(value) ? value : [])
      .map((item) =>
        clean(item, MAX_HINT_LENGTH)
          .replace(/[^\p{L}\p{N}._:-]/gu, " ")
          .replace(/\s+/gu, " ")
          .trim(),
      )
      .filter(Boolean),
  ).slice(0, MAX_HINTS);
}

export function inferCognitiveMemoryKind({
  kind,
  category,
  fact,
  recordType = "profile",
  taskStatus,
} = {}) {
  if (KINDS.has(kind)) return kind;
  if (recordType === "conversation") return "event";
  if (recordType === "task") {
    return ["completed", "failed", "partial", "cancelled"].includes(taskStatus)
      ? "outcome"
      : "attempt";
  }
  if (recordType === "avatar-profile") {
    if (category === "style") return "style";
    if (category === "goals") return "goal";
    if (category === "habits" || category === "limits") return "rule";
  }
  if (category === "preference") return "preference";
  if (category === "goal") return "goal";
  if (category === "relation") return "relation";
  const text = String(fact || "").trim();
  if (
    /(?:отговаряй|пиши\s+ми|говори\s+ми|винаги|никога|правилото\s+е|преди\s+да)/iu.test(
      text,
    )
  ) {
    return "rule";
  }
  if (/(?:предпочитам|харесвам|обичам|не\s+искам\s+да)/iu.test(text)) {
    return "preference";
  }
  if (/(?:реших(?:ме)?|избрах(?:ме)?|решението\s+е|отсега\s+нататък)/iu.test(text)) {
    return "decision";
  }
  if (/(?:целта\s+ми|искам\s+да\s+постигна|дългосрочна\s+цел)/iu.test(text)) {
    return "goal";
  }
  if (category === "infrastructure" || category === "project-fact") return "fact";
  return "fact";
}

export function inferCognitiveMemoryLayer({
  layer,
  kind,
  category,
  fact,
  recordType = "profile",
} = {}) {
  if (LAYERS.has(layer)) return layer;
  if (recordType === "conversation" || recordType === "task") return "episodic";
  const resolvedKind = inferCognitiveMemoryKind({
    kind,
    category,
    fact,
    recordType,
  });
  if (["rule", "preference", "style", "lesson"].includes(resolvedKind)) {
    return "procedural";
  }
  if (["event", "attempt", "outcome"].includes(resolvedKind)) {
    return "episodic";
  }
  return "semantic";
}

export function inferCognitiveMemoryStatus({
  status,
  supersededBy,
  validTo,
} = {}) {
  if (STATUSES.has(status)) return status;
  if (clean(supersededBy, 200) || clean(validTo, 40)) return "superseded";
  return "active";
}

export function inferCognitiveMemoryConfidence({
  confidence,
  source,
  recordType = "profile",
} = {}) {
  if (CONFIDENCE_VALUES.has(confidence)) return confidence;
  if (recordType === "conversation" || recordType === "task") return "observed";
  const safeSource = clean(source, 100);
  if (safeSource === "system-canonical") return "system";
  if (safeSource === "avatar-automatic") return "user-stated";
  if (
    /(?:confirmed|confirmation|explicit|approved|update|self-test)/iu.test(
      safeSource,
    )
  ) {
    return "user-confirmed";
  }
  if (safeSource) return "inferred";
  // Legacy profile memories exist because the person or an approved import
  // caused a write; read-time normalization must not invent a weaker truth.
  return "user-confirmed";
}

export function buildCognitiveMemoryMetadata(input = {}) {
  const category = clean(input.category, 80);
  const scope = clean(input.scope, 40);
  const topicHints = Array.isArray(input.topics) ? input.topics : [];
  const factHints = Array.isArray(input.indexHints) ? input.indexHints : [];
  const layer = inferCognitiveMemoryLayer({ ...input, category });
  const kind = inferCognitiveMemoryKind({ ...input, category, layer });
  const status = inferCognitiveMemoryStatus(input);
  const confidence = inferCognitiveMemoryConfidence(input);
  const sourceRefs = normalizeCognitiveSourceRefs(input.sourceRefs);
  const indexHints = normalizeCognitiveIndexHints([
    ...factHints,
    ...topicHints,
    category,
    scope,
  ]);

  const cognitive = {
    layer,
    kind,
    status,
    confidence,
    sourceRefs,
    indexHints,
  };
  const supersedesId = clean(input.supersedesId, MAX_REFERENCE_ID_LENGTH);
  const supersededBy = clean(input.supersededBy, MAX_REFERENCE_ID_LENGTH);
  if (supersedesId) cognitive.supersedesId = supersedesId;
  if (supersededBy) cognitive.supersededBy = supersededBy;
  return Object.freeze(cognitive);
}

export function hydrateCognitiveMemoryRecord(
  record,
  { recordType = "profile" } = {},
) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const cognitive = buildCognitiveMemoryMetadata({
    ...record,
    recordType,
    sourceRefs:
      record.sourceRefs ||
      record.cognitive?.sourceRefs ||
      record.data?.sourceRefs,
    indexHints:
      record.indexHints ||
      record.cognitive?.indexHints ||
      record.data?.indexHints,
    layer: record.layer || record.cognitive?.layer,
    kind: record.kind || record.cognitive?.kind,
    status: record.status || record.cognitive?.status,
    confidence: record.confidence || record.cognitive?.confidence,
  });
  return {
    ...record,
    layer: cognitive.layer,
    kind: cognitive.kind,
    status: cognitive.status,
    confidence: cognitive.confidence,
    sourceRefs: cognitive.sourceRefs,
    indexHints: cognitive.indexHints,
    ...(cognitive.supersedesId
      ? { supersedesId: cognitive.supersedesId }
      : {}),
    ...(cognitive.supersededBy
      ? { supersededBy: cognitive.supersededBy }
      : {}),
    cognitive,
  };
}

export function conversationMessageToCognitiveRecord(message) {
  if (!message) return null;
  return hydrateCognitiveMemoryRecord(
    {
      id: message.id,
      sessionId: message.sessionId,
      fact: String(message.content || ""),
      content: String(message.content || ""),
      scope: "personal",
      role: message.role,
      source: message.source,
      createdAt: message.createdAt || null,
      updatedAt: message.createdAt || null,
      sourceRefs: message.sessionId
        ? [{ type: "conversation", id: message.sessionId }]
        : [],
      indexHints: message.sessionId ? [message.sessionId] : [],
    },
    { recordType: "conversation" },
  );
}

export function taskRunToCognitiveRecord(run) {
  if (!run) return null;
  const latest = Array.isArray(run.checkpoints) ? run.checkpoints.at(-1) : null;
  return hydrateCognitiveMemoryRecord(
    {
      id: run.id,
      fact: clean(latest?.message || run.title, 4_000),
      scope: "personal",
      source: `task:${clean(run.status, 40)}`,
      createdAt: run.createdAt || null,
      updatedAt: run.updatedAt || latest?.at || null,
      taskStatus: run.status,
      sourceRefs: [
        ...(run.sessionId
          ? [{ type: "conversation", id: run.sessionId }]
          : []),
        ...(run.id ? [{ type: "task-run", id: run.id }] : []),
      ],
      indexHints: [run.mode, run.status],
    },
    { recordType: "task" },
  );
}

export function avatarProfileToCognitiveRecords(profile = {}) {
  const fields = [
    ["about", "semantic", "fact"],
    ["style", "procedural", "style"],
    ["goals", "semantic", "goal"],
    ["habits", "procedural", "rule"],
    ["limits", "procedural", "rule"],
  ];
  return fields.flatMap(([field, layer, kind]) => {
    const fact = clean(profile?.[field], 4_000);
    if (!fact) return [];
    return [
      hydrateCognitiveMemoryRecord({
        id: `avatar-profile:${field}`,
        fact,
        scope: "personal",
        source: "avatar-profile",
        layer,
        kind,
        status: "active",
        confidence: "user-confirmed",
        sourceRefs: [{ type: "avatar-profile", id: field }],
        indexHints: [field],
        updatedAt: profile?.updatedAt || null,
      }),
    ];
  });
}

export const COGNITIVE_MEMORY_SCHEMA = Object.freeze({
  layers: Object.freeze([...LAYERS]),
  kinds: Object.freeze([...KINDS]),
  statuses: Object.freeze([...STATUSES]),
  confidence: Object.freeze([...CONFIDENCE_VALUES]),
});
