import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { JSDOM } from "jsdom";

// "Търсене" (public/v2/search.mjs) and "Център за доверие" (public/v2/
// trust.mjs): plain helpers, text only (never HTML), and clear answers when
// the server or the network fails. Paths are built from this file's place.
const moduleUrl = (name) =>
  new URL(`../public/v2/${name}.mjs`, import.meta.url);

const dom = new JSDOM(
  `<!doctype html><html data-ui="v2"><body>
    <div id="conversationList">
      <button data-session-id="s-1">Разговор</button>
    </div>
  </body></html>`,
  { url: "https://novariumai.com/" },
);
const { window } = dom;
// A computer: the screens open as panels, so no modal dialog is needed.
window.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.document = window.document;
globalThis.matchMedia = window.matchMedia;
globalThis.AbortController = window.AbortController;

const search = await import(moduleUrl("search").href);
const trust = await import(moduleUrl("trust").href);

function answer(status, body) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });
}

function route(table) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET" });
    const key = `${options.method || "GET"} ${String(url).split("?")[0]}`;
    const reply = table[key];
    if (!reply) throw new TypeError("network down");
    return reply();
  };
  return { calls, fetchImpl };
}

const XSS =
  '<img src=x onerror="globalThis.__pwned=1"><script>globalThis.__pwned=2</script>';

for (const name of ["search", "trust"]) {
  test(`${name}.mjs never writes HTML and uses only the v2 tokens`, () => {
    const source = readFileSync(moduleUrl(name), "utf8");
    assert.doesNotMatch(
      source,
      /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|document\.write/u,
    );
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|\brgba?\(|gradient\(/iu);
    for (const variable of source.match(/var\(--[\w-]+\)/gu) || []) {
      assert.match(variable, /^var\(--v2-/u, `${variable} is not a v2 token`);
    }
    assert.match(source, /export function open\(/u);
    assert.match(source, /from "\.\/sheet\.mjs"/u);
  });
}

test("search exports its helpers and limits the query like the server", () => {
  for (const name of [
    "normalizeQuery",
    "describeResult",
    "missingNote",
    "fetchSearch",
    "open",
  ]) {
    assert.equal(typeof search[name], "function", name);
  }
  assert.equal(search.MAX_QUERY_LENGTH, 200);
  assert.deepEqual(Object.keys(search.SOURCE_LABELS), [
    "memory",
    "conversation",
    "file",
    "task",
  ]);
  assert.equal(search.normalizeQuery("  отпуска  ").query, "отпуска");
  assert.ok(search.normalizeQuery("   ").error);
  assert.ok(search.normalizeQuery("а".repeat(201)).error);
  assert.equal(search.normalizeQuery(null).query, "");
});

test("search results become plain strings; unknown kinds are dropped", () => {
  const row = search.describeResult({
    sourceType: "memory",
    id: "m1",
    title: XSS,
    snippet: "обича планини",
  });
  assert.equal(row.title, XSS.slice(0, 120));
  assert.equal(row.detail, "Памет · обича планини");
  assert.equal(
    search.describeResult({ sourceType: "__proto__", title: "x" }),
    null,
  );
  assert.equal(search.describeResult(null), null);
  assert.equal(
    search.describeResult({ sourceType: "task", title: 5 }).title,
    "(без заглавие)",
  );
  assert.equal(
    search.missingNote(["files", "evil", "tasks"]),
    "Не можах да прегледам файловете, задачите този път.",
  );
  assert.equal(search.missingNote(undefined), "");
});

test("search asks only its own route and explains every failure", async () => {
  const ok = route({
    "GET /api/search": answer(200, {
      results: [
        { sourceType: "file", id: "f1", title: "Договор", snippet: "наем" },
        { sourceType: "bad" },
      ],
      missing: ["memories"],
    }),
  });
  const found = await search.fetchSearch(" наем ", { fetchImpl: ok.fetchImpl });
  assert.equal(found.ok, true);
  assert.equal(found.results.length, 1);
  assert.deepEqual(found.missing, ["memories"]);
  assert.equal(ok.calls[0].url, "/api/search?q=%D0%BD%D0%B0%D0%B5%D0%BC");

  const empty = route({});
  assert.equal(
    (await search.fetchSearch("", { fetchImpl: empty.fetchImpl })).ok,
    false,
  );
  assert.equal(empty.calls.length, 0, "an empty search is not sent");

  const signedOut = await search.fetchSearch("x", {
    fetchImpl: route({
      "GET /api/search": answer(401, { code: "AUTH_REQUIRED" }),
    }).fetchImpl,
  });
  assert.match(signedOut.error, /Влез/u);
  const broken = await search.fetchSearch("x", {
    fetchImpl: route({
      "GET /api/search": async () => ({
        ok: false,
        status: 500,
        json: async () => {
          throw new SyntaxError("not json");
        },
      }),
    }).fetchImpl,
  });
  assert.equal(broken.ok, false);
  assert.match(broken.error, /не успя/u);
  const offline = await search.fetchSearch("x", {
    fetchImpl: route({}).fetchImpl,
  });
  assert.match(offline.error, /Няма връзка/u);
});

test("the search screen shows a hostile title as text, not markup", async () => {
  globalThis.fetch = route({
    "GET /api/search": answer(200, {
      results: [
        { sourceType: "conversation", id: "s-1", title: XSS, snippet: XSS },
      ],
      missing: [],
    }),
  }).fetchImpl;
  const events = [];
  const panel = search.open(
    { dispatch: (name) => events.push(name) },
    "планини",
  );
  const list = panel.querySelector("[data-v2-search-results]");
  for (
    let i = 0;
    i < 20 && !list.querySelector("[data-v2-search-result]");
    i += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const result = list.querySelector('[data-v2-search-result="conversation"]');
  assert.ok(result, "no result row");
  assert.equal(panel.querySelector("img, script"), null);
  assert.ok(result.textContent.includes("<img"));
  assert.equal(globalThis.__pwned, undefined);
});

test("trust exports its helpers and reads counts safely", () => {
  for (const name of [
    "describeOverview",
    "describeAction",
    "formatDate",
    "fetchOverview",
    "fetchActions",
    "undoAction",
    "open",
  ]) {
    assert.equal(typeof trust[name], "function", name);
  }
  const overview = trust.describeOverview({
    counts: { memories: 3, conversations: -1, files: "9", tasks: 2 },
    missing: ["files", "<b>"],
    actions: { export: "javascript:alert(1)", delete: "/api/account/delete" },
  });
  assert.deepEqual(
    overview.rows.map((row) => [row.key, row.value]),
    [
      ["memories", 3],
      ["conversations", 0],
      ["files", 0],
      ["tasks", 2],
    ],
  );
  assert.equal(
    overview.exportPath,
    null,
    "only the account's own copy is linked",
  );
  assert.match(overview.missing, /файловете/u);
  assert.doesNotMatch(overview.missing, /<b>/u);
  assert.equal(
    trust.describeOverview({ actions: { export: "/api/account/export" } })
      .exportPath,
    "/api/account/export",
  );
  assert.equal(trust.formatDate("not a date"), "");
});

test("history entries without a safe id are dropped", () => {
  assert.equal(
    trust.describeAction({ id: "../../account/delete", label: "x" }),
    null,
  );
  assert.equal(trust.describeAction({ id: 7 }), null);
  const entry = trust.describeAction({
    id: "3f2a-9b",
    label: XSS,
    createdAt: "2026-12-05T08:00:00Z",
  });
  assert.equal(entry.label, XSS.slice(0, 200));
  assert.equal(entry.undone, false);
  assert.equal(
    trust.describeAction({
      id: "a1",
      actionType: "memory.write",
      undoneAt: "2026-12-05T09:00:00Z",
    }).undone,
    true,
  );
});

test("undo sends one POST for a checked id and is honest about the result", async () => {
  const ok = route({
    "POST /api/undo/a-1": answer(200, { undone: true, applied: false }),
  });
  const done = await trust.undoAction("a-1", { fetchImpl: ok.fetchImpl });
  assert.deepEqual(done, { ok: true, error: null, applied: false });
  assert.deepEqual(ok.calls, [{ url: "/api/undo/a-1", method: "POST" }]);

  const none = route({});
  assert.equal(
    (await trust.undoAction("../x", { fetchImpl: none.fetchImpl })).ok,
    false,
  );
  assert.equal(none.calls.length, 0, "an unsafe id is never sent");

  const again = await trust.undoAction("a-2", {
    fetchImpl: route({
      "POST /api/undo/a-2": answer(409, { code: "UNDO_ALREADY_DONE" }),
    }).fetchImpl,
  });
  assert.match(again.error, /вече е отменено/u);
  const offline = await trust.fetchActions({ fetchImpl: route({}).fetchImpl });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /Няма връзка/u);
  const signedOut = await trust.fetchOverview({
    fetchImpl: route({ "GET /api/trust-center": answer(401, {}) }).fetchImpl,
  });
  assert.match(signedOut.error, /Влез/u);
});

test("the trust screen asks before undoing and shows hostile labels as text", async () => {
  const api = route({
    "GET /api/trust-center": answer(200, {
      counts: { memories: 2 },
      missing: [],
      actions: { export: "/api/account/export", delete: "/api/account/delete" },
    }),
    "GET /api/undo": answer(200, {
      actions: [{ id: "a-1", label: XSS, createdAt: "2026-12-05T08:00:00Z" }],
    }),
    "POST /api/undo/a-1": answer(200, { undone: true, applied: false }),
  });
  globalThis.fetch = api.fetchImpl;
  const panel = await trust.open();
  assert.equal(
    panel.querySelector('[data-v2-trust-count="memories"] strong').textContent,
    "2",
  );
  assert.equal(
    panel.querySelector("[data-v2-trust-export]").getAttribute("href"),
    "/api/account/export",
  );
  assert.equal(panel.querySelector("img, script"), null);
  assert.equal(globalThis.__pwned, undefined);

  panel.querySelector('[data-v2-undo-ask="a-1"]').click();
  assert.equal(
    api.calls.filter((call) => call.method === "POST").length,
    0,
    "undone without asking",
  );
  panel.querySelector('[data-v2-undo-confirm="no"]').click();
  assert.equal(api.calls.filter((call) => call.method === "POST").length, 0);

  panel.querySelector('[data-v2-undo-ask="a-1"]').click();
  panel.querySelector('[data-v2-undo-confirm="yes"]').click();
  for (
    let i = 0;
    i < 20 && !panel.querySelector("[data-v2-undo-result]");
    i += 1
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(api.calls.filter((call) => call.method === "POST").length, 1);
  assert.match(
    panel.querySelector("[data-v2-undo-result]").textContent,
    /не са променени автоматично/u,
  );
});
