import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OWNER_HTML = `${ROOT}/public/owner.html`;
const OWNER_CSS = `${ROOT}/public/owner.css`;
const OWNER_JS = `${ROOT}/public/owner.js`;

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function textResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return payload;
    },
  };
}

async function settleDom(ticks = 10) {
  for (let index = 0; index < ticks; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function bootOwnerPage(fetchImpl) {
  const [html, script] = await Promise.all([
    readFile(OWNER_HTML, "utf8"),
    readFile(OWNER_JS, "utf8"),
  ]);
  const dom = new JSDOM(html, {
    url: "https://novariumai.com/owner.html",
    runScripts: "outside-only",
  });
  dom.window.fetch = fetchImpl;
  dom.window.Blob = Blob;
  dom.window.URL.createObjectURL = () => "blob:test";
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.eval(script);
  dom.window.document.dispatchEvent(
    new dom.window.Event("DOMContentLoaded", { bubbles: true }),
  );
  await settleDom();
  return dom;
}

test("owner cockpit files exist", () => {
  assert.equal(existsSync(OWNER_HTML), true);
  assert.equal(existsSync(OWNER_CSS), true);
  assert.equal(existsSync(OWNER_JS), true);
});

test("owner cockpit avoids unsafe HTML sinks and direct write methods", async () => {
  const source = await readFile(OWNER_JS, "utf8");

  assert.doesNotMatch(source, /\binnerHTML\b/u);
  assert.doesNotMatch(source, /\bouterHTML\b/u);
  assert.doesNotMatch(source, /\binsertAdjacentHTML\b/u);
  assert.doesNotMatch(source, /\bdocument\.write\b/u);

  assert.doesNotMatch(
    source,
    /method\s*:\s*["'](?:POST|PUT|PATCH|DELETE)["']/u,
  );
  assert.match(source, /fetchJson\(\s*["']\/api\/auth\/session["']/u);
  assert.match(source, /role\s*===\s*OWNER_ROLE/u);
});

test("non-owner session sees 'Само за собственика' and no other data is loaded", async () => {
  const calls = [];
  const dom = await bootOwnerPage(async (url) => {
    calls.push({ url: String(url) });
    if (url === "/api/auth/session") {
      return jsonResponse({
        authenticated: true,
        user: { role: "member", id: "u-1", displayName: "Тестер" },
      });
    }
    return jsonResponse({ error: "unexpected" }, 500);
  });

  assert.ok(calls.length >= 1);
  assert.ok(calls.every((call) => call.url === "/api/auth/session"));
  assert.equal(dom.window.document.getElementById("ownerDenied").hidden, false);
  assert.equal(dom.window.document.getElementById("ownerCockpit").hidden, true);
  assert.match(
    dom.window.document.getElementById("ownerDeniedText").textContent,
    /Само за собственика/u,
  );
});

test("owner flow stays read-only and renders untrusted values as plain text", async () => {
  const calls = [];
  const ownerSession = {
    authenticated: true,
    user: {
      role: "owner",
      id: "owner-1",
      displayName: "Радко",
      authProvider: "github",
    },
  };
  const earlyAccessHtml =
    '<table><tbody><tr><td>owner@example.com</td><td>2026-12-04</td><td>Сайт</td></tr></tbody></table>';
  const contactHtml =
    '<table><tbody><tr><td>04.12.2026 23:00</td><td>ABCD0001</td><td>Обратна връзка</td><td>person@example.com</td><td>&lt;script&gt;bad()&lt;/script&gt;</td></tr></tbody></table>';

  const dom = await bootOwnerPage(async (url, options = {}) => {
    calls.push({ url: String(url), method: options?.method || "GET" });
    const path = String(url);
    if (path === "/api/auth/session") return jsonResponse(ownerSession);
    if (path === "/health")
      return jsonResponse({ status: "ok", commit: '<img src=x onerror=alert(1)>' });
    if (path === "/health/ready")
      return jsonResponse({
        status: "ready",
        checks: {
          memory: { status: "green", backend: "firestore" },
          memoryAcceptance: { status: "works", passedSteps: 3 },
          bridge: { configured: true, responding: true, tools: 56 },
        },
      });
    if (path === "/health/status")
      return jsonResponse({
        status: "ok",
        models: [{ name: "Claude", working: true, state: "working" }],
      });
    if (path === "/health/backups")
      return jsonResponse({
        status: "unverified",
        checks: {
          firestore: {
            errorCode: "FIRESTORE_BACKUP_STATUS_NOT_VISIBLE_TO_RUNTIME",
          },
        },
      });
    if (path === "/api/github/status")
      return jsonResponse({
        connected: true,
        authorized: true,
        login: "radostinvgeorgiev-commits",
      });
    if (path === "/github/status")
      return jsonResponse({
        repository: "radostinvgeorgiev-commits/sunchron-backend",
        defaultBranch: "main",
        url: "https://github.com/radostinvgeorgiev-commits/sunchron-backend",
      });
    if (path === "/github/commits?limit=8")
      return jsonResponse({
        commits: [
          {
            sha: "61e5a842be1ce7b02026c4fd7125b56e46c1e32b",
            shortSha: "61e5a84",
            message: "Rollback (#747)",
          },
        ],
      });
    if (path.startsWith("/api/code-workspace/checks/")) {
      return jsonResponse({
        checks: [{ name: "CodeQL", status: "completed", conclusion: "success" }],
      });
    }
    if (path === "/api/tasks?unfinished=true&limit=12")
      return jsonResponse({ items: [{ title: "Задача", status: "in_progress" }] });
    if (path === "/api/task-runs?limit=8")
      return jsonResponse({
        items: [{ title: "Run", status: "running", nextAction: "Проверка" }],
      });
    if (path === "/api/routines") return jsonResponse({ items: [{ name: "Сутрешна" }] });
    if (path === "/api/reminders") return jsonResponse({ items: [{ title: "Среща" }] });
    if (path === "/api/activity?days=14")
      return jsonResponse({ accounts: { total: 10, signedInLast7Days: 3 } });
    if (path === "/api/tester-auth/status")
      return jsonResponse({ configured: true, registrationEnabled: true });
    if (path === "/admin/early-access") return textResponse(earlyAccessHtml);
    if (path === "/admin/contact") return textResponse(contactHtml);
    return jsonResponse({ error: "not found" }, 404);
  });

  assert.equal(dom.window.document.getElementById("ownerDenied").hidden, true);
  assert.equal(dom.window.document.getElementById("ownerCockpit").hidden, false);
  assert.equal(
    dom.window.document.querySelectorAll("img[onerror]").length,
    0,
    "Untrusted HTML must not become executable DOM",
  );
  assert.match(
    dom.window.document.getElementById("healthContent").textContent,
    /<img src=x onerror=alert\(1\)>/u,
  );

  for (const call of calls) {
    assert.ok(
      call.method === "GET" || call.method === undefined,
      `Unexpected non-read-only request: ${call.method} ${call.url}`,
    );
  }
});
