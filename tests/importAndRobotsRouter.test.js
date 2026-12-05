import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { createImportAndRobotsRouter } from "../src/routes/importAndRobotsRouter.js";
import { _clearRobots } from "../src/services/personalRobotsService.js";
import {
  fetchRobotsState,
  previewArchiveImport,
} from "../public/v2/import-robots.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_PATH = path.join(ROOT, "public", "v2", "import-robots.mjs");

async function startTestApp(ownerId) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (ownerId) req.owner = { memoryOwnerId: ownerId };
    next();
  });
  app.use("/api", createImportAndRobotsRouter());
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

test("import-robots.mjs avoids innerHTML and hardcoded hex colours", () => {
  const src = fs.readFileSync(UI_PATH, "utf8");
  assert.equal(/\binnerHTML\b/.test(src), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(src), false);
});

test("importAndRobotsRouter fails closed (401) without owner session", async () => {
  const { server, baseUrl } = await startTestApp(null);
  try {
    const r1 = await fetch(`${baseUrl}/api/robots`);
    assert.equal(r1.status, 401);
    const r2 = await fetch(`${baseUrl}/api/import/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archive: [] }),
    });
    assert.equal(r2.status, 401);
  } finally {
    server.close();
  }
});

test("import/preview and robots lifecycle work with strict owner isolation", async () => {
  _clearRobots();
  const { server, baseUrl } = await startTestApp("owner-radko");
  try {
    const previewRes = await fetch(`${baseUrl}/api/import/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        archive: [
          {
            title: "Project note",
            current_node: "n1",
            mapping: {
              n1: {
                message: {
                  author: { role: "user" },
                  content: { parts: ["Remember my goal is NovariumAI"] },
                },
              },
            },
          },
        ],
      }),
    });
    assert.equal(previewRes.status, 200);
    const preview = await previewRes.json();
    assert.equal(preview.previewOnly, true);

    const tplRes = await fetch(`${baseUrl}/api/robots/templates`);
    assert.equal(tplRes.status, 200);
    const tplJson = await tplRes.json();
    assert.ok(Array.isArray(tplJson.items) && tplJson.items.length > 0);

    const createRes = await fetch(`${baseUrl}/api/robots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateId: tplJson.items[0].id }),
    });
    assert.equal(createRes.status, 201);
    const { robot } = await createRes.json();
    assert.ok(robot.id);

    const toggleRes = await fetch(`${baseUrl}/api/robots/${robot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(toggleRes.status, 200);
    const toggled = await toggleRes.json();
    assert.equal(toggled.robot.enabled, false);
  } finally {
    server.close();
    _clearRobots();
  }
});

test("UI helpers handle ok and error responses safely", async () => {
  const okState = await fetchRobotsState(async (url) => ({
    ok: true,
    json: async () => ({ items: url.includes("templates") ? [{ id: "morning" }] : [] }),
  }));
  assert.equal(okState.templates.length, 1);

  const errState = await fetchRobotsState(async () => {
    throw new Error("offline");
  });
  assert.equal(errState, null);

  const previewErr = await previewArchiveImport([], async () => ({ ok: false }));
  assert.equal(previewErr, null);
});
