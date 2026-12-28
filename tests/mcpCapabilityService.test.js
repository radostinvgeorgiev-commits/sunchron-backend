import assert from "node:assert/strict";
import test from "node:test";

import {
  createMcpCapabilityHandler,
  MCP_CAPABILITY_TOOLS,
} from "../src/services/mcpCapabilityService.js";
import {
  MCP_AGENT_CHAT_SCOPE,
  MCP_GOOGLE_WRITE_SCOPE,
  MCP_INFRASTRUCTURE_WRITE_SCOPE,
  MCP_MEMORY_WRITE_SCOPE,
} from "../src/services/mcpOAuthService.js";

test("granular MCP capabilities have unique names, strict schemas and exact scopes", () => {
  const names = MCP_CAPABILITY_TOOLS.map((item) => item.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes("send_message"));
  assert.ok(names.includes("read_reply"));
  assert.ok(names.includes("confirm_github_change"));
  assert.ok(names.includes("confirm_google_action"));
  assert.ok(names.includes("confirm_task_status_change"));
  assert.ok(names.includes("prepare_google_cloud_action"));
  assert.ok(names.includes("confirm_google_cloud_action"));
  assert.deepEqual(
    MCP_CAPABILITY_TOOLS.find(
      (item) => item.name === "prepare_google_cloud_action",
    ).inputSchema.properties.operation.enum,
    [
      "grant_project_role",
      "revoke_project_role",
      "update_cloud_run_service_account",
      "run_cloud_build_trigger",
      "use_latest_secret_version",
      "enable_google_sign_in",
      "enable_github_sign_in",
      "enable_google_api",
    ],
  );
  assert.deepEqual(
    MCP_CAPABILITY_TOOLS.find((item) => item.name === "prepare_github_change")
      .inputSchema.properties.operation.enum,
    [
      "create_branch",
      "create_file",
      "update_file",
      "create_pr",
      "merge_pr",
      "close_issue",
    ],
  );
  assert.ok(names.includes("get_google_cloud_project_diagnostics"));
  assert.ok(
    MCP_CAPABILITY_TOOLS.every(
      (item) =>
        item.inputSchema?.type === "object" &&
        item.inputSchema.additionalProperties === false &&
        Array.isArray(item.securitySchemes) &&
        item.securitySchemes.length >= 1,
    ),
  );
  const scopeFor = (name) =>
    MCP_CAPABILITY_TOOLS.find((item) => item.name === name).securitySchemes[0]
      .scopes;
  assert.deepEqual(scopeFor("send_message"), [MCP_AGENT_CHAT_SCOPE]);
  assert.deepEqual(scopeFor("prepare_memory_write"), [MCP_MEMORY_WRITE_SCOPE]);
  assert.deepEqual(scopeFor("confirm_google_action"), [MCP_GOOGLE_WRITE_SCOPE]);
  assert.deepEqual(scopeFor("confirm_google_cloud_action"), [
    MCP_INFRASTRUCTURE_WRITE_SCOPE,
  ]);
  assert.equal(
    MCP_CAPABILITY_TOOLS.find((item) => item.name === "confirm_google_action")
      .annotations.destructiveHint,
    true,
  );
});

test("Google Cloud MCP write path preserves the prepare-confirm boundary", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async (event) => calls.push(["audit", event]),
    dependencies: {
      prepareGoogleCloudAction: async (input) => {
        calls.push(["prepare", input]);
        return {
          confirmationId: "cloud-confirmation-1",
          expiresAt: Date.now() + 60_000,
          operation: input.operation,
        };
      },
      confirmGoogleCloudAction: async (input) => {
        calls.push(["confirm", input]);
        return { changed: true };
      },
    },
  });

  const prepared = await handler(
    "prepare_google_cloud_action",
    {
      operation: "grant_project_role",
      input: {
        principal: "serviceAccount:novarium-admin@example.com",
        role: "roles/owner",
      },
    },
    { ownerId: "verified-owner" },
  );
  assert.equal(
    prepared.result.structuredContent.confirmationId,
    "cloud-confirmation-1",
  );
  assert.equal(calls[0][1].ownerId, "verified-owner");

  const confirmed = await handler(
    "confirm_google_cloud_action",
    { confirmationId: "cloud-confirmation-1" },
    { ownerId: "verified-owner" },
  );
  assert.equal(confirmed.result.structuredContent.changed, true);
  assert.equal(calls[2][1].ownerId, "verified-owner");
  assert.equal(calls.at(-1)[1].action, "infrastructure.write");
});

test("Google Cloud project diagnostics is read-only and uses the verified owner", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async (event) => calls.push(["audit", event]),
    dependencies: {
      getGoogleCloudProjectDiagnostics: async () => ({
        status: "pass",
        checks: { publicHealth: { status: "pass" } },
        safety: {
          readOnly: true,
          secretsDisplayed: false,
          arbitraryCommands: false,
        },
      }),
    },
  });
  const result = await handler(
    "get_google_cloud_project_diagnostics",
    {},
    { ownerId: "verified-owner", identity: { role: "owner" } },
  );
  assert.equal(result.result.structuredContent.status, "pass");
  assert.equal(calls.at(-1)[1].action, "infrastructure.read");
  assert.equal(calls.at(-1)[1].decision, "allow");
});

test("owner project tools reject members, testers and missing identity before resolving owner credentials or adapters", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async () => calls.push("audit"),
    resolveLatestGitHubSession: async () => { calls.push("owner-session"); return null; },
    dependencies: {
      getGitHubOverview: async () => { calls.push("overview"); return {}; },
      getGitHubFile: async () => { calls.push("file"); return {}; },
      getGoogleCloudProjectDiagnostics: async () => { calls.push("diagnostics"); return {}; },
      runSelfTest: async () => { calls.push("self-test"); return {}; },
    },
  });
  for (const role of ["member", "tester", "anonymous", undefined]) {
    const context = { ownerId: "caller-fixture", ...(role ? { identity: { role } } : {}) };
    for (const name of ["get_github_overview", "get_github_file", "get_google_cloud_project_diagnostics", "run_novarium_self_test"]) {
      await assert.rejects(() => handler(name, name === "get_github_file" ? { path: "README.md" } : {}, context),
        error => error.code === -32602 && /само за собственика/u.test(error.message));
    }
  }
  assert.deepEqual(calls, []);
});

test("owner self-test still invokes exactly one adapter and returns its report", async () => {
  let runs = 0;
  const report = { passed: 1, failed: 0, skipped: 0, checks: [{ name: "fixture", status: "pass", detail: "stub", ms: 1 }], notCovered: [] };
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    dependencies: { runSelfTest: async () => { runs++; return report; } },
  });
  const result = await handler("run_novarium_self_test", {}, { ownerId: "owner-fixture", identity: { role: "owner" } });
  assert.equal(result.handled, true);
  assert.deepEqual(result.result.structuredContent, report);
  assert.equal(runs, 1);
});

test("send_message injects the verified owner and preserves the safe chat boundary", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async (event) => calls.push(["audit", event]),
    dependencies: {
      sendAgentMessage: async (input) => {
        calls.push(["send", input]);
        return {
          sessionId: "mcp-thread-1",
          response: "Проверен отговор",
          externalActionsExecuted: false,
        };
      },
    },
  });
  const call = await handler(
    "send_message",
    { message: "Провери паметта", projectId: "project-1" },
    {
      ownerId: "verified-owner",
      identity: { role: "owner", displayName: "Радко" },
    },
  );

  assert.equal(call.handled, true);
  assert.equal(call.result.structuredContent.sessionId, "mcp-thread-1");
  assert.equal(calls[0][1].ownerId, "verified-owner");
  assert.equal(calls[0][1].sessionId, undefined);
  assert.equal(calls[1][1].action, "agent.chat");
});

test("task drafts and memory updates cannot substitute the verified owner", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    dependencies: {
      createTaskDraft: async (input) => {
        calls.push(["task", input]);
        return { id: "task-1", title: input.title, status: "draft" };
      },
      prepareMemoryWrite: async (input) => {
        calls.push(["memory", input]);
        return {
          confirmationId: "confirmation-1",
          expiresAt: Date.now() + 60_000,
          items: input.items,
        };
      },
    },
  });

  await handler(
    "create_task_draft",
    { title: "Задача", ownerId: "attacker" },
    { ownerId: "verified-owner" },
  );
  await handler(
    "prepare_memory_write",
    {
      fact: "Точен факт",
      scope: "project",
      memoryId: "memory-old",
      ownerId: "attacker",
    },
    { ownerId: "verified-owner" },
  );

  assert.equal(calls[0][1].ownerId, "verified-owner");
  assert.equal(calls[1][1].ownerId, "verified-owner");
  assert.equal(calls[1][1].replaceId, "memory-old");
  assert.equal(calls[1][1].sessionId, "verified-owner");
});

test("Google capabilities fail closed when no authorized owner session exists", async () => {
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    resolveLatestGoogleSession: async () => null,
  });
  await assert.rejects(
    () =>
      handler(
        "search_gmail",
        { query: "from:client@example.com" },
        { ownerId: "verified-owner" },
      ),
    (error) => error.code === "NOT_CONNECTED" && error.status === 401,
  );
});

test("GitHub MCP read capabilities use the active owner OAuth session", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    resolveLatestGitHubSession: async () => ({
      accessToken: "mcp-oauth-token",
      login: "radostinvgeorgiev-commits",
    }),
    dependencies: {
      getGitHubOverview: async (input) => {
        calls.push(["overview", input]);
        return { summary: { private: true } };
      },
      getGitHubFile: async (...args) => {
        calls.push(["file", args]);
        return { path: args[0], content: "safe" };
      },
    },
  });

  const overview = await handler(
    "get_github_overview",
    { limit: 5 },
    { ownerId: "verified-owner", identity: { role: "owner" } },
  );
  const file = await handler(
    "get_github_file",
    { path: "README.md", ref: "main" },
    { ownerId: "verified-owner", identity: { role: "owner" } },
  );

  assert.equal(calls[0][1].accessToken, "mcp-oauth-token");
  assert.equal(calls[1][1][3].accessToken, "mcp-oauth-token");
  assert.equal(overview.result.structuredContent.summary.private, true);
  assert.equal(file.result.structuredContent.path, "README.md");
  assert.doesNotMatch(
    JSON.stringify(overview.result.structuredContent),
    /mcp-oauth-token/u,
  );
  assert.doesNotMatch(
    JSON.stringify(file.result.structuredContent),
    /mcp-oauth-token/u,
  );
});

test("unsupported names are left to the legacy MCP handler", async () => {
  const handler = createMcpCapabilityHandler({ audit: async () => {} });
  assert.deepEqual(
    await handler("legacy_tool", {}, { ownerId: "verified-owner" }),
    { handled: false, result: null },
  );
});

test("avatar profile: read shows empty fields, update writes only the given ones", async () => {
  const saved = new Map();
  const avatarProfileService = {
    read: async (ownerId) => ({ about: "", style: "", goals: "", habits: "", limits: "", ...(saved.get(ownerId) || {}) }),
    save: async (ownerId, value) => {
      saved.set(ownerId, value);
      return { ...value };
    },
  };
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    dependencies: { avatarProfileService },
  });
  const empty = await handler("get_avatar_profile", {}, { ownerId: "verified-owner" });
  assert.equal(empty.result.structuredContent.empty.length, 5);
  saved.set("verified-owner", { limits: "Без Telegram." });
  const updated = await handler(
    "update_avatar_profile",
    { about: "Радко от Варна." },
    { ownerId: "verified-owner" },
  );
  assert.equal(updated.result.structuredContent.profile.about, "Радко от Варна.");
  assert.equal(updated.result.structuredContent.profile.limits, "Без Telegram.");
  assert.equal(updated.result.structuredContent.previous.about, "");
  assert.equal(saved.has("someone-else"), false);
  await assert.rejects(handler("update_avatar_profile", {}, { ownerId: "verified-owner" }));
  const scopeFor = (name) =>
    MCP_CAPABILITY_TOOLS.find((item) => item.name === name).securitySchemes[0].scopes;
  assert.deepEqual(scopeFor("update_avatar_profile"), [MCP_MEMORY_WRITE_SCOPE]);
});

test("list_action_history stays owner-scoped and redacts sensitive fields", async () => {
  const calls = [];
  const handler = createMcpCapabilityHandler({
    audit: async () => {},
    readAudit: async (limit, ownerId) => {
      calls.push({ limit, ownerId });
      return [
        {
          timestamp: "2026-12-01T10:00:00.000Z",
          ownerId: "owner-a",
          action: "mail.read",
          outcome: "succeeded",
          resource:
            "https://novariumai.com/api/google/connect?email=owner-a@example.com",
          details:
            "access_token=ya29.super-secret-token owner=owner-a@example.com",
        },
        {
          timestamp: "2026-12-01T10:01:00.000Z",
          ownerId: "owner-b",
          action: "mail.read",
          outcome: "succeeded",
          resource: "/api/google/connect?email=owner-b@example.com",
          details: "access_token=owner-b-secret",
        },
      ];
    },
  });

  const response = await handler(
    "list_action_history",
    { limit: 10 },
    { ownerId: "owner-a" },
  );
  const items = response.result.structuredContent.items;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].ownerId, "owner-a");
  assert.equal(items.length, 1);
  assert.equal(items[0].resource, "https://novariumai.com/api/google/connect");
  assert.match(items[0].details, /\[redacted\]/u);
  assert.doesNotMatch(JSON.stringify(items), /owner-b@example\.com|ya29\.|owner-b-secret/u);
});
