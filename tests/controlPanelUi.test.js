import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function readPublic(name) {
  return readFileSync(resolve("public", name), "utf8");
}

test("control panel page renders connector controls and API console", () => {
  const html = readPublic("panel.html");
  assert.match(html, /NovariumAI · Control Panel/u);
  assert.match(html, /id="googleConnectBtn"/u);
  assert.match(html, /id="githubConnectBtn"/u);
  assert.match(html, /id="requestForm"/u);
  // The panel has its own look and script, so the site's stay as they are.
  assert.match(html, /href="\/panel\.css"/u);
  assert.match(html, /src="\/panel\.js"/u);
});

test("control panel script defines backend endpoint buttons", () => {
  const app = readPublic("panel.js");
  assert.match(app, /"Система и диагностика"/u);
  assert.match(app, /\/api\/google\/status/u);
  assert.match(app, /\/api\/github\/status/u);
  assert.match(app, /\/chat\/chat/u);
  assert.match(app, /\/api\/connections\/revoke/u);
});

test("the panel lives at /panel; the home page and Поверителност stay the site's", async () => {
  process.env.NODE_ENV = "test";
  const { default: request } = await import("supertest");
  const { default: app } = await import("../server.js");
  const panel = await request(app).get("/panel").set("Host", "novariumai.com").expect(200);
  assert.match(panel.text, /NovariumAI · Control Panel/u);
  const home = await request(app).get("/").set("Host", "novariumai.com").expect(200);
  assert.doesNotMatch(home.text, /Control Panel/u);
  // Google's reviewers read the whole privacy policy, not a short stand-in.
  const privacy = await request(app).get("/privacy").set("Host", "novariumai.com").expect(200);
  assert.ok(privacy.text.length > 20_000, String(privacy.text.length));
  assert.doesNotMatch(privacy.text, /За пълна правна версия допълни/u);
});

// The panel (public/panel.js) in jsdom. fetch answers at once with "{}",
// except a request that hold(url) matches, which waits for its release().
// confirm answers with `yes`.
async function openPanel(t, { yes = true, hold = () => false } = {}) {
  const { JSDOM } = await import("jsdom");
  const { window } = new JSDOM(readPublic("panel.html"), {
    runScripts: "outside-only",
    url: "https://novariumai.com/panel",
  });
  t.after(() => window.close());
  const sent = [];
  const asked = [];
  const held = [];
  const answer = () => ({ ok: true, status: 200, statusText: "OK", text: async () => "{}" });
  window.fetch = (url, init = {}) => {
    sent.push({ url: String(url), method: init.method || "GET", body: init.body });
    if (!hold(String(url))) return Promise.resolve(answer());
    return new Promise((resolve) => held.push(() => resolve(answer())));
  };
  window.confirm = (question) => {
    asked.push(question);
    return yes;
  };
  window.eval(readPublic("panel.js"));
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await settle();
  sent.length = 0;
  return { window, sent, asked, settle, release: () => held.splice(0).forEach((go) => go()) };
}

// The sign-in and connect buttons go on at once, as the site's own do.
const NAVIGATES = /\/(?:auth\/(?:google|github)\/start|(?:google|github)\/connect)$/u;

test("a backend button only loads its request; „Изпълни“ sends it, and a change asks first", async (t) => {
  const panel = await openPanel(t, { yes: false });
  const doc = panel.window.document;
  const buttons = [...doc.querySelectorAll(".endpoint-button")];
  assert.ok(buttons.length > 50, String(buttons.length));
  for (const button of buttons) {
    const method = button.querySelector(".endpoint-method").textContent;
    const path = button.textContent.slice(method.length);
    if (NAVIGATES.test(path)) continue;
    button.click();
    await panel.settle();
    assert.equal(doc.getElementById("requestMethod").value, method, path);
    assert.equal(doc.getElementById("requestPath").value, path, path);
  }
  assert.deepEqual(panel.sent, [], "no click sends a request");
  assert.deepEqual(panel.asked, []);

  const todo = buttons.find((button) => button.textContent === "POST/api/todos");
  todo.click();
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.deepEqual(panel.asked, ["Да изпратя ли POST /api/todos? Заявката може да промени твои данни или да ползва платен AI."]);
  assert.deepEqual(panel.sent, [], "no means nothing is sent");
  assert.match(doc.getElementById("responseOutput").textContent, /NOT_SENT/u);

  panel.window.confirm = () => true;
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.deepEqual(panel.sent.map(({ method, url }) => `${method} ${url}`), ["POST /api/todos"]);

  // A read needs no question.
  panel.sent.length = 0;
  buttons.find((button) => button.textContent === "GET/api/todos").click();
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.deepEqual(panel.sent.map(({ method, url }) => `${method} ${url}`), ["GET /api/todos"]);
});

test("the panel offers no request that would erase the library or the avatar profile", () => {
  const app = readPublic("panel.js");
  assert.doesNotMatch(app, /method: "PUT", path: "\/api\/library"/u);
  assert.doesNotMatch(app, /method: "PUT", path: "\/api\/avatar-profile"/u);
});

test("Disconnect asks the site's question and reads the card only after the server answered", async (t) => {
  const panel = await openPanel(t, { hold: (url) => url === "/api/google/disconnect" });
  const doc = panel.window.document;
  doc.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  assert.deepEqual(panel.asked, [
    "Да спра ли достъпа на NovariumAI до Google? Това спира Google на всички твои устройства. После пощата и Drive се разрешават отново.",
  ]);
  assert.deepEqual(panel.sent.map(({ method, url }) => `${method} ${url}`), ["POST /api/google/disconnect"]);
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.sent.map(({ method, url }) => `${method} ${url}`), [
    "POST /api/google/disconnect",
    "GET /api/google/status",
  ]);

  const kept = await openPanel(t, { yes: false });
  kept.window.document.getElementById("githubDisconnectBtn").click();
  kept.window.document.getElementById("grantIdInput").value = "grant-1";
  kept.window.document.getElementById("revokeConnectionBtn").click();
  await kept.settle();
  assert.deepEqual(kept.asked, [
    "Да спра ли достъпа на NovariumAI до GitHub?",
    "Да прекъсна ли тази връзка? AI асистентът вече няма да вижда паметта ти.",
  ]);
  assert.deepEqual(kept.sent, [], "no means the connection stays");
});

// Express's own router decides whether a method and path have a route,
// without running any handler.
function hasRoute(stack, method, path) {
  for (const layer of stack) {
    if (!layer.match(path)) continue;
    if (layer.route) {
      if (layer.route._handlesMethod(method)) return true;
      continue;
    }
    if (Array.isArray(layer.handle?.stack)) {
      const rest = path.slice((layer.path || "").length) || "/";
      if (hasRoute(layer.handle.stack, method, rest.startsWith("/") ? rest : `/${rest}`)) return true;
    }
  }
  return false;
}

test("every request on the panel has a route on the server", async (t) => {
  process.env.NODE_ENV = "test";
  const { default: app } = await import("../server.js");
  const panel = await openPanel(t);
  const doc = panel.window.document;
  const requests = [
    ...[...doc.querySelectorAll(".endpoint-button")].map((button) => {
      const method = button.querySelector(".endpoint-method").textContent;
      return { method, path: button.textContent.slice(method.length) };
    }),
    ...[...doc.querySelectorAll(".api-action")].map((button) => ({ method: button.dataset.method, path: button.dataset.path })),
  ];
  const missing = requests
    .filter(({ method, path }) => !hasRoute(app.router.stack, method, path.split("?")[0].replace(/\{[^}]+\}/gu, "x1")))
    .map(({ method, path }) => `${method} ${path}`);
  assert.deepEqual(missing, []);
});
