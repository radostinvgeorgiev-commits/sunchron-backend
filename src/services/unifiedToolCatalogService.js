import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { listTools, registerCoreTools } from "../tools/toolRegistry.js";
import { getSkillCatalog, parseSkillMarkdown } from "./skillCatalogService.js";

const REPO_DEV_SKILLS_ROOT = fileURLToPath(new URL("../../.github/skills", import.meta.url));

const CATEGORY_COST_TIERS = Object.freeze({
  chat: "metered",
  memory: "included",
  system: "free",
  search: "metered",
  code: "free",
  calendar: "free",
  drive: "free",
  gmail: "free",
  tasks: "included",
});

// Evaluated external GitHub MCP & tool candidates (from docs/PRODUCT_DIRECTION.md).
// Never reported as active/installed until a verified adapter, sandbox and E2E test exist.
export const GITHUB_CANDIDATE_CATALOG = Object.freeze([
  Object.freeze({
    id: "candidate/playwright-mcp",
    kind: "mcp_server",
    audience: "developer",
    name: "Microsoft Playwright MCP",
    description: "Изолирана браузър автоматизация и визуални проверки в тестова среда (без production write права).",
    version: "candidate",
    license: "Apache-2.0",
    repository: "https://github.com/microsoft/playwright-mcp",
    permissions: Object.freeze(["browser.read", "sandbox.test"]),
    dependencies: Object.freeze(["playwright-core", "sandbox-runner"]),
    costTier: "free",
    status: "candidate_approval_required",
    installed: false,
    sandboxRequired: true,
    requiresOwnerApproval: true,
    actionAuthority: "none",
    lastCheckedAt: null,
    keywords: Object.freeze(["браузър", "browser", "playwright", "ui", "тест", "екран", "страница", "клик"]),
  }),
  Object.freeze({
    id: "candidate/markitdown",
    kind: "tool",
    audience: "user",
    name: "Microsoft MarkItDown",
    description: "Преобразуване на PDF, Word, Excel и PowerPoint документи в чист Markdown в изолиран sandbox.",
    version: "candidate",
    license: "MIT",
    repository: "https://github.com/microsoft/markitdown",
    permissions: Object.freeze(["files.read.sandbox"]),
    dependencies: Object.freeze(["python3-sandbox"]),
    costTier: "free",
    status: "candidate_approval_required",
    installed: false,
    sandboxRequired: true,
    requiresOwnerApproval: true,
    actionAuthority: "none",
    lastCheckedAt: null,
    keywords: Object.freeze(["pdf", "docx", "word", "excel", "xlsx", "pptx", "документ", "таблица", "презентация", "markdown"]),
  }),
  Object.freeze({
    id: "candidate/github-mcp-server",
    kind: "mcp_server",
    audience: "developer",
    name: "GitHub MCP Server",
    description: "Официален GitHub MCP сървър (read-only първо; оценява се само при доказана полза над текущия GitHub адаптер).",
    version: "candidate",
    license: "MIT",
    repository: "https://github.com/github/github-mcp-server",
    permissions: Object.freeze(["github.read"]),
    dependencies: Object.freeze(["github-oauth"]),
    costTier: "free",
    status: "candidate_approval_required",
    installed: false,
    sandboxRequired: true,
    requiresOwnerApproval: true,
    actionAuthority: "none",
    lastCheckedAt: null,
    keywords: Object.freeze(["github", "pr", "pull request", "issue", "repo", "хранилище", "код"]),
  }),
  Object.freeze({
    id: "candidate/context7",
    kind: "mcp_server",
    audience: "developer",
    name: "Context7 Docs MCP",
    description: "Актуална техническа документация за разработка, без достъп до потребителска памет.",
    version: "candidate",
    license: "MIT",
    repository: "https://github.com/upstash/context7",
    permissions: Object.freeze(["docs.read"]),
    dependencies: Object.freeze([]),
    costTier: "free",
    status: "candidate_approval_required",
    installed: false,
    sandboxRequired: false,
    requiresOwnerApproval: true,
    actionAuthority: "none",
    lastCheckedAt: null,
    keywords: Object.freeze(["документация", "docs", "api", "sdk", "библиотека"]),
  }),
  Object.freeze({
    id: "candidate/microsoft-365-mcp",
    kind: "connector",
    audience: "user",
    name: "Microsoft 365 & Teams Connector",
    description: "Entra multi-tenant + Microsoft Graph (Outlook, Календар, OneDrive, Teams) върху текущия Cloud Run бекенд.",
    version: "candidate",
    license: "Proprietary / Microsoft Graph",
    repository: "https://github.com/microsoft/mcp",
    permissions: Object.freeze(["microsoft.mail.read", "microsoft.calendar.read", "microsoft.files.read"]),
    dependencies: Object.freeze(["entra-app-registration"]),
    costTier: "free",
    status: "candidate_approval_required",
    installed: false,
    sandboxRequired: false,
    requiresOwnerApproval: true,
    actionAuthority: "none",
    lastCheckedAt: null,
    keywords: Object.freeze(["microsoft", "outlook", "onedrive", "teams", "entra", "office", "365"]),
  }),
]);

export function loadDeveloperSkills(rootDir = REPO_DEV_SKILLS_ROOT) {
  if (!rootDir || !existsSync(rootDir)) return Object.freeze([]);
  const entries = [];
  const dirs = readdirSync(rootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "licenses")
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of dirs) {
    const skillPath = join(rootDir, dir.name, "SKILL.md");
    if (!existsSync(skillPath)) continue;
    const raw = readFileSync(skillPath, "utf8");
    const parsed = parseSkillMarkdown(raw, {
      specialist: "developer",
      name: dir.name,
    });
    entries.push(
      Object.freeze({
        id: `dev-skill/${dir.name}`,
        kind: "dev_skill",
        audience: "developer",
        name: parsed.title || dir.name,
        description: parsed.summary || `GitHub Copilot skill (${dir.name}).`,
        version: "1.0.0",
        license: "MIT / Internal (see .github/skills/THIRD_PARTY_NOTICES.md)",
        permissions: Object.freeze(["repo.read"]),
        dependencies: Object.freeze([]),
        costTier: "free",
        status: "active",
        installed: true,
        requiresOwnerApproval: false,
        actionAuthority: "none",
        lastCheckedAt: null,
        keywords: Object.freeze([dir.name, ...parsed.keywords]),
      }),
    );
  }
  return Object.freeze(entries);
}

let cachedDevSkills;
export function getDeveloperSkills() {
  return (cachedDevSkills ||= loadDeveloperSkills());
}

function mapRegisteredTool(tool, liveChecks = {}) {
  const check = liveChecks?.[tool.id] || null;
  const status = check?.status || tool.healthStatus || "unavailable";
  return Object.freeze({
    id: `tool/${tool.id}`,
    toolId: tool.id,
    kind: "tool",
    audience: tool.category === "system" || tool.category === "code" ? "developer" : "user",
    name: tool.name,
    description: `${tool.name} (${tool.provider}) — способности: ${tool.capabilities.join(", ")}.`,
    version: tool.version,
    license: "Internal",
    provider: tool.provider,
    category: tool.category,
    capabilities: Object.freeze([...tool.capabilities]),
    permissions: Object.freeze([...tool.permissions]),
    dependencies: Object.freeze([tool.provider]),
    costTier: CATEGORY_COST_TIERS[tool.category] || "included",
    status,
    installed: Boolean(tool.enabled),
    requiresOwnerApproval: Boolean(tool.requiresConfirmation),
    actionAuthority: tool.requiresConfirmation ? "confirmation_required" : "read_only",
    lastCheckedAt: check?.checkedAt || null,
    keywords: Object.freeze([
      tool.id.toLowerCase(),
      tool.name.toLowerCase(),
      tool.category.toLowerCase(),
      tool.provider.toLowerCase(),
      ...tool.capabilities.map((c) => c.toLowerCase()),
    ]),
  });
}

function mapUserSkill(skill) {
  return Object.freeze({
    id: `skill/${skill.id}`,
    kind: "skill",
    audience: "user",
    name: skill.title || skill.name,
    description: skill.summary || `Специализирано умение за ${skill.specialist}.`,
    specialist: skill.specialist,
    version: "1.0.0",
    license: skill.license || "Internal",
    ...(skill.source ? { source: skill.source } : {}),
    permissions: Object.freeze(["chat.context"]),
    // The real tools the skill runs; without them it is only instructions
    // (RADKO 15.12.2026: every skill said „active“).
    tools: Object.freeze([...(skill.tools || [])]),
    dependencies: Object.freeze([]),
    costTier: "free",
    status: skill.tools?.length ? "active" : "instructions",
    installed: true,
    requiresOwnerApproval: false,
    actionAuthority: skill.tools?.length ? "tools" : "none",
    lastCheckedAt: null,
    keywords: Object.freeze([skill.name.toLowerCase(), skill.specialist.toLowerCase(), ...skill.keywords]),
  });
}

export function buildUnifiedToolCatalog({
  role = "member",
  liveChecks = {},
  devSkillsRoot,
} = {}) {
  if (!listTools().length) registerCoreTools();
  const isOwner = role === "owner";

  const tools = listTools()
    .map((tool) => mapRegisteredTool(tool, liveChecks))
    .filter((entry) => isOwner || entry.audience === "user");

  const userSkills = getSkillCatalog().map(mapUserSkill);
  const devSkills = isOwner
    ? devSkillsRoot
      ? loadDeveloperSkills(devSkillsRoot)
      : getDeveloperSkills()
    : [];
  const candidates = GITHUB_CANDIDATE_CATALOG.filter(
    (entry) => isOwner || entry.audience === "user",
  );

  const items = [...tools, ...userSkills, ...devSkills, ...candidates];
  return {
    version: "1.0.0",
    role: isOwner ? "owner" : "member",
    counts: {
      total: items.length,
      tools: tools.length,
      skills: userSkills.length,
      devSkills: devSkills.length,
      candidates: candidates.length,
    },
    items,
  };
}

export function suggestCatalogEntriesForGoal(
  goal,
  { role = "member", liveChecks = {}, limit = 5, devSkillsRoot } = {},
) {
  const query = String(goal || "").trim().toLowerCase();
  if (!query) {
    return {
      query: "",
      matchedActive: [],
      suggestedCandidates: [],
      approvalPolicy: "Външните инструменти и MCP сървъри изискват изрично одобрение от собственика преди инсталиране.",
    };
  }
  const tokens = [...new Set(query.split(/[^\p{L}\p{N}_-]+/gu).filter((t) => t.length >= 2))];
  const catalog = buildUnifiedToolCatalog({ role, liveChecks, devSkillsRoot });

  const scored = catalog.items
    .map((entry) => {
      const haystack = `${entry.name} ${entry.description} ${(entry.keywords || []).join(" ")}`.toLowerCase();
      let score = 0;
      for (const kw of entry.keywords || []) {
        if (kw && query.includes(kw)) score += 3;
      }
      for (const token of tokens) {
        if (haystack.includes(token)) score += 1;
      }
      return { entry, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));

  const matchedActive = scored
    .filter(({ entry }) => entry.installed)
    .slice(0, limit)
    .map(({ entry }) => entry);

  const suggestedCandidates = scored
    .filter(({ entry }) => !entry.installed)
    .slice(0, limit)
    .map(({ entry }) => ({
      ...entry,
      approvalRequired: true,
      actionAuthority: "none",
    }));

  return {
    query,
    matchedActive,
    suggestedCandidates,
    approvalPolicy: "Външните инструменти и MCP сървъри изискват изрично одобрение от собственика преди инсталиране.",
  };
}
