const SENSITIVE_PATTERNS = [
  /sk-[a-zA-Z0-9]{20,}/g,
  /AIza[0-9A-Za-z\-_]{35}/g,
  /ghp_[a-zA-Z0-9]{36}/g,
  /\b(?:\d[ -]?){13,19}\b/g,
  /\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g,
  /\b(?:password|парола)\s*[:=]\s*\S+/gi,
];

const MEMORY_TRIGGERS = [
  "предпочитам",
  "работя по",
  "целта ми е",
  "реших",
  "искам да",
  "prefer",
  "my goal",
  "working on",
  "i decided",
  "i want to",
];

function redact(text) {
  if (typeof text !== "string") return { text: "", count: 0 };
  let count = 0;
  let result = text;
  for (const re of SENSITIVE_PATTERNS) {
    result = result.replace(re, () => {
      count += 1;
      return "[REDACTED]";
    });
  }
  return { text: result, count };
}

function normalizeForDedup(s) {
  return String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function isMemoryCandidate(text) {
  const n = normalizeForDedup(text);
  return MEMORY_TRIGGERS.some((t) => n.includes(t));
}

function walkChatGPTMapping(mapping, startId) {
  const messages = [];
  const seen = new Set();
  let current = startId;
  let guard = 0;
  while (current && mapping[current] && guard < 10_000) {
    if (seen.has(current)) break;
    seen.add(current);
    const node = mapping[current];
    const msg = node.message;
    if (msg && msg.author && msg.content && Array.isArray(msg.content.parts)) {
      const role = msg.author.role;
      if (role !== "system") {
        const text = msg.content.parts
          .filter((p) => typeof p === "string")
          .join("\n")
          .trim();
        if (text) {
          messages.push({
            role,
            text,
            time: msg.create_time || node.create_time || null,
          });
        }
      }
    }
    current = node.parent;
    guard += 1;
  }
  return messages.reverse();
}

function parseChatGPT(data, { maxConversations, maxCandidates }) {
  const conversations = [];
  let messageCount = 0;
  let redactedCount = 0;
  const candidates = new Map();

  for (const conv of data.slice(0, maxConversations)) {
    if (!conv || !conv.mapping || !conv.current_node) continue;
    const rawMessages = walkChatGPTMapping(conv.mapping, conv.current_node);
    const cleaned = [];
    for (const m of rawMessages) {
      const { text, count } = redact(m.text);
      redactedCount += count;
      if (!text) continue;
      cleaned.push({ role: m.role, text, time: m.time });
      messageCount += 1;
      if (m.role === "user" && isMemoryCandidate(text)) {
        const key = normalizeForDedup(text);
        if (!candidates.has(key)) {
          candidates.set(key, { text, source: "chatgpt" });
        }
      }
    }
    if (cleaned.length) {
      conversations.push({
        title: conv.title || "Без заглавие",
        createdAt: conv.create_time
          ? new Date(conv.create_time * 1000).toISOString()
          : null,
        messages: cleaned,
      });
    }
  }

  return {
    format: "chatgpt",
    conversationCount: conversations.length,
    messageCount,
    redactedCount,
    conversations,
    memoryCandidates: [...candidates.values()].slice(0, maxCandidates),
  };
}

function parseGemini(data, { maxConversations, maxCandidates }) {
  const conversations = [];
  let messageCount = 0;
  let redactedCount = 0;
  const candidates = new Map();

  for (const item of data.slice(0, maxConversations)) {
    if (!item) continue;
    const title = item.title || item.header || "Без заглавие";
    const time = item.time || item.create_time || null;
    const messages = [];

    if (Array.isArray(item.messages)) {
      for (const m of item.messages) {
        if (!m || !m.text) continue;
        const role = m.role === "user" || m.role === "model" ? m.role : "user";
        const { text, count } = redact(m.text);
        redactedCount += count;
        if (!text) continue;
        messages.push({ role, text, time });
        messageCount += 1;
        if (role === "user" && isMemoryCandidate(text)) {
          const key = normalizeForDedup(text);
          if (!candidates.has(key)) candidates.set(key, { text, source: "gemini" });
        }
      }
    } else {
      if (item.prompt) {
        const { text, count } = redact(item.prompt);
        redactedCount += count;
        if (text) {
          messages.push({ role: "user", text, time });
          messageCount += 1;
          if (isMemoryCandidate(text)) {
            const key = normalizeForDedup(text);
            if (!candidates.has(key)) candidates.set(key, { text, source: "gemini" });
          }
        }
      }
      if (item.response) {
        const { text, count } = redact(item.response);
        redactedCount += count;
        if (text) {
          messages.push({ role: "model", text, time });
          messageCount += 1;
        }
      }
    }

    if (messages.length) {
      conversations.push({ title, createdAt: time, messages });
    }
  }

  return {
    format: "gemini",
    conversationCount: conversations.length,
    messageCount,
    redactedCount,
    conversations,
    memoryCandidates: [...candidates.values()].slice(0, maxCandidates),
  };
}

export function parseExternalArchive(
  rawInput,
  { maxConversations = 200, maxCandidates = 100 } = {},
) {
  let data;
  try {
    data = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
  } catch {
    throw new Error("Invalid JSON");
  }

  if (!Array.isArray(data) || data.length === 0) {
    throw new Error("Unsupported format");
  }

  const limits = {
    maxConversations: Math.max(1, Math.min(500, Number(maxConversations) || 200)),
    maxCandidates: Math.max(1, Math.min(500, Number(maxCandidates) || 100)),
  };

  if (data[0] && data[0].mapping && data[0].current_node) {
    return parseChatGPT(data, limits);
  }

  if (
    data[0] &&
    (data[0].prompt || data[0].response || data[0].messages || data[0].header)
  ) {
    return parseGemini(data, limits);
  }

  throw new Error("Unsupported format");
}
