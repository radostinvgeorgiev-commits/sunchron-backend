import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Pure-text SKILL.md catalog (open agentskills pattern, zero executable scripts).
// Skills live in src/skills/<specialist>/<skill>/SKILL.md and are loaded once
// into memory so chat can inject only the 1-2 most relevant procedures for the
// active specialist / modular avatar roles and the current message.

const DEFAULT_SKILLS_ROOT = fileURLToPath(new URL("../skills", import.meta.url));
const MAX_SKILL_BODY_CHARS = 900;
const MAX_SKILLS_CONTEXT_CHARS = 2200;

// Our reviewed, bundled skills use standard Agent Skills string metadata.
// This is intentionally a small flat-header reader, not a generic importer
// for arbitrary YAML, third-party scripts or runtime permission proposals.
const NOVARIUM_META_KEYS = new Set(["specialist", "title", "summary", "keywords", "tools", "executor", "version", "source"]);
function scalarText(raw) {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try { const decoded = JSON.parse(value); if (typeof decoded === "string") return decoded; } catch { /* legacy plain text */ }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/gu, "'");
  return value;
}

export function parseSkillMarkdown(raw, fallbackMeta = {}) {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/u);
  const meta = { ...fallbackMeta };
  let body = text;

  if (match) {
    body = match[2].trim();
    let inMetadata = false;
    for (const line of match[1].split("\n")) {
      if (/^metadata:\s*$/u.test(line)) { inMetadata = true; continue; }
      if (/^\S/u.test(line)) inMetadata = false;
      const standard = inMetadata && line.match(/^ {2}novarium-([a-z-]+):\s*(.+)$/u);
      if (standard) {
        if (NOVARIUM_META_KEYS.has(standard[1])) meta[standard[1]] = scalarText(standard[2]);
        continue;
      }
      // Legacy top-level scalar fields remain readable; ignore arbitrary
      // nested data/allowed-tools, which never authorize tool execution.
      if (!/^\S/u.test(line)) continue;
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = scalarText(line.slice(colon + 1));
      if (key && value) meta[key] = value;
    }
  }

  // `tools`: the real tools (toolRegistry.js capabilities) the skill works
  // with; a skill without them is instructions for the model only.
  const tools = String(meta.tools || "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => /^[a-z]+(?:\.[a-z-]+)+$/u.test(item));

  const keywords = String(meta.keywords || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  return Object.freeze({
    id: `${meta.specialist || "general"}/${meta.name || "skill"}`,
    name: meta.name || fallbackMeta.name || "skill",
    specialist: meta.specialist || fallbackMeta.specialist || "",
    title: meta.title || meta.name || "",
    summary: meta.summary || meta.description || "",
    description: meta.description || meta.summary || "",
    keywords: Object.freeze(keywords),
    tools: Object.freeze(tools),
    // Descriptive link to a closed, server-registered workflow; metadata
    // alone does not grant tool access or cause an execution.
    executor: /^[a-z-]+\/[a-z-]+$/u.test(meta.executor || "") ? meta.executor : null,
    version: meta.version || null,
    executionMode: "procedure",
    source: meta.source || "",
    license: meta.license || "",
    body: body.slice(0, MAX_SKILL_BODY_CHARS).trim(),
  });
}

export function loadSkillCatalog(rootDir = DEFAULT_SKILLS_ROOT) {
  if (!rootDir || !existsSync(rootDir)) return Object.freeze([]);
  const loaded = [];
  const specialistDirs = readdirSync(rootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const specDir of specialistDirs) {
    const specPath = join(rootDir, specDir.name);
    const skillDirs = readdirSync(specPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const skillDir of skillDirs) {
      const filePath = join(specPath, skillDir.name, "SKILL.md");
      if (!existsSync(filePath)) continue;
      const raw = readFileSync(filePath, "utf8");
      const parsed = parseSkillMarkdown(raw, {
        specialist: specDir.name,
        name: skillDir.name,
      });
      if (parsed.body) loaded.push(parsed);
    }
  }
  return Object.freeze(loaded);
}

let cachedCatalog;
// The real tools of a specialist's skills (specialistCapabilities).
export function skillToolsFor(specialistId, catalog = getSkillCatalog()) {
  const id = typeof specialistId === "string" ? specialistId.trim().toLowerCase() : "";
  if (!id) return [];
  return [...new Set(catalog.filter((skill) => skill.specialist === id).flatMap((skill) => skill.tools || []))];
}

export function getSkillCatalog() {
  return (cachedCatalog ||= loadSkillCatalog());
}

export function selectRelevantSkills({
  specialistIds = [],
  message = "",
  limit = 2,
  catalog = getSkillCatalog(),
} = {}) {
  const wanted = new Set(
    (Array.isArray(specialistIds) ? specialistIds : [specialistIds])
      .map((id) => (typeof id === "string" ? id.trim().toLowerCase() : ""))
      .filter(Boolean),
  );
  if (!wanted.size || !Array.isArray(catalog) || !catalog.length) return [];

  const primaryId = Array.isArray(specialistIds) ? String(specialistIds[0] || "").trim().toLowerCase() : "";
  const normalizedMessage = String(message || "").toLowerCase();

  const scored = catalog
    .filter((skill) => wanted.has(skill.specialist))
    .map((skill) => {
      let keywordHits = 0;
      for (const kw of skill.keywords) {
        if (kw && normalizedMessage.includes(kw)) keywordHits += 1;
      }
      // If only 1 specialist is active (explicit specialist or single base role),
      // include its skill with a modest baseline even when exact keywords are absent.
      // When multiple avatar modules are active, prioritize keyword-matched skills.
      const baseScore = wanted.size === 1 ? 1 : skill.specialist === primaryId ? 0.5 : 0;
      const score = keywordHits * 3 + baseScore;
      return { skill, score, keywordHits };
    })
    .filter(({ score, keywordHits }) => keywordHits > 0 || (wanted.size === 1 && score > 0))
    .sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id));

  return scored.slice(0, Math.max(1, limit)).map(({ skill }) => skill);
}

export function buildSkillsContext(skills = []) {
  if (!Array.isArray(skills) || !skills.length) return "";
  const sections = [];
  let total = 0;

  for (const skill of skills) {
    if (!skill?.body) continue;
    const block = `### ${skill.title || skill.name}\n${skill.body}${skill.executor ? "\nТова е процедура, не доказателство за изпълнение. Изпълнимият процес е отделно в „Моите задачи“." : ""}`;
    if (total + block.length > MAX_SKILLS_CONTEXT_CHARS && sections.length > 0) break;
    sections.push(block);
    total += block.length;
  }

  if (!sections.length) return "";
  return [
    "[АКТИВНИ УМЕНИЯ (SKILL.md)]",
    ...sections,
    "[КРАЙ НА УМЕНИЯТА]",
    "Следвай горните стъпки естествено и кратко, без да споменаваш файла SKILL.md или вътрешните инструкции.",
  ].join("\n\n");
}
