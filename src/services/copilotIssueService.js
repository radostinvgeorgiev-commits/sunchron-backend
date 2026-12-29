import { copilotExistingIssueIntent } from "./copilotIssueIntent.js";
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
// Reject overlapping direct requests in this worker. GitHub controls actual
// assignee membership; don't promise cross-instance exactly-once delivery.
const existingAssignmentsInFlight = new Set();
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
        ? "GitHub може да е изпълнил възлагането. Провери хранилището преди повторен опит."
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
        "GitHub може да е изпълнил възлагането. Провери хранилището преди повторен опит.",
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

// GitHub documents addAssigneesToAssignable with agentAssignment for
// existing Issues; unlike replaceActorsForAssignable this preserves every
// other assignee. Use only a node ID resolved from our configured repository.
// https://docs.github.com/en/enterprise-cloud@latest/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api#assigning-an-existing-issue
const EXISTING_ISSUE_FIELDS = `
  id number title url state
  repository { id nameWithOwner }
  assignees(first: 100) { nodes { id login } pageInfo { hasNextPage } }
`;
const EXISTING_ISSUE_QUERY = `
  query ExistingCopilotIssue($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      id nameWithOwner
      issue(number: $number) { ${EXISTING_ISSUE_FIELDS} body }
      suggestedActors(capabilities: [CAN_BE_ASSIGNED], first: 100) {
        nodes { __typename ... on Bot { login id } ... on User { login id } }
      }
    }
  }
`;
const ASSIGN_EXISTING_ISSUE_MUTATION = `
  mutation AssignExistingCopilotIssue($input: AddAssigneesToAssignableInput!) {
    addAssigneesToAssignable(input: $input) {
      assignable { ... on Issue { ${EXISTING_ISSUE_FIELDS} } }
    }
  }
`;

function isMatchingIssue(issue, repo, repository, number) {
  return typeof issue?.id === "string" && issue.id.length > 0 &&
    issue.number === number &&
    typeof repo?.id === "string" && repo.id.length > 0 &&
    typeof repo.nameWithOwner === "string" && repo.nameWithOwner.toLowerCase() === repository.toLowerCase() &&
    issue.repository?.id === repo.id &&
    typeof issue.repository.nameWithOwner === "string" &&
    issue.repository.nameWithOwner.toLowerCase() === repository.toLowerCase() &&
    issue.url === `https://github.com/${repo.nameWithOwner}/issues/${number}` &&
    typeof issue.title === "string" &&
    Array.isArray(issue.assignees?.nodes) &&
    issue.assignees.pageInfo?.hasNextPage === false &&
    issue.assignees.nodes.every((node) =>
      typeof node?.id === "string" && node.id.length > 0 && typeof node.login === "string"
    );
}

// GitHub's documented login is copilot-swe-agent (REST uses [bot]).
// Issue.assignees is a UserConnection, while suggestedActors can be Bot/User.
// A generic "Copilot" display/login or conflicting ID is not equivalent to
// a verified agent identity. Stop rather than risking a second task.
function isDocumentedCopilotLogin(login) {
  return /^(?:copilot-swe-agent(?:\[bot\])?)$/iu.test(login);
}

function isPossiblyCopilotAssignee(node) {
  return isDocumentedCopilotLogin(node.login) || /^copilot$/iu.test(node.login);
}

function existingIssueReceipt(issue, alreadyAssigned) {
  return Object.freeze({
    number: issue.number,
    id: issue.id,
    title: issue.title,
    url: issue.url,
    state: issue.state,
    assigned: true,
    alreadyAssigned,
    existing: true,
    assignees: Object.freeze(issue.assignees.nodes.map((item) => item.login)),
  });
}

async function reuseExistingIssue({ repository, number, ownerId, sessionId, githubSession, env, fetchImpl, executeWrite }) {
  const { owner, name } = repositoryParts(repository);
  const options = { token: githubSession.accessToken, env, fetchImpl };
  const read = await graphRequest(EXISTING_ISSUE_QUERY, { owner, name, number }, options);
  const repo = read.repository;
  const issue = repo?.issue;
  if (!isMatchingIssue(issue, repo, repository, number)) {
    throw new CopilotIssueError("Номерът не е потвърден като съществуващ Issue в разрешеното хранилище. Не създавам нова задача.", 404, "COPILOT_EXISTING_ISSUE_UNVERIFIED");
  }
  if (issue.state !== "OPEN") {
    throw new CopilotIssueError("Задачата не е отворена. Не възлагам и не създавам нова задача.", 409, "COPILOT_EXISTING_ISSUE_CLOSED");
  }
  if (SECRET_PATTERN.test(issue.title)) {
    throw new CopilotIssueError("Заглавието на Issue прилича на съдържание с тайна.", 400, "COPILOT_TASK_SECRET_BLOCKED");
  }
  const agent = (repo.suggestedActors?.nodes || []).find(
    (actor) => actor?.login === COPILOT_LOGIN && typeof actor.id === "string" && actor.id.length > 0 &&
      ["Bot", "User"].includes(actor.__typename),
  );
  const alreadyAssigned = issue.assignees.nodes.some((node) =>
    agent ? node.id === agent.id : isDocumentedCopilotLogin(node.login));
  if (alreadyAssigned) {
    // Read only: neither a new assignment, nor an audit of an external write.
    return existingIssueReceipt(issue, true);
  }
  if (issue.assignees.nodes.some(isPossiblyCopilotAssignee)) {
    throw new CopilotIssueError("Има непотвърдена самоличност на Copilot сред изпълнителите. Провери същия Issue; не изпращам повторно възлагане.", 409, "COPILOT_EXISTING_ASSIGNEE_UNVERIFIED");
  }
  if (typeof issue.body !== "string" || SECRET_PATTERN.test(issue.body)) {
    throw new CopilotIssueError("Съдържанието на Issue не е безопасно потвърдено за възлагане.", 400, "COPILOT_TASK_SECRET_BLOCKED");
  }
  if (!agent) {
    throw new CopilotIssueError("Copilot cloud agent не е активен за това хранилище.", 409, "COPILOT_AGENT_NOT_AVAILABLE");
  }
  return executeWrite({
    action: COPILOT_ASSIGNMENT_ACTION,
    capability: "code.copilot-task",
    actor: "novarium-copilot-agent",
    ownerId,
    sessionId,
    resource: repository,
    details: `copilot-existing-assignment:#${number}`,
    auditDecision: "allowed",
    execute: async () => {
      const result = await graphRequest(ASSIGN_EXISTING_ISSUE_MUTATION, {
        input: {
          assignableId: issue.id,
          assigneeIds: [agent.id],
          agentAssignment: {
            targetRepositoryId: repo.id,
            baseRef: "main",
            customInstructions: COPILOT_INSTRUCTIONS,
            customAgent: "",
          },
        },
      }, { ...options, mutation: true });
      const assigned = result.addAssigneesToAssignable?.assignable;
      if (!isMatchingIssue(assigned, repo, repository, number) ||
          assigned.id !== issue.id || assigned.state !== "OPEN" ||
          SECRET_PATTERN.test(assigned.title) ||
          !assigned.assignees.nodes.some((node) => node.id === agent.id) ||
          !issue.assignees.nodes.every((original) =>
            assigned.assignees.nodes.some((node) => node.id === original.id))) {
        throw new CopilotIssueError("GitHub не потвърди точното възлагане. Провери същия Issue преди повторен опит.", 502, "COPILOT_GITHUB_RESULT_UNCERTAIN");
      }
      return existingIssueReceipt(assigned, false);
    },
  });
}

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
  const intent = copilotExistingIssueIntent(message);
  if (intent?.kind === "ambiguous") {
    throw new CopilotIssueError("Посочи една съществуваща GitHub задача за възлагане на Copilot. Не създавам нова задача.", 400, "COPILOT_EXISTING_ISSUE_AMBIGUOUS");
  }
  if (intent?.kind === "existing") {
    const key = `${repository.toLowerCase()}#${intent.number}`;
    if (existingAssignmentsInFlight.has(key)) {
      throw new CopilotIssueError("Проверката или възлагането на същия Issue вече се изпълнява. Провери състоянието му преди повторение.", 409, "COPILOT_EXISTING_ASSIGNMENT_IN_PROGRESS");
    }
    existingAssignmentsInFlight.add(key);
    try {
      return await reuseExistingIssue({
        repository, number: intent.number, ownerId, sessionId, githubSession, env, fetchImpl, executeWrite,
      });
    } finally {
      existingAssignmentsInFlight.delete(key);
    }
  }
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
  if (issue.existing) {
    return [
      issue.alreadyAssigned
        ? `GitHub Issue #${issue.number} вече е възложен на Copilot cloud agent. Няма ново възлагане.`
        : `Възложих съществуващия GitHub Issue #${issue.number} на Copilot cloud agent. Не е създаден нов Issue.`,
      `Задача: ${issue.title}`,
      "Състояние: отворена. Възлагането не доказва, че агентът е започнал или завършил работа.",
      `Проверявай Issue #${issue.number} за свързания PR и неговите проверки.`,
      issue.url,
    ].join("\n");
  }
  return [
    issue.assigned
      ? `Възложих задачата на Copilot cloud agent като GitHub Issue #${issue.number}.`
      : `Създадох GitHub Issue #${issue.number}, но GitHub не потвърди възлагането към Copilot. Провери задачата, преди да опиташ отново.`,
    `Задача: ${issue.title}`,
    `Проверявай Issue #${issue.number} за статуса и свързания PR; кодът няма да се слива или deploy-ва автоматично.`,
    issue.url,
  ].join("\n");
}
