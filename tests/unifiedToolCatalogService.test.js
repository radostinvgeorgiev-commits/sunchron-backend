import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";

import {
  buildUnifiedToolCatalog,
  GITHUB_CANDIDATE_CATALOG,
  suggestCatalogEntriesForGoal,
} from "../src/services/unifiedToolCatalogService.js";
import { createToolSwitchRouter } from "../src/routes/toolSwitchRouter.js";

test("unified catalog exposes complete metadata and isolates developer skills from members", () => {
  const memberCatalog = buildUnifiedToolCatalog({ role: "member" });
  const ownerCatalog = buildUnifiedToolCatalog({ role: "owner" });

  assert.equal(memberCatalog.role, "member");
  assert.equal(memberCatalog.counts.devSkills, 0);
  assert(memberCatalog.items.every((item) => item.audience === "user"));

  assert.equal(ownerCatalog.role, "owner");
  assert(ownerCatalog.counts.devSkills > 0);
  assert(ownerCatalog.counts.tools > 0);
  assert(ownerCatalog.counts.candidates === GITHUB_CANDIDATE_CATALOG.length);

  for (const item of ownerCatalog.items) {
    assert.equal(typeof item.id, "string");
    assert.equal(typeof item.kind, "string");
    assert.equal(typeof item.name, "string");
    assert.equal(typeof item.description, "string");
    assert.equal(typeof item.version, "string");
    assert.equal(typeof item.license, "string");
    assert(Array.isArray(item.permissions));
    assert(Array.isArray(item.dependencies));
    assert.equal(typeof item.costTier, "string");
    assert.equal(typeof item.status, "string");
    assert("lastCheckedAt" in item);
  }
});

test("GitHub MCP and external tool candidates are never reported as active and always require approval", () => {
  for (const candidate of GITHUB_CANDIDATE_CATALOG) {
    assert.equal(candidate.installed, false);
    assert.equal(candidate.status, "candidate_approval_required");
    assert.equal(candidate.requiresOwnerApproval, true);
    assert.equal(candidate.actionAuthority, "none");
  }
});

test("suggestCatalogEntriesForGoal returns approval-gated candidates for missing capabilities", () => {
  const browserSuggestion = suggestCatalogEntriesForGoal(
    "провери страницата с playwright браузър тест",
    { role: "owner" },
  );
  assert(
    browserSuggestion.suggestedCandidates.some(
      (item) => item.id === "candidate/playwright-mcp" && item.approvalRequired === true,
    ),
  );

  const docSuggestion = suggestCatalogEntriesForGoal(
    "конвертирай pdf и word документ в markdown",
    { role: "member" },
  );
  assert(
    docSuggestion.suggestedCandidates.some(
      (item) => item.id === "candidate/markitdown" && item.actionAuthority === "none",
    ),
  );
  assert(
    !docSuggestion.suggestedCandidates.some(
      (item) => item.id === "candidate/playwright-mcp",
    ),
  );
});

test("toolSwitchRouter serves /catalog and /catalog/suggest with role isolation", async () => {
  const buildApp = (role) => {
    const app = express();
    app.use((req, _res, next) => {
      req.owner = { memoryOwnerId: `owner-${role}`, role };
      next();
    });
    app.use(
      "/api/tools",
      createToolSwitchRouter({
        service: { list: async () => [], set: async () => ({}) },
      }),
    );
    return app;
  };

  const memberRes = await request(buildApp("member")).get("/api/tools/catalog");
  assert.equal(memberRes.status, 200);
  assert.equal(memberRes.body.counts.devSkills, 0);

  const ownerRes = await request(buildApp("owner")).get(
    "/api/tools/catalog/suggest?q=outlook+teams+microsoft",
  );
  assert.equal(ownerRes.status, 200);
  assert(
    ownerRes.body.suggestedCandidates.some(
      (item) => item.id === "candidate/microsoft-365-mcp",
    ),
  );
});
