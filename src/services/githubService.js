const DEFAULT_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";
const DEFAULT_API_URL = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 10000;
const SAFE_REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export class GitHubServiceError extends Error {
  constructor(message, status = 500, code = "GITHUB_ERROR") {
    super(message);
    this.name = "GitHubServiceError";
    this.status = status;
    this.code = code;
  }
}

function configuredRepository() {
  return (process.env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY).trim();
}

function assertAllowedRepository(repository, readOptions = {}) {
  const allowed = configuredRepository();
  if (repository === allowed) return;
  const oauthToken = normalizeAccessToken(readOptions);
  if (
    oauthToken &&
    typeof repository === "string" &&
    SAFE_REPOSITORY_PATTERN.test(repository.trim())
  ) {
    return;
  }
  throw new GitHubServiceError(
    "Това GitHub хранилище не е разрешено.",
    403,
    "REPOSITORY_NOT_ALLOWED",
  );
}

function githubHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "NovariumAI",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

function normalizeAccessToken(readOptions) {
  const candidate =
    typeof readOptions === "string"
      ? readOptions
      : readOptions?.accessToken || readOptions?.githubSession?.accessToken;
  return typeof candidate === "string" && candidate.trim()
    ? candidate.trim()
    : null;
}

function githubHeadersWithOptions(readOptions = {}) {
  const oauthToken = normalizeAccessToken(readOptions);
  if (!oauthToken) return githubHeaders();
  return {
    ...githubHeaders(),
    Authorization: `Bearer ${oauthToken}`,
  };
}

async function githubRequest(path, options = {}, readOptions = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  const apiUrl = (process.env.GITHUB_API_URL || DEFAULT_API_URL).replace(
    /\/+$/u,
    "",
  );

  try {
    const method = String(options.method || "GET").toUpperCase();
    const oauthToken = normalizeAccessToken(readOptions);
    let response = await fetch(`${apiUrl}${path}`, {
      headers: githubHeadersWithOptions(readOptions),
      signal: controller.signal,
      ...options,
    });
    // If either a stored OAuth token or the server-level GITHUB_TOKEN is
    // stale/expired (401) during a GET read, retry cleanly without
    // Authorization so public repositories always remain readable.
    if (
      response.status === 401 &&
      method === "GET" &&
      readOptions?.requireAuthenticated !== true &&
      (oauthToken || process.env.GITHUB_TOKEN)
    ) {
      const publicHeaders = {
        Accept: "application/vnd.github+json",
        "User-Agent": "NovariumAI",
        "X-GitHub-Api-Version": "2022-11-28",
      };
      response = await fetch(`${apiUrl}${path}`, {
        headers: publicHeaders,
        signal: controller.signal,
        ...options,
      });
    }
    if (!response.ok) {
      console.error(`[GitHub] Upstream request failed: ${response.status}`);
      throw new GitHubServiceError(
        response.status === 404
          ? "GitHub ресурсът не е намерен."
          : `GitHub върна грешка ${response.status}.`,
        response.status,
        "GITHUB_API_ERROR",
      );
    }
    // The request deadline must cover consumption of the body, not only headers.
    return await response.json();
  } catch (error) {
    if (error instanceof GitHubServiceError) throw error;
    if (error?.name === "AbortError") {
      throw new GitHubServiceError(
        "GitHub не отговори навреме.",
        504,
        "GITHUB_TIMEOUT",
      );
    }
    if (error instanceof SyntaxError) {
      throw new GitHubServiceError(
        "GitHub върна невалиден JSON.",
        502,
        "GITHUB_INVALID_RESPONSE",
      );
    }
    throw new GitHubServiceError(
      "Връзката с GitHub не е достъпна.",
      503,
      "GITHUB_UNAVAILABLE",
    );
  } finally {
    clearTimeout(timeout);
  }
}

function encodePath(path) {
  return path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
}

export function getConfiguredRepository() {
  return configuredRepository();
}

export async function getRepositorySummary(
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository, readOptions);
  const data = await githubRequest(`/repos/${repository}`, {}, readOptions);
  return {
    repository: data.full_name,
    defaultBranch: data.default_branch,
    private: data.private,
    description: data.description,
    updatedAt: data.updated_at,
    url: data.html_url,
  };
}

export async function getCodeWorkspaceBase(repository, readOptions) {
  assertAllowedRepository(repository);
  const base = await githubRequest(
    `/repos/${repository}/git/ref/heads/main`,
    {},
    readOptions,
  );
  if (!/^[a-f0-9]{40}$/u.test(base.object?.sha || "")) {
    throw new GitHubServiceError(
      "GitHub не върна валиден SHA на main.",
      502,
      "GITHUB_BASE_SHA_MISSING",
    );
  }
  return base.object.sha;
}

export async function getCodeWorkspaceTree(repository, baseSha, readOptions) {
  assertAllowedRepository(repository);
  const data = await githubRequest(
    `/repos/${repository}/git/trees/${encodeURIComponent(baseSha)}?recursive=1`,
    {},
    readOptions,
  );
  if (data.truncated || !Array.isArray(data.tree)) {
    throw new GitHubServiceError(
      "GitHub не върна пълния списък с файлове.",
      422,
      "GITHUB_TREE_INCOMPLETE",
    );
  }
  return data.tree;
}

export async function getCodeWorkspaceChecks(sha, repository, readOptions) {
  assertAllowedRepository(repository);
  if (!/^[a-f0-9]{40}$/u.test(sha)) {
    throw new GitHubServiceError(
      "Невалиден SHA за проверките.",
      400,
      "INVALID_COMMIT",
    );
  }
  const data = await githubRequest(
    `/repos/${repository}/commits/${sha}/check-runs?filter=latest&per_page=50`,
    {},
    readOptions,
  );
  return (data.check_runs || []).map(({ name, status, conclusion }) => ({
    name,
    status,
    conclusion,
  }));
}

export async function listRecentCommits(
  repository = configuredRepository(),
  limit = 5,
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const safeLimit = Math.min(Math.max(Number(limit) || 5, 1), 20);
  const commits = await githubRequest(
    `/repos/${repository}/commits?per_page=${safeLimit}`,
    {},
    readOptions,
  );
  return commits.map((item) => ({
    sha: item.sha,
    shortSha: item.sha.slice(0, 7),
    message: item.commit?.message || "",
    author: item.commit?.author?.name || null,
    date: item.commit?.author?.date || null,
    url: item.html_url,
  }));
}

export async function getCommitDetails(
  ref,
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const cleanRef = typeof ref === "string" ? ref.trim() : "";
  if (!/^[a-f0-9]{7,40}$/iu.test(cleanRef)) {
    throw new GitHubServiceError(
      "Невалиден GitHub commit.",
      400,
      "INVALID_COMMIT",
    );
  }

  const data = await githubRequest(
    `/repos/${repository}/commits/${encodeURIComponent(cleanRef)}`,
    {},
    readOptions,
  );
  return {
    sha: data.sha,
    shortSha: data.sha?.slice(0, 7),
    message: data.commit?.message || "",
    date: data.commit?.author?.date || null,
    url: data.html_url,
    stats: {
      additions: data.stats?.additions || 0,
      deletions: data.stats?.deletions || 0,
      total: data.stats?.total || 0,
    },
    files: Array.isArray(data.files)
      ? data.files.map((file) => ({
          path: file.filename,
          status: file.status,
          additions: file.additions || 0,
          deletions: file.deletions || 0,
          changes: file.changes || 0,
          previousPath: file.previous_filename || null,
        }))
      : [],
  };
}

export async function getFileContent(
  path,
  repository = configuredRepository(),
  ref,
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const cleanPath = typeof path === "string" ? path.trim() : "";
  if (!cleanPath || cleanPath.includes("..")) {
    throw new GitHubServiceError(
      "Невалиден път към GitHub файл.",
      400,
      "INVALID_PATH",
    );
  }
  const query = ref ? `?ref=${encodeURIComponent(ref)}` : "";
  const data = await githubRequest(
    `/repos/${repository}/contents/${encodePath(cleanPath)}${query}`,
    {},
    readOptions,
  );
  if (data.type !== "file" || typeof data.content !== "string") {
    throw new GitHubServiceError(
      "Посоченият GitHub ресурс не е текстов файл.",
      422,
      "NOT_A_FILE",
    );
  }
  return {
    path: data.path,
    sha: data.sha,
    size: data.size,
    content: Buffer.from(data.content, "base64").toString("utf8"),
    url: data.html_url,
  };
}

export async function listOpenIssues(
  repository = configuredRepository(),
  limit = 20,
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const items = await githubRequest(
    `/repos/${repository}/issues?state=open&per_page=${safeLimit}`,
    {},
    readOptions,
  );
  return items
    .filter((item) => !item.pull_request)
    .map((item) => ({
      number: item.number,
      title: item.title,
      state: item.state,
      updatedAt: item.updated_at,
      url: item.html_url,
    }));
}

export async function listOpenPullRequests(
  repository = configuredRepository(),
  limit = 20,
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const items = await githubRequest(
    `/repos/${repository}/pulls?state=open&per_page=${safeLimit}`,
    {},
    readOptions,
  );
  return items.map((item) => ({
    number: item.number,
    title: item.title,
    draft: Boolean(item.draft),
    state: item.state,
    head: item.head?.ref || null,
    base: item.base?.ref || null,
    updatedAt: item.updated_at,
    url: item.html_url,
  }));
}

// Every submitted review of one pull request, oldest first.
export async function listPullRequestReviews(
  number,
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const reviews = [];
  for (let page = 1; page <= 10; page += 1) {
    const rows = await githubRequest(
      `/repos/${repository}/pulls/${Number(number)}/reviews?per_page=100&page=${page}`,
      {},
      readOptions,
    );
    reviews.push(...rows);
    if (rows.length < 100) return reviews;
  }
  throw new GitHubServiceError("Прегледите са твърде много за проверка.", 502, "GITHUB_REVIEWS_TOO_MANY");
}

// Every commit of one pull request; GitHub lists at most 250.
export async function listPullRequestCommits(
  number,
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const commits = [];
  for (let page = 1; page <= 3; page += 1) {
    const rows = await githubRequest(
      `/repos/${repository}/pulls/${Number(number)}/commits?per_page=100&page=${page}`,
      {},
      readOptions,
    );
    commits.push(...rows);
    if (rows.length < 100 && commits.length < 250) return commits;
  }
  throw new GitHubServiceError("Commit-ите са твърде много за проверка.", 502, "GITHUB_COMMITS_TOO_MANY");
}

// The latest status of each context on one commit.
export async function getCommitStatuses(
  sha,
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository);
  if (!/^[a-f0-9]{40}$/iu.test(sha)) {
    throw new GitHubServiceError("Невалиден commit.", 400, "INVALID_COMMIT_SHA");
  }
  const data = await githubRequest(`/repos/${repository}/commits/${sha}/status?per_page=100`, {}, readOptions);
  return (data.statuses || []).map(({ context, state }) => ({ context, state }));
}

// One pull request by its number: its state, its checks and its files, as
// GitHub has them now („покажи PR 594“, item 3).
export async function getPullRequestDetails(
  number,
  repository = configuredRepository(),
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const pull = Number(number);
  if (!Number.isInteger(pull) || pull < 1 || pull > 999999) {
    throw new GitHubServiceError("Невалиден номер на Pull Request.", 400, "INVALID_PULL_REQUEST");
  }
  const data = await githubRequest(`/repos/${repository}/pulls/${pull}`, {}, readOptions);
  const headSha = typeof data.head?.sha === "string" ? data.head.sha : "";
  const [files, checks] = await Promise.all([
    githubRequest(`/repos/${repository}/pulls/${pull}/files?per_page=100`, {}, readOptions),
    /^[a-f0-9]{40}$/iu.test(headSha)
      ? githubRequest(`/repos/${repository}/commits/${headSha}/check-runs?per_page=100`, {}, readOptions).catch(
          () => null,
        )
      : null,
  ]);
  const runs = Array.isArray(checks?.check_runs) ? checks.check_runs : [];
  return {
    number: data.number,
    title: data.title || "",
    state: data.state,
    merged: Boolean(data.merged || data.merged_at),
    mergedAt: data.merged_at || null,
    draft: Boolean(data.draft),
    head: data.head?.ref || null,
    base: data.base?.ref || null,
    headSha: headSha.slice(0, 7),
    headShaFull: headSha.toLowerCase(),
    mergeSha: data.merged_at ? data.merge_commit_sha || null : null,
    authorId: data.user?.id ?? null,
    authorLogin: data.user?.login ?? null,
    baseOwnerId: data.base?.repo?.owner?.id ?? null,
    url: data.html_url,
    additions: data.additions || 0,
    deletions: data.deletions || 0,
    changedFiles: data.changed_files || 0,
    files: (Array.isArray(files) ? files : []).map((file) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions || 0,
      deletions: file.deletions || 0,
      previousPath: file.previous_filename || null,
    })),
    checks: checks
      ? runs.map((run) => ({ name: run.name, status: run.status, conclusion: run.conclusion || null }))
      : null,
  };
}

export async function listRecentWorkflowRuns(
  repository = configuredRepository(),
  limit = 20,
  readOptions = {},
) {
  assertAllowedRepository(repository);
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const data = await githubRequest(
    `/repos/${repository}/actions/runs?per_page=${safeLimit}`,
    {},
    readOptions,
  );
  return (Array.isArray(data.workflow_runs) ? data.workflow_runs : []).map(
    (run) => ({
      id: run.id,
      name: run.name || run.display_title || "GitHub Actions",
      event: run.event || null,
      status: run.status || null,
      conclusion: run.conclusion || null,
      headSha: run.head_sha || null,
      branch: run.head_branch || null,
      createdAt: run.created_at || null,
      updatedAt: run.updated_at || null,
      url: run.html_url || null,
    }),
  );
}

export async function getGitHubReadOverview({
  repository = configuredRepository(),
  limit = 10,
  accessToken,
} = {}) {
  assertAllowedRepository(repository);
  const readOptions = accessToken ? { accessToken } : {};
  const [summary, commits, issues, pullRequests, workflowRuns] =
    await Promise.all([
      getRepositorySummary(repository, readOptions),
      listRecentCommits(repository, limit, readOptions),
      listOpenIssues(repository, limit, readOptions),
      listOpenPullRequests(repository, limit, readOptions),
      listRecentWorkflowRuns(repository, limit, readOptions),
    ]);
  return Object.freeze({
    summary,
    commits: Object.freeze(commits),
    issues: Object.freeze(issues),
    pullRequests: Object.freeze(pullRequests),
    workflowRuns: Object.freeze(workflowRuns),
  });
}

// „PR 594“, „pull request #594“, „пул рекуест 594“: one pull request by its
// number.
const PULL_REQUEST_NUMBER =
  /(?:(?<![\p{L}\d])pr|pull[\s-]*request|пул[\s-]*р[еи]к[ув]?[еи]ст)(?:-?а|-?и|s)?\s*(?:№|#|номер\s*)?(\d{1,6})(?!\d)/iu;

export function pullRequestNumberOf(message) {
  const match = String(message || "").match(PULL_REQUEST_NUMBER);
  return match ? Number(match[1]) : 0;
}

const latestMergedMainAsked = (text) =>
  /(?:последн[а-я]*|най-нов[а-я]*|latest|last|recent).{0,55}(?:сл[яе]т[а-я]*|merged|merge)(?:.{0,30}(?:\bpr\b|pull[\s-]*request|пул[\s-]*рек[а-я]*))?|(?:сл[яе]т[а-я]*|merged).{0,30}(?:\bpr\b|pull[\s-]*request).{0,25}(?:последн[а-я]*|latest|last)/iu.test(text);
const mainHeadAsked = (text) =>
  /(?:\bmain\b.{0,35}\b(?:sha|commit|head)\b|\b(?:sha|commit|head)\b.{0,35}\bmain\b|комит[а-я]*.{0,35}\bmain\b)/iu.test(text);
const githubOverviewAsked = (text) =>
  /(?:\bgithub\b|ги[тд][\s-]*хъб).{0,35}(?:overview|обзор|общ\s+статус|състояние)|(?:overview|обзор|общ\s+статус|състояние).{0,35}(?:\bgithub\b|ги[тд][\s-]*хъб)/iu.test(text);

export function isGitHubReadRequest(message) {
  const text = typeof message === "string" ? message.trim().toLowerCase() : "";
  return (
    /(?:\bgithub\b|ги[тд][\s-]*хъб|(?:^|\s)хъб(?:ът|а)?(?=\s|[?!.,:;]|$))/iu.test(
      text,
    ) ||
    pullRequestNumberOf(text) > 0 ||
    mainHeadAsked(text) ||
    (latestMergedMainAsked(text) && /(?:\bpr\b|pull[\s-]*request|пул[\s-]*рек|\bmain\b)/iu.test(text)) ||
    /\b(commit|комит|хранилищ|репозитор)/u.test(text) ||
    /последн(?:ата|ите)\s+промян/u.test(text)
  );
}

function isRepositoryArchitectureRequest(message) {
  const text = typeof message === "string" ? message.trim().toLowerCase() : "";
  return /(?:tool\s+registry|capability\s+engine|регистрирани\s+инструменти|разрешения.*инструмент|последно\s+поправени\s+проблем)/iu.test(
    text,
  );
}

function extractArray(block, field) {
  const match = block.match(new RegExp(`${field}:\\s*\\[([\\s\\S]*?)\\]`, "u"));
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((item) => item[1]);
}

function parseRegisteredTools(source) {
  const definitions = [];
  const starts = [...source.matchAll(/\{\s*id:\s*"([^"]+)"/gu)];
  for (const [index, start] of starts.entries()) {
    const end = starts[index + 1]?.index ?? source.length;
    const block = source.slice(start.index, end);
    const name = block.match(/name:\s*"([^"]+)"/u)?.[1] || start[1];
    definitions.push({
      id: start[1],
      name,
      capabilities: extractArray(block, "capabilities"),
      permissions: extractArray(block, "permissions"),
    });
  }
  return definitions;
}

async function answerRepositoryArchitectureQuestion(text, readOptions = {}) {
  const repository = getConfiguredRepository();

  if (
    /къде\s+(?:са|се намират).*tool\s+registry.*capability\s+engine/iu.test(
      text,
    )
  ) {
    return [
      "1. Основните файлове са:",
      "• Tool Registry: src/tools/toolRegistry.js",
      "• Capability Engine: src/tools/capabilityEngine.js",
    ].join("\n");
  }

  if (/кои\s+инструменти.*регистриран/iu.test(text)) {
    const registry = await getFileContent(
      "src/tools/toolRegistry.js",
      repository,
      "main",
      readOptions,
    );
    const tools = parseRegisteredTools(registry.content);
    return [
      `2. В Tool Registry са регистрирани ${tools.length} инструмента:`,
      ...tools.map((tool) => `• ${tool.name} (${tool.id})`),
    ].join("\n");
  }

  if (/какви\s+разрешения.*(?:всеки|инструмент)/iu.test(text)) {
    const registry = await getFileContent(
      "src/tools/toolRegistry.js",
      repository,
      "main",
      readOptions,
    );
    const tools = parseRegisteredTools(registry.content);
    return [
      "3. Разрешения по инструменти:",
      ...tools.map(
        (tool) =>
          `• ${tool.name}: ${tool.permissions.length ? tool.permissions.join(", ") : "няма"}`,
      ),
    ].join("\n");
  }

  if (/чатът.*(?:действително\s+)?използва.*capability\s+engine/iu.test(text)) {
    const [chat, engine] = await Promise.all([
      getFileContent("src/routes/chat.js", repository, "main", readOptions),
      getFileContent(
        "src/tools/capabilityEngine.js",
        repository,
        "main",
        readOptions,
      ),
    ]);
    const chatUsesEngine =
      /executeDetectedCapabilities/gu.test(chat.content) &&
      /executeCapability/gu.test(chat.content);
    const engineHasGitHubExecutor =
      /"github-read"[\s\S]*answerGitHubReadRequest/gu.test(engine.content);
    return [
      "4. Проверка на връзката:",
      chatUsesEngine && engineHasGitHubExecutor
        ? "• Да — chat.js подава засечените GitHub задачи към executeCapability, а Capability Engine ги изпълнява чрез github-read."
        : "• Не успях да потвърдя пълната изпълнима връзка в актуалния main.",
    ].join("\n");
  }

  if (/кои\s+са.*(?:три|3).*последно\s+поправен.*проблем/iu.test(text)) {
    const [registry, engine] = await Promise.all([
      getFileContent(
        "src/tools/toolRegistry.js",
        repository,
        "main",
        readOptions,
      ),
      getFileContent(
        "src/tools/capabilityEngine.js",
        repository,
        "main",
        readOptions,
      ),
    ]);
    const checks = [
      {
        ok: /capabilityPermissions\?\.\[capability\]/u.test(engine.content),
        text: "точно съпоставяне capability → permission",
      },
      {
        ok: /if\s*\(!tools\.has\(definition\.id\)\)\s*registerTool/u.test(
          registry.content,
        ),
        text: "идемпотентна регистрация на основните инструменти",
      },
      {
        ok: /CAPABILITY_EMPTY_RESULT/u.test(engine.content),
        text: "отхвърляне на празен или невалиден резултат",
      },
    ];
    return [
      "5. Трите последно поправени проблема са:",
      ...checks.map(
        (check) =>
          `• ${check.text}${check.ok ? " — потвърдено в main" : " — не е потвърдено"}`,
      ),
    ].join("\n");
  }

  return null;
}

const FILE_STATUS_LABELS = Object.freeze({
  added: "добавен",
  modified: "променен",
  removed: "изтрит",
  renamed: "преименуван",
});

// The pull request as the person reads it: its state, checks, then files.
export function formatPullRequestDetails(pull) {
  const state = pull.merged
    ? `слят${pull.mergedAt ? ` на ${String(pull.mergedAt).slice(0, 10)}` : ""}`
    : pull.state === "open"
      ? pull.draft
        ? "отворен (чернова)"
        : "отворен"
      : "затворен без сливане";
  const checks = Array.isArray(pull.checks) ? pull.checks : null;
  const failed = checks ? checks.filter((run) => run.status === "completed" && !["success", "neutral", "skipped"].includes(run.conclusion)) : [];
  const running = checks ? checks.filter((run) => run.status !== "completed") : [];
  const checksLine = !checks
    ? "Проверки: не се виждат."
    : !checks.length
      ? "Проверки: няма."
      : failed.length
        ? `Проверки: ${failed.length} от ${checks.length} не минаха (${failed.map((run) => run.name).join(", ")}).`
        : running.length
          ? `Проверки: ${checks.length - running.length} от ${checks.length} минаха, ${running.length} още вървят.`
          : `Проверки: ${checks.length} от ${checks.length} минаха.`;
  const shown = pull.files.slice(0, 50);
  return [
    `PR #${pull.number} — ${pull.title}`,
    `Състояние: ${state}; ${pull.head || "?"} → ${pull.base || "?"}${pull.headSha ? ` (${pull.headSha})` : ""}.`,
    checksLine,
    `Променени файлове: ${pull.changedFiles || pull.files.length}, +${pull.additions}/-${pull.deletions} реда.`,
    ...shown.map((file) => {
      const status = FILE_STATUS_LABELS[file.status] || file.status || "променен";
      const rename = file.previousPath ? ` от ${file.previousPath}` : "";
      return `• ${file.path} — ${status}${rename}; +${file.additions}/-${file.deletions} реда.`;
    }),
    ...(pull.files.length > shown.length ? [`… и още ${pull.files.length - shown.length} файла.`] : []),
    ...(pull.url ? [pull.url] : []),
  ].join("\n");
}

// „Какво става с PR 594“, „статус на задача #12“ (code.task-status). Until
// 21.08.2026 (#328) this read the task or pull request itself; since then it
// answered with the latest commit. A pull request gets its state, checks and
// files; an issue its state.
export async function answerGitHubItemStatus(number, readOptions = {}) {
  const repository = getConfiguredRepository();
  assertAllowedRepository(repository);
  const item = Number(number);
  if (!Number.isInteger(item) || item < 1 || item > 999999) {
    throw new GitHubServiceError("Невалиден номер на GitHub задача.", 400, "INVALID_ISSUE_NUMBER");
  }
  const issue = await githubRequest(`/repos/${repository}/issues/${item}`, {}, readOptions);
  if (issue.pull_request) {
    return formatPullRequestDetails(await getPullRequestDetails(item, repository, readOptions));
  }
  const copilotAssigned = (issue.assignees || []).some(
    (assignee) =>
      assignee?.type === "Bot" &&
      /^(?:copilot|copilot-swe-agent(?:\[bot\])?)$/iu.test(assignee.login || ""),
  );
  const copilotLines = [];
  if (copilotAssigned) {
    copilotLines.push("Изпълнител: Copilot cloud agent.");
    try {
      const timeline = await githubRequest(
        `/repos/${repository}/issues/${item}/timeline?per_page=100`,
        {},
        readOptions,
      );
      const linkedPullNumbers = [
        ...new Set(
          (Array.isArray(timeline) ? timeline : [])
            .filter(
              (event) =>
                event?.event === "cross-referenced" &&
                event?.source?.issue?.pull_request &&
                Number.isSafeInteger(event.source.issue.number),
            )
            .map((event) => event.source.issue.number),
        ),
      ];
      for (const pullNumber of linkedPullNumbers.slice(0, 3)) {
        const pull = await getPullRequestDetails(
          pullNumber,
          repository,
          readOptions,
        );
        copilotLines.push("", formatPullRequestDetails(pull));
      }
      if (!linkedPullNumbers.length) {
        copilotLines.push("Свързан Pull Request още не се вижда в GitHub историята на задачата.");
      }
    } catch (error) {
      if (!(error instanceof GitHubServiceError)) throw error;
      copilotLines.push(
        `Статусът на свързан Pull Request и проверките му не можа да бъде прочетен: ${error.message}`,
      );
    }
  }
  return [
    `GitHub задача #${issue.number} — ${issue.title || ""}`,
    `Състояние: ${issue.state === "open" ? "отворена" : "затворена"}.`,
    ...copilotLines,
    ...(issue.html_url ? [issue.html_url] : []),
  ].join("\n");
}

// GitHub's default branch need not be main. An explicit main SHA is
// fetched from that ref, and always rendered in full.
async function readMainHead(repository, readOptions) {
  const data = await githubRequest(`/repos/${repository}/commits?sha=main&per_page=1`, {}, readOptions);
  const item = Array.isArray(data) ? data[0] : null;
  if (!item || !/^[a-f0-9]{40}$/iu.test(item.sha || "")) {
    throw new GitHubServiceError("GitHub не върна проверим SHA на main.", 503, "GITHUB_MAIN_SHA_UNAVAILABLE");
  }
  return item;
}

// A closed PR is not necessarily merged. Sort by updated timestamp and
// compare actual merged_at; updated_at can be later because of any comment.
// Read a bounded number of pages, claiming latest only once an older
// update boundary proves no unexamined PR could have merged later.
async function readLatestMergedMain(repository, readOptions) {
  let latest = null;
  let checked = 0;
  let complete = false;
  for (let page = 1; page <= 3; page++) {
    const rows = await githubRequest(`/repos/${repository}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`, {}, readOptions);
    if (!Array.isArray(rows)) throw new GitHubServiceError("GitHub не върна списък на затворените PR.", 503, "GITHUB_MERGED_PR_UNAVAILABLE");
    checked += rows.length;
    for (const row of rows) {
      const mergedAt = Date.parse(row?.merged_at || "");
      if (row?.base?.ref === "main" && Number.isSafeInteger(row.number) && row.number > 0 && Number.isFinite(mergedAt) &&
          (!latest || mergedAt > Date.parse(latest.merged_at))) latest = row;
    }
    const lastUpdated = Date.parse(rows.at(-1)?.updated_at || "");
    if (rows.length < 100 || (latest && Number.isFinite(lastUpdated) && lastUpdated <= Date.parse(latest.merged_at))) {
      complete = true;
      break;
    }
  }
  return { latest, checked, complete };
}

function mergedMainLine({ latest, checked, complete }) {
  if (!latest) return complete ? "Няма слети Pull Request-и към main." : `Не намерих слят Pull Request към main сред ${checked} проверени; не е доказано, че няма други.`;
  return [
    `${complete ? "Последен слят Pull Request към main" : `Най-нов слят Pull Request сред ${checked} проверени (непълен преглед)`}: #${latest.number} — ${latest.title || ""}.`,
    `Слят: ${latest.merged_at}${/^[a-f0-9]{40}$/iu.test(latest.merge_commit_sha || "") ? `; merge SHA: ${latest.merge_commit_sha}` : ""}.`,
    ...(latest.html_url ? [latest.html_url] : []),
  ].join("\n");
}

export async function answerGitHubReadRequest(message, readOptions = {}) {
  if (
    !isGitHubReadRequest(message) &&
    !isRepositoryArchitectureRequest(message)
  ) {
    return null;
  }

  const text = message.toLowerCase();
  const pullNumber = pullRequestNumberOf(text);
  if (pullNumber) {
    return formatPullRequestDetails(
      await getPullRequestDetails(pullNumber, getConfiguredRepository(), readOptions),
    );
  }
  const architectureAnswer = await answerRepositoryArchitectureQuestion(text, readOptions);
  if (architectureAnswer) return architectureAnswer;
  const asksForOpenPullRequests =
    /(?:отворен(?:и|ите)?\s+(?:pull\s*request|pr)|(?:pull\s*request|pr)(?:-а|-и|s)?\s+.*отворен|колко\s+.*(?:pull\s*request|pr))/iu.test(text);
  const asksForDetails =
    /(?:кои|изброй|файлов|файли|diff|разлик|подробност|какво точно|във всеки файл)/u.test(text);
  const overview = githubOverviewAsked(text);
  const wantsMain = mainHeadAsked(text) || overview;
  const wantsMerged = latestMergedMainAsked(text) || overview;
  if (wantsMerged || (wantsMain && (!asksForDetails || asksForOpenPullRequests))) {
    const repository = getConfiguredRepository();
    const [main, merged, summary, openPulls] = await Promise.all([
      wantsMain ? readMainHead(repository, readOptions) : null,
      wantsMerged ? readLatestMergedMain(repository, readOptions) : null,
      overview ? getGitHubReadOverview({ repository, limit: 5, accessToken: normalizeAccessToken(readOptions) }) : null,
      asksForOpenPullRequests ? listOpenPullRequests(repository, 50, readOptions) : null,
    ]);
    return [
      `GitHub — ${repository} (само за четене).`,
      ...(main ? [`main SHA: ${main.sha}`, `Последният commit в main е ${main.sha} — ${main.commit?.message || ""}`] : []),
      ...(merged ? [mergedMainLine(merged)] : []),
      ...(openPulls ? [
        `Отворени Pull Request-и: ${openPulls.length === 50 ? "поне 50" : openPulls.length}.`,
        ...openPulls.map(pr => `• #${pr.number} — ${pr.title}${pr.draft ? " (draft)" : ""}`),
      ] : []),
      ...(summary ? [
        `Отворени PR (до 5): ${summary.pullRequests.length}.`,
        ...summary.pullRequests.map(pr => `• #${pr.number} — ${pr.title}`),
        `Отворени задачи (до 5): ${summary.issues.length}.`,
        `Последни GitHub Actions (до 5): ${summary.workflowRuns.map(run => `${run.name || run.workflowName || "Workflow"}: ${run.conclusion || run.status || "неизвестно"}`).join("; ") || "няма върнати записи"}.`,
      ] : []),
    ].join("\n");
  }
  if (asksForOpenPullRequests) {
    const repository = getConfiguredRepository();
    const asksForLatestCommit =
      /(?:последн(?:ия|ият|ата).*\b(?:commit|комит)\b|\bmain\b)/iu.test(text);
    const [pullRequests, commits] = await Promise.all([
      listOpenPullRequests(repository, 50, readOptions),
      asksForLatestCommit ? listRecentCommits(repository, 1, readOptions) : [],
    ]);
    const latestCommit = commits[0];
    return [
      ...(latestCommit
        ? [
            `Последният commit в main е ${latestCommit.shortSha} — ${latestCommit.message}${latestCommit.date ? ` (${latestCommit.date})` : ""}.`,
          ]
        : []),
      `Отворени Pull Request-и: ${pullRequests.length === 50 ? "поне 50" : pullRequests.length}.`,
      ...pullRequests.map(
        (pullRequest) =>
          `• #${pullRequest.number} — ${pullRequest.title}${pullRequest.draft ? " (draft)" : ""}`,
      ),
    ].join("\n");
  }
  const explicitRef = message.match(/\b[a-f0-9]{7,40}\b/iu)?.[0];

  if (asksForDetails) {
    const ref =
      explicitRef ||
      (await listRecentCommits(getConfiguredRepository(), 1, readOptions))[0]
        ?.sha;
    if (!ref) {
      return "В GitHub не намерих commit за подробна проверка.";
    }

    const commit = await getCommitDetails(
      ref,
      getConfiguredRepository(),
      readOptions,
    );
    if (!commit.files.length) {
      return `Commit ${commit.shortSha} няма отчетени променени файлове.`;
    }

    const statusLabels = {
      added: "добавен",
      modified: "променен",
      removed: "изтрит",
      renamed: "преименуван",
    };
    return [
      `В commit ${commit.shortSha} са променени ${commit.files.length} файла:`,
      ...commit.files.map((file) => {
        const status = statusLabels[file.status] || file.status || "променен";
        const rename = file.previousPath ? ` от ${file.previousPath}` : "";
        return `• ${file.path} — ${status}${rename}; +${file.additions}/-${file.deletions} реда.`;
      }),
      `Общо: +${commit.stats.additions}/-${commit.stats.deletions} реда.`,
    ].join("\n");
  }

  const commits = await listRecentCommits(
    getConfiguredRepository(),
    5,
    readOptions,
  );
  if (!commits.length) {
    return "В GitHub не намерих commit-и за разрешеното хранилище.";
  }

  const asksForSeveral = /последните|промените|комитите|commit-и|история/u.test(
    text,
  );
  const selected = asksForSeveral ? commits : commits.slice(0, 1);
  const heading =
    selected.length === 1
      ? "Последната реална промяна в GitHub е:"
      : "Последните реални промени в GitHub са:";

  return [
    heading,
    ...selected.map(
      (commit) =>
        `• ${commit.shortSha} — ${commit.message}${commit.date ? ` (${commit.date})` : ""}`,
    ),
  ].join("\n");
}
