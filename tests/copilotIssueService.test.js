import assert from "node:assert/strict";
import test from "node:test";

import {
  assignCopilotIssue,
  formatCopilotIssueResult,
} from "../src/services/copilotIssueService.js";

const ownerId = "owner-1";
const sessionId = "session-1";
const githubSession = {
  login: "radostinvgeorgiev-commits",
  accessToken: "github-user-token",
};
const env = {
  GITHUB_REPOSITORY: "radostinvgeorgiev-commits/sunchron-backend",
  SYNCHRON_OWNER_GITHUB_LOGIN: "radostinvgeorgiev-commits",
};

function githubResponse(data) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("dispatches an explicitly requested task without a per-task confirmation", async () => {
  const requests = [];
  let auditInput;
  const issue = await assignCopilotIssue({
    ownerId,
    sessionId,
    githubSession,
    message: "Добави тестове за статуса на задачите.",
    workContext: {
      project: { name: "NovariumAI", objective: "Проверими GitHub задачи" },
    },
    env,
    executeWrite: async (input) => {
      auditInput = input;
      return input.execute();
    },
    fetchImpl: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      assert.equal(options.headers.Authorization, "Bearer github-user-token");
      assert.equal(
        options.headers["GraphQL-Features"],
        "coding_agent_model_selection",
      );
      if (requests.length === 1) {
        return githubResponse({
          repository: {
            id: "repo-node-id",
            suggestedActors: {
              nodes: [{ login: "copilot-swe-agent", id: "copilot-bot-node-id" }],
            },
          },
        });
      }
      return githubResponse({
        createIssue: {
          issue: {
            number: 123,
            title: "Добави тестове за статуса на задачите.",
            url: "https://github.com/radostinvgeorgiev-commits/sunchron-backend/issues/123",
            assignees: {
              nodes: [{ id: "copilot-bot-node-id", login: "copilot-swe-agent" }],
            },
          },
        },
      });
    },
  });

  assert.equal(auditInput.action, "github.copilot.assignment");
  assert.equal(auditInput.capability, "code.copilot-task");
  assert.equal(auditInput.auditDecision, "allowed");
  assert.equal(auditInput.resource, env.GITHUB_REPOSITORY);
  assert.equal(auditInput.confirmationId, undefined);
  assert.equal(issue.number, 123);
  assert.equal(issue.assigned, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.variables.input.agentAssignment.baseRef, "main");
  assert.deepEqual(requests[1].body.variables.input.assigneeIds, [
    "copilot-bot-node-id",
  ]);
  assert.match(
    requests[1].body.variables.input.body,
    /Проект: NovariumAI/u,
  );
  assert.match(
    requests[1].body.variables.input.agentAssignment.customInstructions,
    /Do not merge or deploy/u,
  );
  assert.match(formatCopilotIssueResult(issue), /Issue #123/u);
});

test("blocks secret-like prompts before audit or GitHub calls", async () => {
  let auditCalls = 0;
  let githubCalls = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Публикувай API_KEY=sk-proj-123456789012345678901234.",
        env,
        executeWrite: async () => {
          auditCalls += 1;
        },
        fetchImpl: async () => {
          githubCalls += 1;
        },
      }),
    (error) => error.code === "COPILOT_TASK_SECRET_BLOCKED",
  );
  assert.equal(auditCalls, 0);
  assert.equal(githubCalls, 0);
});

test("requires an authorized connected GitHub session", async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession: { ...githubSession, accessToken: "" },
        message: "Добави тест.",
        env,
        executeWrite: async () => {
          calls += 1;
        },
      }),
    (error) => error.code === "COPILOT_GITHUB_SESSION_INVALID",
  );
  assert.equal(calls, 0);

  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession: { ...githubSession, login: "another-user" },
        message: "Добави тест.",
        env,
        executeWrite: async () => {
          calls += 1;
        },
      }),
    (error) => error.code === "COPILOT_OWNER_GITHUB_REQUIRED",
  );
  assert.equal(calls, 0);
});

test("does not retry a task when GitHub's mutation result is uncertain", async () => {
  let requests = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Добави тест.",
        env,
        executeWrite: async ({ execute }) => execute(),
        fetchImpl: async () => {
          requests += 1;
          if (requests === 1) {
            return githubResponse({
              repository: {
                id: "repo-node-id",
                suggestedActors: {
                  nodes: [{ id: "agent", login: "copilot-swe-agent" }],
                },
              },
            });
          }
          throw new Error("connection lost");
        },
      }),
    (error) => error.code === "COPILOT_GITHUB_RESULT_UNCERTAIN",
  );
  assert.equal(requests, 2);
});

test("does not create an issue if Copilot is unavailable for the repository", async () => {
  let requests = 0;
  await assert.rejects(
    () =>
      assignCopilotIssue({
        ownerId,
        sessionId,
        githubSession,
        message: "Добави тест.",
        env,
        executeWrite: async ({ execute }) => execute(),
        fetchImpl: async () => {
          requests += 1;
          return githubResponse({
            repository: { id: "repo-node-id", suggestedActors: { nodes: [] } },
          });
        },
      }),
    (error) => error.code === "COPILOT_AGENT_NOT_AVAILABLE",
  );
  assert.equal(requests, 1);
});

const existingMessage = "Възложи съществуваща задача #968 на Copilot.";
const repoNode = { id: "repo-node-id", nameWithOwner: env.GITHUB_REPOSITORY };
const copilotNode = { id: "agent-node-id", login: "copilot-swe-agent", __typename: "Bot" };
const humanNode = { id: "human-node-id", login: "maintainer" };
function existingIssue(overrides = {}) {
  return {
    id: "issue-node-id",
    title: "Existing issue",
    body: "Existing requirements",
    number: 968,
    state: "OPEN",
    url: `https://github.com/${env.GITHUB_REPOSITORY}/issues/968`,
    repository: repoNode,
    assignees: { nodes: [humanNode], pageInfo: { hasNextPage: false } },
    ...overrides,
  };
}
function existingFixture({ issue = existingIssue(), suggested = [copilotNode], assigned, mutateError } = {}) {
  const calls = [];
  let audits = 0;
  let actualIssue = issue;
  const options = {
    ownerId, sessionId, githubSession, env, message: existingMessage,
    executeWrite: async (input) => {
      audits++;
      assert.equal(input.action, "github.copilot.assignment");
      assert.equal(input.details, "copilot-existing-assignment:#968");
      return input.execute();
    },
    fetchImpl: async (url, opts) => {
      const body = JSON.parse(opts.body);
      calls.push(body);
      assert.equal(url, "https://api.github.com/graphql");
      assert.equal(opts.headers.Authorization, "Bearer github-user-token");
      assert.equal(opts.headers["GraphQL-Features"], "coding_agent_model_selection");
      assert.doesNotMatch(body.query, /createIssue|replaceActorsForAssignable|updateIssue/u);
      if (body.query.includes("query ExistingCopilotIssue")) {
        assert.deepEqual(body.variables, { owner: "radostinvgeorgiev-commits", name: "sunchron-backend", number: 968 });
        return githubResponse({ repository: { ...repoNode, issue: actualIssue, suggestedActors: { nodes: suggested } } });
      }
      assert.match(body.query, /addAssigneesToAssignable\(input:/u);
      assert.deepEqual(body.variables.input, {
        assignableId: "issue-node-id",
        assigneeIds: ["agent-node-id"],
        agentAssignment: {
          targetRepositoryId: "repo-node-id", baseRef: "main",
          customInstructions: "Follow AGENTS.md and .github/copilot-instructions.md. Implement only this issue, run the focused tests, and open a pull request against the requested base branch. Do not merge or deploy.",
          customAgent: "",
        },
      });
      if (mutateError) throw mutateError;
      actualIssue = assigned ?? existingIssue({ assignees: { nodes: [humanNode, copilotNode], pageInfo: { hasNextPage: false } } });
      return githubResponse({ addAssigneesToAssignable: { assignable: actualIssue } });
    },
  };
  return { options, calls, auditCount: () => audits };
}

test("assigns an existing issue via addAssigneesToAssignable, preserves assignees and returns exact provider receipt", async () => {
  const fixture = existingFixture();
  const result = await assignCopilotIssue(fixture.options);
  assert.deepEqual({ ...result }, {
    number: 968,
    id: "issue-node-id",
    title: "Existing issue",
    url: `https://github.com/${env.GITHUB_REPOSITORY}/issues/968`,
    state: "OPEN",
    assigned: true,
    alreadyAssigned: false,
    existing: true,
    assignees: ["maintainer", "copilot-swe-agent"],
  });
  assert.equal(fixture.calls.length, 2);
  assert.equal(fixture.auditCount(), 1);
  assert.match(formatCopilotIssueResult(result), /съществуващия GitHub Issue #968/u);
  assert.match(formatCopilotIssueResult(result), /не доказва/u);

  // The repeated command only reads the actual already-assigned issue.
  const repeated = await assignCopilotIssue(fixture.options);
  assert.equal(repeated.alreadyAssigned, true);
  assert.equal(fixture.auditCount(), 1);
  assert.equal(fixture.calls.length, 3);
  assert.match(formatCopilotIssueResult(repeated), /Няма ново възлагане/u);
});

test("already assigned is read-only even when Copilot is no longer suggested", async () => {
  const fixture = existingFixture({
    issue: existingIssue({ assignees: { nodes: [humanNode, { id: "existing-bot", login: "copilot-swe-agent[bot]" }], pageInfo: { hasNextPage: false } } }),
    suggested: [],
  });
  const result = await assignCopilotIssue(fixture.options);
  assert.equal(result.alreadyAssigned, true);
  assert.equal(fixture.calls.length, 1);
  assert.equal(fixture.auditCount(), 0);

  const sameIdAlias = existingFixture({
    issue: existingIssue({ assignees: { nodes: [humanNode, { id: copilotNode.id, login: "Copilot" }], pageInfo: { hasNextPage: false } } }),
  });
  assert.equal((await assignCopilotIssue(sameIdAlias.options)).alreadyAssigned, true);
  assert.equal(sameIdAlias.calls.length, 1);
  assert.equal(sameIdAlias.auditCount(), 0);
});

test("no mutation for missing issue, PR/foreign issue, closed or partial issue, unavailable Copilot, secret-like issue", async () => {
  for (const [label, fixture, code] of [
    ["PR or nonexistent", existingFixture({ issue: null }), "COPILOT_EXISTING_ISSUE_UNVERIFIED"],
    ["foreign repository", existingFixture({ issue: existingIssue({ repository: { id: "another-repo", nameWithOwner: "other/foreign" } }) }), "COPILOT_EXISTING_ISSUE_UNVERIFIED"],
    ["wrong issue number", existingFixture({ issue: existingIssue({ number: 967 }) }), "COPILOT_EXISTING_ISSUE_UNVERIFIED"],
    ["PR URL", existingFixture({ issue: existingIssue({ url: `https://github.com/${env.GITHUB_REPOSITORY}/pull/968` }) }), "COPILOT_EXISTING_ISSUE_UNVERIFIED"],
    ["closed", existingFixture({ issue: existingIssue({ state: "CLOSED" }) }), "COPILOT_EXISTING_ISSUE_CLOSED"],
    ["incomplete assignees", existingFixture({ issue: existingIssue({ assignees: { nodes: [], pageInfo: { hasNextPage: true } } }) }), "COPILOT_EXISTING_ISSUE_UNVERIFIED"],
    ["no Copilot", existingFixture({ suggested: [] }), "COPILOT_AGENT_NOT_AVAILABLE"],
    ["conflicting canonical login ID", existingFixture({ issue: existingIssue({ assignees: { nodes: [{ id: "different-id", login: "copilot-swe-agent" }], pageInfo: { hasNextPage: false } } }) }), "COPILOT_EXISTING_ASSIGNEE_UNVERIFIED"],
    ["mere Copilot login without verified ID", existingFixture({ issue: existingIssue({ assignees: { nodes: [{ id: "arbitrary-user", login: "Copilot" }], pageInfo: { hasNextPage: false } } }), suggested: [] }), "COPILOT_EXISTING_ASSIGNEE_UNVERIFIED"],
    ["secret in issue body", existingFixture({ issue: existingIssue({ body: "password=not-a-real-password" }) }), "COPILOT_TASK_SECRET_BLOCKED"],
  ]) {
    await assert.rejects(() => assignCopilotIssue(fixture.options), { code }, label);
    assert.equal(fixture.calls.length, 1, label);
    assert.equal(fixture.auditCount(), 0, label);
  }
});

test("uncertain mutation cannot report success or automatically retry or create a new issue", async () => {
  for (const fixture of [
    existingFixture({ mutateError: new Error("transport lost") }),
    existingFixture({ assigned: existingIssue() }),
    existingFixture({ assigned: existingIssue({ id: "different-issue-node-id", assignees: { nodes: [humanNode, copilotNode], pageInfo: { hasNextPage: false } } }) }),
    existingFixture({ assigned: existingIssue({ assignees: { nodes: [copilotNode], pageInfo: { hasNextPage: false } } }) }),
  ]) {
    await assert.rejects(() => assignCopilotIssue(fixture.options), { code: "COPILOT_GITHUB_RESULT_UNCERTAIN" });
    assert.equal(fixture.calls.length, 2);
    assert.equal(fixture.auditCount(), 1);
  }
});

test("ambiguous or unauthorized direct numbered prompts never fall through to createIssue", async () => {
  const fixture = existingFixture();
  for (const message of [
    "Не възлагай задача #968 на Copilot.",
    "Как да възложа задача #968 на Copilot?",
    "„Възложи съществуваща задача #968 на Copilot“",
    "Възложи задача #968 на Copilot? Само за четене.",
    "Възложи задача other/repo#968 на Copilot.",
    "Възложи PR #968 на Copilot.",
    "Възложи задачи #968 и #969 на Copilot.",
    "Дай на пилота задача #968 и #969.",
    "Не давай на пилота задача #968.",
    "Как да дам на пилота задача #968?",
    "Възложи задача #12345678 на Copilot.",
    "Възложи задача #abc на Copilot.",
  ]) {
    await assert.rejects(() => assignCopilotIssue({ ...fixture.options, message }), { code: "COPILOT_EXISTING_ISSUE_AMBIGUOUS" }, message);
  }
  await assert.rejects(() => assignCopilotIssue({ ...fixture.options, message: "Възложи задача #968 на Copilot, password=abc" }), { code: "COPILOT_TASK_SECRET_BLOCKED" });
  await assert.rejects(() => assignCopilotIssue({ ...fixture.options, githubSession: { ...githubSession, login: "intruder" } }), { code: "COPILOT_OWNER_GITHUB_REQUIRED" });
  assert.equal(fixture.calls.length, 0);
  assert.equal(fixture.auditCount(), 0);
});

test("overlapping command for same Issue does not launch a second mutation in this worker", async () => {
  const fixture = existingFixture();
  let unblock;
  const blocked = new Promise((resolve) => (unblock = resolve));
  const pending = assignCopilotIssue({
    ...fixture.options,
    fetchImpl: async (...args) => { await blocked; return fixture.options.fetchImpl(...args); },
  });
  try {
    await assert.rejects(() => assignCopilotIssue(fixture.options), { code: "COPILOT_EXISTING_ASSIGNMENT_IN_PROGRESS" });
    assert.equal(fixture.calls.length, 0);
  } finally {
    unblock();
  }
  assert.equal((await pending).assigned, true);
  assert.equal(fixture.calls.length, 2);
});
