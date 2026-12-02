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
const MAX_SUPERSEDES = 64;
const MAX_EMBEDDING_DIMENSIONS = 4_096;
const MAX_MODEL_LENGTH = 120;
const MAX_TIMESTAMP_LENGTH = 40;
const MAX_PROJECT_ID_LENGTH = 160;
const EXTERNAL_SOURCE_TYPES = new Set([
  "email",
  "gmail",
  "file",
  "document",
  "web",
  "tool",
  "mcp",
  "drive",
  "google-drive",
  "calendar",
  "external",
  "chatgpt",
  "claude",
]);
const PROCEDURAL_KINDS = new Set(["rule", "preference", "style", "lesson"]);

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

function normalizeCognitiveReferenceIds(value) {
  return unique(
    (Array.isArray(value) ? value : []).map((item) =>
      clean(item, MAX_REFERENCE_ID_LENGTH),
    ),
  ).slice(0, MAX_SUPERSEDES);
}

export function normalizeCognitiveEmbedding(value) {
  if (!Array.isArray(value) || value.length > MAX_EMBEDDING_DIMENSIONS) return [];
  const values = value.map(Number);
  return values.every((item) => Number.isFinite(item)) ? values : [];
}

export function publicCognitiveMemoryRecord(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const {
    embedding,
    embeddingInputHash,
    embeddingUpdatedAt,
    memoryKey: _memoryKey,
    storedMemoryKey: _storedMemoryKey,
    updateTime: _updateTime,
    ownerId: _ownerId,
    avatarAutoOwnerId: _avatarAutoOwnerId,
    avatarAutoKeys: _avatarAutoKeys,
    cognitiveHistoryOwnerId: _cognitiveHistoryOwnerId,
    normalizedFact: _normalizedFact,
    ...safe
  } = record;
  if (safe.cognitive && typeof safe.cognitive === "object") {
    const {
      embedding: _nestedEmbedding,
      embeddingInputHash: _nestedHash,
      embeddingUpdatedAt: _nestedUpdatedAt,
      memoryKey: _nestedMemoryKey,
      storedMemoryKey: _nestedStoredMemoryKey,
      ...cognitive
    } = safe.cognitive;
    safe.cognitive = cognitive;
  }
  return {
    ...safe,
    hasEmbedding:
      record.hasEmbedding === true ||
      normalizeCognitiveEmbedding(embedding).length > 0 ||
      Boolean(embeddingInputHash),
    embeddingModel: clean(record.embeddingModel, MAX_MODEL_LENGTH) || null,
    embeddingUpdatedAt:
      clean(embeddingUpdatedAt, MAX_TIMESTAMP_LENGTH) || null,
  };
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

export function isExternalCognitiveSource({
  source,
  sourceRefs = [],
  recordType = "profile",
} = {}) {
  const sourceName = clean(source, 120).toLowerCase();
  if (
    /(?:gmail|google-drive|drive-file|email|web-search|archive-import|tool-result|mcp|external|document)/u.test(
      sourceName,
    )
  ) {
    return true;
  }
  if (["file", "document", "email", "web", "tool"].includes(recordType)) {
    return true;
  }
  if (
    recordType === "conversation" &&
    ["claude", "chatgpt", "gemini", "openai", "other"].includes(sourceName)
  ) {
    return true;
  }
  return normalizeCognitiveSourceRefs(sourceRefs).some(({ type }) =>
    EXTERNAL_SOURCE_TYPES.has(type.toLowerCase()),
  );
}

export function buildCognitiveMemoryMetadata(input = {}) {
  const category = clean(input.category, 80);
  const scope = clean(input.scope, 40);
  const topicHints = Array.isArray(input.topics) ? input.topics : [];
  const factHints = Array.isArray(input.indexHints) ? input.indexHints : [];
  const sourceRefs = normalizeCognitiveSourceRefs(input.sourceRefs);
  const externalData =
    input.externalData === true ||
    isExternalCognitiveSource({
      source: input.source,
      sourceRefs,
      recordType: input.recordType,
    });
  const rawKind = inferCognitiveMemoryKind({ ...input, category });
  const kind =
    externalData && PROCEDURAL_KINDS.has(rawKind) ? "fact" : rawKind;
  const layer =
    externalData && ["rule", "preference", "style", "lesson"].includes(rawKind)
      ? "semantic"
      : inferCognitiveMemoryLayer({ ...input, category, kind });
  const status = inferCognitiveMemoryStatus(input);
  const confidence = externalData
    ? "observed"
    : inferCognitiveMemoryConfidence(input);
  const indexHints = normalizeCognitiveIndexHints([
    ...factHints,
    ...topicHints,
    category,
    scope,
  ]);
  const embedding = normalizeCognitiveEmbedding(input.embedding);
  const validFrom =
    clean(
      input.validFrom || input.updatedAt || input.createdAt,
      MAX_TIMESTAMP_LENGTH,
    ) || null;
  const validTo = clean(input.validTo, MAX_TIMESTAMP_LENGTH) || null;
  const confirmedAt =
    clean(input.confirmedAt, MAX_TIMESTAMP_LENGTH) || null;
  const projectId = clean(input.projectId, MAX_PROJECT_ID_LENGTH) || null;
  const instructionAuthority =
    !externalData &&
    layer === "procedural" &&
    ["system", "user-confirmed", "user-stated"].includes(confidence)
      ? "confirmed-procedure"
      : "context-only";

  const cognitive = {
    layer,
    kind,
    status,
    confidence,
    sourceRefs,
    indexHints,
    validFrom,
    validTo,
    confirmedAt,
    externalData,
    instructionAuthority,
    actionAuthority: "none",
  };
  if (projectId) cognitive.projectId = projectId;
  const embeddingModel = clean(input.embeddingModel, MAX_MODEL_LENGTH);
  const embeddingInputHash = clean(input.embeddingInputHash, 80);
  const embeddingUpdatedAt = clean(
    input.embeddingUpdatedAt,
    MAX_TIMESTAMP_LENGTH,
  );
  if (embedding.length) cognitive.embedding = embedding;
  if (embeddingModel) cognitive.embeddingModel = embeddingModel;
  if (embeddingInputHash) cognitive.embeddingInputHash = embeddingInputHash;
  if (embeddingUpdatedAt) cognitive.embeddingUpdatedAt = embeddingUpdatedAt;
  const supersedesIds = normalizeCognitiveReferenceIds(input.supersedesIds);
  const supersedesId = clean(input.supersedesId, MAX_REFERENCE_ID_LENGTH);
  const supersededBy = clean(input.supersededBy, MAX_REFERENCE_ID_LENGTH);
  if (supersedesId && !supersedesIds.includes(supersedesId)) {
    supersedesIds.unshift(supersedesId);
  }
  const boundedSupersedesIds = supersedesIds.slice(0, MAX_SUPERSEDES);
  if (boundedSupersedesIds.length) {
    cognitive.supersedesIds = boundedSupersedesIds;
  }
  if (supersedesId || supersedesIds.length) {
    cognitive.supersedesId = supersedesId || boundedSupersedesIds[0];
  }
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
    supersedesIds:
      record.supersedesIds ||
      record.cognitive?.supersedesIds ||
      record.data?.supersedesIds,
    supersedesId:
      record.supersedesId ||
      record.cognitive?.supersedesId ||
      record.data?.supersedesId,
    supersededBy:
      record.supersededBy ||
      record.cognitive?.supersededBy ||
      record.data?.supersededBy,
    externalData:
      record.externalData === true ||
      record.cognitive?.externalData === true ||
      record.data?.externalData === true,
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
    validFrom: cognitive.validFrom,
    validTo: cognitive.validTo,
    confirmedAt: cognitive.confirmedAt,
    externalData: cognitive.externalData,
    instructionAuthority: cognitive.instructionAuthority,
    actionAuthority: cognitive.actionAuthority,
    ...(cognitive.projectId ? { projectId: cognitive.projectId } : {}),
    ...(cognitive.embedding ? { embedding: cognitive.embedding } : {}),
    ...(cognitive.embeddingModel
      ? { embeddingModel: cognitive.embeddingModel }
      : {}),
    ...(cognitive.embeddingInputHash
      ? { embeddingInputHash: cognitive.embeddingInputHash }
      : {}),
    ...(cognitive.embeddingUpdatedAt
      ? { embeddingUpdatedAt: cognitive.embeddingUpdatedAt }
      : {}),
    ...(cognitive.supersedesId
      ? { supersedesId: cognitive.supersedesId }
      : {}),
    ...(cognitive.supersedesIds
      ? { supersedesIds: cognitive.supersedesIds }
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
      projectId: run.projectId || null,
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
        confirmedAt: profile?.updatedAt || null,
      }),
    ];
  });
}

export const COGNITIVE_MEMORY_SCHEMA = Object.freeze({
  layers: Object.freeze([...LAYERS]),
  kinds: Object.freeze([...KINDS]),
  statuses: Object.freeze([...STATUSES]),
  confidence: Object.freeze([...CONFIDENCE_VALUES]),
  maxEmbeddingDimensions: MAX_EMBEDDING_DIMENSIONS,
});
