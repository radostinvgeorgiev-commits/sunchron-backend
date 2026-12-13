import { executeAuditedWriteAction } from "./permissionService.js";
import { getConfiguredRepository } from "./githubService.js";
import {
  isAuthorizedGitHubLogin,
} from "./githubOAuthService.js";

const COPILOT_ASSIGNMENT_ACTION = "github.copilot.assignment";
const COPILOT_LOGIN = "copilot-swe-agent";
const COPILOT_INSTRUCTIONS =
  "Follow AGENTS.md and .github/copilot-instructions.md. Implement only this issue, run the focused tests, and open a pull request against the requested base branch. Do not merge or deploy.";
const API_VERSION = "2026-03-10";
const MAX_TITLE_LENGTH = 160;
const MAX_BODY_LENGTH = 8_000;
const SECRET_PATTERN =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AIza[\w-]{20,})|\b(?:password|парола|api[\s_-]*key|secret|токен)\s*[:=]\s*\S+)/iu;

export class CopilotIssueError extends Error {
  constructor(message, status = 502, code = "COPILOT_ISSUE_ERROR") {
    super(message);
    this.name = "CopilotIssueError";
    this.status = status;
    this.code = code;
  }
}

function cleanText(value, maxLength, label, { required = false } = {}) {
  const clean =
    typeof value === "string"
      ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, " ").trim()
      : "";
  if (required && !clean) {
    throw new CopilotIssueError(`Липсва ${label}.`, 400, "COPILOT_TASK_INPUT_MISSING");
  }
  if (clean.length > maxLength) {
    throw new CopilotIssueError(`${label} е прекалено дълго.`, 400, "COPILOT_TASK_INPUT_TOO_LONG");
  }
  return clean;
}

function repositoryParts(repository) {
  const clean = String(repository || "").trim();
  const match = clean.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u);
  if (!match) {
    throw new CopilotIssueError(
      "GitHub хранилището не е конфигурирано правилно.",
      503,
      "COPILOT_REPOSITORY_INVALID",
    );
  }
  return { owner: match[1], name: match[2] };
}

function titleFromTask(message) {
  const firstLine = message.split(/\r?\n/u, 1)[0].replace(/^[-*#\s]+/u, "").trim();
  const candidate = firstLine || message;
  return candidate.length <= MAX_TITLE_LENGTH
    ? candidate
    : `${candidate.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

function taskBody(message, workContext) {
  const project = workContext?.project;
  const name = cleanText(project?.name, 120, "проект");
  const objective = cleanText(project?.objective, 600, "цел на проекта");
  if (!name && !objective) return message;
  return [
    message,
    "",
    "Контекст на активния проект:",
    ...(name ? [`Проект: ${name}`] : []),
    ...(objective ? [`Цел: ${objective}`] : []),
  ].join("\n");
}

function apiUrl(env) {
  return `${String(env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/u, "")}/graphql`;
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "GraphQL-Features": "coding_agent_model_selection",
    "User-Agent": "NovariumAI",
    "X-GitHub-Api-Version": API_VERSION,
  };
}

async function graphRequest(query, variables, { token, env, fetchImpl, mutation = false }) {
  let response;
  try {
    response = await fetchImpl(apiUrl(env), {
      method: "POST",
      headers: githubHeaders(token),
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new CopilotIssueError(
      mutation
        ? "GitHub може да е създал задачата. Провери хранилището преди повторен опит."
        : "Неуспешна връзка с GitHub преди създаването на задачата.",
      error?.name === "TimeoutError" ? 504 : 503,
      mutation ? "COPILOT_GITHUB_RESULT_UNCERTAIN" : "COPILOT_GITHUB_READ_FAILED",
    );
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || (Array.isArray(payload.errors) && payload.errors.length)) {
    const status = response.ok ? 502 : response.status || 502;
    if (mutation && (response.ok || status >= 500)) {
      throw new CopilotIssueError(
        "GitHub може да е създал задачата. Провери хранилището преди повторен опит.",
        status,
        "COPILOT_GITHUB_RESULT_UNCERTAIN",
      );
    }
    const code =
      status === 401
        ? "COPILOT_GITHUB_AUTH_FAILED"
        : status === 403
          ? "COPILOT_GITHUB_PERMISSION_REQUIRED"
          : "COPILOT_GITHUB_API_FAILED";
    throw new CopilotIssueError(
      status === 403
        ? "GitHub отказа действието. Провери дали Copilot cloud agent е разрешен и OAuth достъпът включва необходимите права."
        : status === 401
          ? "GitHub сесията е изтекла или невалидна. Свържи GitHub отново."
          : "GitHub не прие задачата. Нищо не се повтаря автоматично.",
      status,
      code,
    );
  }
  return payload.data || {};
}

const REPOSITORY_QUERY = `
  query CopilotAssignableActors($owner: String!, $name: String!) {
    repository(owner: $owner, name: $name) {
      id
      suggestedActors(capabilities: [CAN_BE_ASSIGNED], first: 100) {
        nodes {
          ... on Bot { login id }
          ... on User { login id }
        }
      }
    }
  }
`;

const CREATE_ISSUE_MUTATION = `
  mutation CreateCopilotIssue($input: CreateIssueInput!) {
    createIssue(input: $input) {
      issue {
        number
        title
        url
        assignees(first: 10) { nodes { id login } }
      }
    }
  }
`;

async function createAssignedIssue({
  repository,
  title,
  body,
  baseBranch,
  githubSession,
  env,
  fetchImpl,
}) {
  const { owner, name } = repositoryParts(repository);
  const read = await graphRequest(
    REPOSITORY_QUERY,
    { owner, name },
    { token: githubSession.accessToken, env, fetchImpl },
  );
  const repo = read.repository;
  if (!repo?.id) {
    throw new CopilotIssueError(
      "GitHub хранилището не е достъпно за свързания профил.",
      404,
      "COPILOT_REPOSITORY_NOT_FOUND",
    );
  }
  const agent = (repo.suggestedActors?.nodes || []).find(
    (actor) => actor?.login === COPILOT_LOGIN && typeof actor.id === "string",
  );
  if (!agent) {
    throw new CopilotIssueError(
      "Copilot cloud agent не е активен за това хранилище.",
      409,
      "COPILOT_AGENT_NOT_AVAILABLE",
    );
  }

  const result = await graphRequest(
    CREATE_ISSUE_MUTATION,
    {
      input: {
        repositoryId: repo.id,
        title,
        body,
        assigneeIds: [agent.id],
        agentAssignment: {
          targetRepositoryId: repo.id,
          baseRef: baseBranch,
          customInstructions: COPILOT_INSTRUCTIONS,
          customAgent: "",
        },
      },
    },
    { token: githubSession.accessToken, env, fetchImpl, mutation: true },
  );
  const issue = result.createIssue?.issue;
  if (!Number.isSafeInteger(issue?.number) || !issue?.url) {
    throw new CopilotIssueError(
      "GitHub не потвърди дали задачата е създадена. Провери хранилището преди повторен опит.",
      502,
      "COPILOT_GITHUB_RESULT_UNCERTAIN",
    );
  }
  return Object.freeze({
    number: issue.number,
    title: issue.title || title,
    url: issue.url,
    assigned: (issue.assignees?.nodes || []).some((item) => item?.id === agent.id),
    assignees: Object.freeze(
      (issue.assignees?.nodes || [])
        .map((item) => item?.login)
        .filter((login) => typeof login === "string"),
    ),
  });
}

export async function assignCopilotIssue({
  ownerId,
  sessionId,
  githubSession,
  message,
  workContext,
  env = process.env,
  executeWrite = executeAuditedWriteAction,
  fetchImpl = fetch,
} = {}) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    throw new CopilotIssueError(
      "Липсва проверен собственик за Copilot задачата.",
      401,
      "COPILOT_OWNER_REQUIRED",
    );
  }
  if (
    !githubSession?.login ||
    !isAuthorizedGitHubLogin(githubSession.login, env)
  ) {
    throw new CopilotIssueError(
      "Възлагането към Copilot е достъпно само през разрешения собственически GitHub профил.",
      403,
      "COPILOT_OWNER_GITHUB_REQUIRED",
    );
  }
  if (!githubSession.accessToken) {
    throw new CopilotIssueError(
      "GitHub сесията е невалидна. Свържи отново разрешения профил.",
      401,
      "COPILOT_GITHUB_SESSION_INVALID",
    );
  }
  const body = cleanText(taskBody(message, workContext), MAX_BODY_LENGTH, "описание на задачата", {
    required: true,
  });
  if (SECRET_PATTERN.test(body)) {
    throw new CopilotIssueError(
      "Задачата прилича на съдържание с тайна или ключ. Премахни го, преди да изпращаш към Copilot.",
      400,
      "COPILOT_TASK_SECRET_BLOCKED",
    );
  }
  const repository = getConfiguredRepository();
  repositoryParts(repository);
  const title = titleFromTask(body);
  return executeWrite({
    action: COPILOT_ASSIGNMENT_ACTION,
    capability: "code.copilot-task",
    actor: "novarium-copilot-agent",
    ownerId,
    sessionId,
    resource: repository,
    details: `copilot-assignment:${title}`,
    auditDecision: "allowed",
    execute: () =>
      createAssignedIssue({
        repository,
        title,
        body,
        baseBranch: "main",
        githubSession,
        env,
        fetchImpl,
      }),
  });
}

export function formatCopilotIssueResult(issue) {
  return [
    issue.assigned
      ? `Възложих задачата на Copilot cloud agent като GitHub Issue #${issue.number}.`
      : `Създадох GitHub Issue #${issue.number}, но GitHub не потвърди възлагането към Copilot. Провери задачата, преди да опиташ отново.`,
    `Задача: ${issue.title}`,
    `Проверявай Issue #${issue.number} за статуса и свързания PR; кодът няма да се слива или deploy-ва автоматично.`,
    issue.url,
  ].join("\n");
}
