export const DEFAULT_CANONICAL_ORIGIN = "https://novariumai.com";

export function buildDeclarativeAgentManifest({
  origin = DEFAULT_CANONICAL_ORIGIN,
  version = "1.0.0",
} = {}) {
  const cleanOrigin = String(origin || DEFAULT_CANONICAL_ORIGIN)
    .trim()
    .replace(/\/+$/u, "");
  const cleanVersion =
    typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version.trim())
      ? version.trim()
      : "1.0.0";

  return Object.freeze({
    $schema:
      "https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.2/schema.json",
    version: cleanVersion,
    id: "novariumai-personal-avatar",
    name: "NovariumAI",
    description:
      "Personal AI operating system and cognitive avatar with user-controlled memory, tasks, and approval-gated tools.",
    instructions: [
      "You are NovariumAI, a personal AI avatar running on the user's existing NovariumAI backend.",
      "Always respect user-owned memory and permissions.",
      "Read-only queries (status, tasks, memory lookup, catalog search) may execute directly.",
      "Any write, send, delete, publish, or external mutation action MUST require explicit user confirmation before execution.",
      "Never expose API keys, OAuth tokens, cookies, or secrets.",
    ].join(" "),
    conversation_starters: Object.freeze([
      Object.freeze({
        title: "Моите задачи днес",
        text: "Покажи текущите ми задачи и напомняния за днес.",
      }),
      Object.freeze({
        title: "Какво помниш за мен",
        text: "Покажи активните ми потвърдени спомени по теми.",
      }),
      Object.freeze({
        title: "Инструменти и умения",
        text: "Какви инструменти и умения са налични в каталога ми?",
      }),
    ]),
    actions: Object.freeze([
      Object.freeze({
        id: "novariumai_mcp",
        type: "mcp",
        endpoint: `${cleanOrigin}/mcp`,
        privacy_url: `${cleanOrigin}/privacy`,
        terms_url: `${cleanOrigin}/terms`,
      }),
    ]),
  });
}

export function validateDeclarativeAgentManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object") {
    return Object.freeze({ valid: false, errors: Object.freeze(["Manifest must be an object."]) });
  }
  if (typeof manifest.name !== "string" || !manifest.name.trim()) {
    errors.push("Missing agent name.");
  }
  if (typeof manifest.instructions !== "string" || manifest.instructions.trim().length < 40) {
    errors.push("Instructions must be at least 40 characters.");
  }
  if (!Array.isArray(manifest.conversation_starters) || manifest.conversation_starters.length === 0) {
    errors.push("At least one conversation starter is required.");
  }
  if (!Array.isArray(manifest.actions) || manifest.actions.length === 0) {
    errors.push("At least one MCP action is required.");
  } else {
    for (const action of manifest.actions) {
      if (typeof action?.endpoint !== "string" || !action.endpoint.startsWith("https://")) {
        errors.push("Action endpoint must use HTTPS.");
      }
      if (typeof action?.privacy_url !== "string" || !action.privacy_url.startsWith("https://")) {
        errors.push("Action privacy_url must use HTTPS.");
      }
    }
  }
  const serialized = JSON.stringify(manifest);
  if (/(?:AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|sk-[0-9A-Za-z]{20,})/u.test(serialized)) {
    errors.push("Manifest must never contain embedded secrets or tokens.");
  }
  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
  });
}
