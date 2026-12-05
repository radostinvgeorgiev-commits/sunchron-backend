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
  // Not kept by the browser, as the site's own pages are not.
  assert.match(panel.headers["cache-control"], /no-store/u);
  const home = await request(app).get("/").set("Host", "novariumai.com").expect(200);
  assert.doesNotMatch(home.text, /Control Panel/u);
  // Google's reviewers read the whole privacy policy, not a short stand-in.
  const privacy = await request(app).get("/privacy").set("Host", "novariumai.com").expect(200);
  assert.ok(privacy.text.length > 20_000, String(privacy.text.length));
  assert.doesNotMatch(privacy.text, /За пълна правна версия допълни/u);
});

// The panel (public/panel.js) in jsdom. fetch answers at once with "{}",
// or with what respond(url, window) gives, except a request that hold(url)
// matches, which waits for its release(). confirm answers with `yes`.
// jsdom cannot leave a page: each try to is counted in `left`. An error
// inside a click or another handler of the panel fails the test (jsdom
// itself only reports it).
async function openPanel(t, { yes = true, hold = () => false, respond = () => null } = {}) {
  const { JSDOM, VirtualConsole } = await import("jsdom");
  const left = [];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.forwardTo(console, { jsdomErrors: "none" });
  virtualConsole.on("jsdomError", (error) => {
    if (/navigation to another Document/u.test(error.message)) left.push(error.message);
    else errors.push(error.message);
  });
  const { window } = new JSDOM(readPublic("panel.html"), {
    runScripts: "outside-only",
    url: "https://novariumai.com/panel",
    virtualConsole,
  });
  t.after(() => {
    window.close();
    assert.deepEqual(errors, [], "no error inside the panel");
  });
  const sent = [];
  const asked = [];
  const held = [];
  const answer = (url) =>
    respond(url, window) || { ok: true, status: 200, statusText: "OK", text: async () => "{}" };
  window.fetch = (url, init = {}) => {
    sent.push({ url: String(url), method: init.method || "GET", body: init.body });
    if (!hold(String(url))) return Promise.resolve(answer(String(url)));
    return new Promise((resolve) => held.push(() => resolve(answer(String(url)))));
  };
  window.confirm = (question) => {
    asked.push(question);
    return yes;
  };
  window.eval(readPublic("panel.js"));
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await settle();
  sent.length = 0;
  const doc = window.document;
  return {
    window,
    sent,
    asked,
    left,
    settle,
    release: () => held.splice(0).forEach((go) => go()),
    requests: () => sent.map(({ method, url }) => `${method} ${url}`),
    output: () => doc.getElementById("responseOutput").textContent,
    link: () => doc.querySelector("#responseOutput a"),
    // Types a request into the console and presses „Изпълни“.
    run: async (method, path, body = "") => {
      doc.getElementById("requestMethod").value = method;
      doc.getElementById("requestPath").value = path;
      doc.getElementById("requestBody").value = body;
      doc.getElementById("requestForm").requestSubmit();
      await settle();
      await settle();
    },
    // The panel is seen again after another tab or app was in front, or
    // Back brings it from the browser's memory.
    seen: async ({ back = false } = {}) => {
      if (back) {
        window.dispatchEvent(new window.PageTransitionEvent("pageshow", { persisted: true }));
      } else {
        Object.defineProperty(doc, "visibilityState", { value: "visible", configurable: true });
        doc.dispatchEvent(new window.Event("visibilitychange"));
      }
      await settle();
      await settle();
    },
    // Whether the browser would ask before the page is left another way.
    asksBeforeUnload: () => {
      const event = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

// Who is signed in, as GET /api/auth/session answers.
function sessionAnswer(id) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify({ authenticated: Boolean(id), user: id ? { id } : null }),
  };
}

// Answer headers as fetch gives them.
function headersOf(values) {
  const lower = Object.fromEntries(Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]));
  return { get: (name) => lower[name.toLowerCase()] ?? null };
}

// A made video and a person's data copy, as the server answers them.
function videoAnswer(window) {
  const blob = new window.Blob(["\u0000\u0000\u0000 ftypisom"], { type: "video/mp4" });
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: headersOf({ "Content-Type": "video/mp4" }),
    blob: async () => blob,
    text: async () => assert.fail("a video is not read as text"),
  };
}

function dataCopyAnswer(window) {
  const blob = new window.Blob(['{"memories":[]}'], { type: "application/json" });
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: headersOf({
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="novarium-data-2026-12-04.json"',
    }),
    blob: async () => blob,
  };
}

const GENERIC = (method, path) =>
  `Да изпратя ли ${method} ${path}? Заявката може да промени твои данни или да ползва платен AI.`;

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
  panel.asked.length = 0;
  panel.window.confirm = (question) => {
    panel.asked.push(question);
    return true;
  };
  buttons.find((button) => button.textContent === "GET/api/todos").click();
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.deepEqual(panel.sent.map(({ method, url }) => `${method} ${url}`), ["GET /api/todos"]);
  assert.deepEqual(panel.asked, [], "a read asks nothing");
});

test("PUT, PATCH, DELETE and POST typed into the console each ask once; no sends nothing", async (t) => {
  const changes = [
    ["PUT", "/api/ai-spend/limit", '{ "limitUsd": 7 }'],
    ["PATCH", "/api/todos/x1", '{ "done": true }'],
    ["DELETE", "/api/todos/x1", ""],
    ["POST", "/api/todos", '{ "text": "Нова" }'],
  ];
  const kept = await openPanel(t, { yes: false });
  for (const [method, path, body] of changes) await kept.run(method, path, body);
  assert.deepEqual(kept.asked, changes.map(([method, path]) => GENERIC(method, path)));
  assert.deepEqual(kept.sent, [], "no means nothing is sent");
  assert.match(kept.output(), /NOT_SENT/u);

  const sent = await openPanel(t);
  for (const [method, path, body] of changes) await sent.run(method, path, body);
  assert.equal(sent.asked.length, changes.length);
  assert.deepEqual(sent.requests(), changes.map(([method, path]) => `${method} ${path}`));
});

test("a click keeps the page where it is and opens no keyboard", async (t) => {
  const panel = await openPanel(t);
  const doc = panel.window.document;
  const focused = [];
  doc.getElementById("runBtn").focus = (options) => focused.push(["run", options?.preventScroll]);
  // A text field in focus opens the keyboard on a phone.
  for (const id of ["requestPath", "requestBody", "requestMethod"]) {
    doc.getElementById(id).focus = () => focused.push([id]);
  }
  doc.querySelector(".endpoint-button").click();
  assert.deepEqual(focused, [["run", true]]);
});

test("the panel offers no request that would erase or use up the person's own things", async (t) => {
  const panel = await openPanel(t);
  const offered = [...panel.window.document.querySelectorAll(".endpoint-button")].map((button) => {
    const method = button.querySelector(".endpoint-method").textContent;
    const path = button.textContent.slice(method.length);
    return `${method.toUpperCase()} ${path.toLowerCase().replace(/\/+$/u, "")}`;
  });
  assert.ok(offered.includes("GET /api/quiz/today"), "the buttons are read");
  // PUT replaces the whole library or avatar profile; an empty answer would
  // use up the day's quiz; a run without steps waits forever and cannot be
  // deleted.
  for (const gone of ["PUT /api/library", "PUT /api/avatar-profile", "POST /api/quiz/submit", "POST /api/task-runs"]) {
    assert.ok(!offered.includes(gone), gone);
  }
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

test("GitHub Disconnect and Revoke wait for the answer with their button off, then read the card", async (t) => {
  const panel = await openPanel(t, {
    hold: (url) => ["/api/github/disconnect", "/api/connections/revoke"].includes(url),
  });
  const doc = panel.window.document;
  const runBtn = doc.getElementById("runBtn");
  const github = doc.getElementById("githubDisconnectBtn");
  github.click();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["POST /api/github/disconnect"]);
  assert.equal(github.disabled, true, "no second Disconnect while the first runs");
  assert.equal(runBtn.disabled, true);
  assert.match(panel.output(), /SENDING/u);
  panel.release();
  await panel.settle();
  await panel.settle();
  // A disconnect can sign the person out: who is signed in is read again.
  assert.deepEqual(panel.requests(), ["POST /api/github/disconnect", "GET /api/auth/session", "GET /api/github/status"]);
  assert.equal(github.disabled, false);
  assert.equal(runBtn.disabled, false);

  panel.sent.length = 0;
  const revoke = doc.getElementById("revokeConnectionBtn");
  doc.getElementById("grantIdInput").value = "grant-1";
  revoke.click();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["POST /api/connections/revoke"]);
  assert.deepEqual(JSON.parse(panel.sent[0].body), { grantId: "grant-1" });
  assert.equal(revoke.disabled, true);
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["POST /api/connections/revoke", "GET /api/connections"]);
  assert.equal(revoke.disabled, false);
});

test("Revoke without a grantId asks nothing and sends nothing", async (t) => {
  const panel = await openPanel(t);
  const doc = panel.window.document;
  doc.getElementById("grantIdInput").value = "   ";
  doc.getElementById("revokeConnectionBtn").click();
  await panel.settle();
  assert.deepEqual(panel.asked, []);
  assert.deepEqual(panel.sent, []);
  assert.match(panel.output(), /CLIENT_ERROR[\s\S]*Впиши grantId/u);
});

test("a stop sent from the console asks the site's question and reads its card", async (t) => {
  const google =
    "Да спра ли достъпа на NovariumAI до Google? Това спира Google на всички твои устройства. После пощата и Drive се разрешават отново.";
  // Each of these reaches the server's Google Disconnect, as the browser
  // sends it.
  for (const path of [
    "/API/Google/Disconnect/",
    "api/google/disconnect",
    "https://novariumai.com/api/google/disconnect",
    "/api/google/./disconnect",
  ]) {
    const panel = await openPanel(t);
    await panel.run("POST", path, "{}");
    assert.deepEqual(panel.asked, [google], path);
    assert.deepEqual(panel.requests(), [`POST ${path}`, "GET /api/google/status"], path);
  }
  const github = await openPanel(t);
  await github.run("POST", "https://novariumai.com/API/GitHub/Disconnect", "{}");
  assert.deepEqual(github.asked, ["Да спра ли достъпа на NovariumAI до GitHub?"]);
  assert.deepEqual(github.requests().slice(1), ["GET /api/auth/session", "GET /api/github/status"]);

  // Two slashes at the end are no route of the server, and another site's
  // address is not this server: the plain question, and no card is read.
  for (const path of ["/api/google/disconnect//", "https://example.com/api/google/disconnect"]) {
    const panel = await openPanel(t);
    await panel.run("POST", path, "{}");
    assert.deepEqual(panel.asked, [GENERIC("POST", path)], path);
    assert.deepEqual(panel.requests(), [`POST ${path}`], path);
  }
});

test("„Изпълни“ stays off while any request is on its way", async (t) => {
  const panel = await openPanel(t, { hold: (url) => url === "/api/todos" });
  const doc = panel.window.document;
  const runBtn = doc.getElementById("runBtn");
  const quick = doc.querySelector('.api-action[data-path="/health/status"]');
  await panel.run("GET", "/api/todos");
  assert.equal(runBtn.disabled, true);
  // A quick check, or Enter in the form, sends nothing while one runs.
  assert.equal(quick.disabled, true);
  quick.click();
  quick.click();
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["GET /api/todos"]);
  doc.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["GET /api/todos", "POST /api/google/disconnect", "GET /api/google/status"]);
  assert.equal(runBtn.disabled, true, "the first request still runs");
  // GitHub Disconnect can sign the person out, so it waits too: no answer
  // comes after a sign-out sent from the panel.
  const github = doc.getElementById("githubDisconnectBtn");
  assert.equal(github.disabled, true);
  github.click();
  await panel.settle();
  assert.equal(panel.requests().length, 3);
  panel.release();
  await panel.settle();
  assert.equal(runBtn.disabled, false);
  assert.equal(quick.disabled, false);
  assert.equal(github.disabled, false);
  quick.click();
  await panel.settle();
  assert.deepEqual(panel.requests().slice(3), ["GET /health/status"]);
});

test("a file answer is offered as a file to save; a redirect says where it led", async (t) => {
  const made = [];
  const freed = [];
  // A real Word file starts with a zip header and goes on in bytes that are
  // no text.
  const docxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x08, 0x08, 0xff, 0xfe, 0x00, 0x9c, 0xc3, 0x28]);
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/videos") return videoAnswer(window);
      if (url === "/api/books/b1/export?format=docx") {
        const type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        const blob = new window.Blob([docxBytes], { type });
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          headers: headersOf({
            "Content-Type": type,
            "Content-Disposition": `attachment; filename="book.docx"; filename*=UTF-8''${encodeURIComponent("Моята книга.docx")}`,
          }),
          blob: async () => blob,
          text: async () => assert.fail("a Word file is not read as text"),
        };
      }
      if (url === "/api/account/export") return dataCopyAnswer(window);
      if (url === "/api/early-access") {
        // The address a browser reports after a redirect has no #part.
        return {
          ok: true,
          status: 200,
          statusText: "OK",
          redirected: true,
          url: "https://novariumai.com/plans?request=invalid",
          headers: headersOf({ "Content-Type": "text/html; charset=utf-8" }),
          text: async () => "<!doctype html><title>Планове</title>",
        };
      }
      return null;
    },
  });
  panel.window.URL.createObjectURL = (blob) => {
    made.push(blob);
    return `blob:https://novariumai.com/${made.length}`;
  };
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  const doc = panel.window.document;
  const link = () => doc.querySelector("#responseOutput a");

  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  assert.match(panel.output(), /200 OK[\s\S]*Файл \(video\/mp4, 12 байта\)/u);
  // The kept file says which request made it and when.
  assert.match(panel.output(), /Последният файл \(POST \/api\/videos, \d{4}-\d\d-\d\dT[\d:.]+Z\): Свали novarium-file\.mp4$/u);
  assert.equal(link().getAttribute("download"), "novarium-file.mp4");
  assert.equal(link().getAttribute("href"), "blob:https://novariumai.com/1");

  // A paid video stays to be saved after clicks that send nothing, a „no“
  // and other answers.
  [...doc.querySelectorAll(".endpoint-button")].find((button) => button.textContent === "GET/api/media").click();
  assert.match(panel.output(), /LOADED/u);
  assert.equal(link().getAttribute("href"), "blob:https://novariumai.com/1");
  panel.window.confirm = () => false;
  doc.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  assert.match(panel.output(), /NOT_SENT/u);
  panel.window.confirm = () => true;
  await panel.run("GET", "/api/todos");
  assert.equal(link().getAttribute("href"), "blob:https://novariumai.com/1");
  assert.deepEqual(freed, [], "the video's link is kept");

  await panel.run("GET", "/api/books/b1/export?format=docx");
  const docxNote =
    "Файл (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 14 байта). Свали го с връзката отдолу.";
  assert.ok(panel.output().includes(docxNote), panel.output());
  assert.doesNotMatch(panel.output(), /PK|\uFFFD/u, "the Word file is not printed as text");
  assert.equal(link().getAttribute("download"), "Моята книга.docx");
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"], "the old file link is freed");

  await panel.run("GET", "/api/account/export");
  assert.match(panel.output(), /"memories": \[\]/u, "a data copy is also shown");
  assert.equal(link().getAttribute("download"), "novarium-data-2026-12-04.json");

  await panel.run("POST", "/api/early-access", '{ "email": "", "consent": "" }');
  assert.match(panel.output(), /-> 200 OK \(пренасочено към \/plans\?request=invalid\)\n/u);
  assert.equal(link().getAttribute("download"), "novarium-data-2026-12-04.json", "the last file stays");
  assert.equal(freed.length, 2);

  doc.getElementById("clearResponseBtn").click();
  assert.equal(link(), null);
  assert.deepEqual(freed, ["blob:https://novariumai.com/1", "blob:https://novariumai.com/2", "blob:https://novariumai.com/3"]);
  // A freed link does not come back under the next answer.
  await panel.run("GET", "/api/todos");
  assert.equal(link(), null);
  assert.doesNotMatch(panel.output(), /Последният файл/u);
  assert.equal(freed.length, 3);
});

// A data copy kept on the panel, and the question before a sign-in or a
// sign-out that would let it go.
const FILE_GOES =
  " Връзката за сваляне на novarium-data-2026-12-04.json ще изчезне. Ако файлът още не е свален, откажи и го свали първо.";

test("signing in or out, or deleting the account, frees the file of the person before after a question that names it", async (t) => {
  const keptCopy = async (options = {}) => {
    const freed = [];
    const panel = await openPanel(t, {
      ...options,
      respond: (url, window) => (url === "/api/account/export" ? dataCopyAnswer(window) : options.respond?.(url, window) ?? null),
    });
    panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
    panel.window.URL.revokeObjectURL = (url) => freed.push(url);
    await panel.run("GET", "/api/account/export");
    assert.equal(panel.link().getAttribute("download"), "novarium-data-2026-12-04.json");
    return { panel, freed };
  };
  for (const path of ["/api/auth/logout", "/api/auth/login", "/API/Auth/Logout/", "/api/github/disconnect", "/api/account/delete"]) {
    const { panel, freed } = await keptCopy();
    await panel.run("POST", path, "{}");
    const question = path.endsWith("disconnect") ? "Да спра ли достъпа на NovariumAI до GitHub?" : GENERIC("POST", path);
    assert.deepEqual(panel.asked, [question + FILE_GOES], path);
    // Then who is signed in is read again (a disconnect also reads its card).
    assert.deepEqual(panel.requests().slice(0, 3), ["GET /api/account/export", `POST ${path}`, "GET /api/auth/session"], path);
    assert.equal(panel.link(), null, path);
    assert.deepEqual(freed, ["blob:https://novariumai.com/1"], path);
  }

  // A no keeps the copy and sends nothing, also from the GitHub card.
  const { panel: kept, freed: keptFreed } = await keptCopy({ yes: false });
  await kept.run("POST", "/api/account/delete", '{ "confirm": "ИЗТРИЙ" }');
  kept.window.document.getElementById("githubDisconnectBtn").click();
  await kept.settle();
  assert.deepEqual(kept.asked, [GENERIC("POST", "/api/account/delete") + FILE_GOES, "Да спра ли достъпа на NovariumAI до GitHub?" + FILE_GOES]);
  assert.deepEqual(kept.requests(), ["GET /api/account/export"]);
  assert.ok(kept.link());
  assert.deepEqual(keptFreed, []);

  // The copy goes before the request is sent: while a sign-out is on its
  // way, and when a sign-in is refused.
  const { panel: out } = await keptCopy({ hold: (url) => url === "/api/auth/logout" });
  await out.run("POST", "/api/auth/logout", "{}");
  assert.match(out.output(), /SENDING/u);
  assert.equal(out.link(), null);
  out.release();
  await out.settle();
  const { panel: refused } = await keptCopy({
    respond: (url) =>
      url === "/api/auth/login"
        ? { ok: false, status: 401, statusText: "Unauthorized", text: async () => '{"error":"AUTH_INVALID"}' }
        : null,
  });
  await refused.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "x" }');
  assert.match(refused.output(), /401 Unauthorized/u);
  assert.equal(refused.link(), null);

  // A read of the same address is no sign-out: no question, the copy stays.
  const { panel: read, freed: readFreed } = await keptCopy();
  await read.run("GET", "/api/auth/logout");
  assert.deepEqual(read.asked, []);
  assert.ok(read.link());
  assert.deepEqual(readFreed, []);
});

test("a sign-out or another person's sign-in elsewhere takes the answer and the file away", async (t) => {
  let who = "member-a";
  let made = 0;
  const freed = [];
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/account/export") return dataCopyAnswer(window);
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => {
    made += 1;
    return `blob:https://novariumai.com/${made}`;
  };
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  await panel.run("GET", "/api/account/export");
  assert.ok(panel.link());

  // Seen again by the same person: everything stays.
  await panel.seen();
  assert.deepEqual(panel.requests(), ["GET /api/account/export", "GET /api/auth/session"]);
  assert.match(panel.output(), /"memories": \[\][\s\S]*Свали novarium-data-2026-12-04\.json$/u);
  await panel.seen({ back: true });
  assert.ok(panel.link());
  assert.deepEqual(freed, []);

  // Signed out in another tab: the copy and the answer go.
  who = null;
  await panel.seen();
  assert.equal(panel.output(), "Входът в сайта се смени, затова последният отговор и файлът са махнати.");
  assert.equal(panel.link(), null);
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"]);

  // Back brings the page from the browser's memory after another person
  // signed in: what came before is not shown to them.
  await panel.run("GET", "/api/account/export");
  assert.ok(panel.link());
  who = "member-b";
  await panel.seen({ back: true });
  assert.equal(panel.link(), null);
  assert.deepEqual(freed, ["blob:https://novariumai.com/1", "blob:https://novariumai.com/2"]);

  // An answer still on its way when the change is noticed is not shown.
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  who = "member-c";
  await panel.seen();
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.match(panel.output(), /POST \/api\/videos -> 0 NOT_SHOWN\n\nВходът в сайта се смени, докато заявката чакаше, затова отговорът не е показан\.$/u);
  assert.equal(panel.link(), null);
  assert.equal(made, 2, "no file is kept for the person after");

  // When the server cannot say who is signed in, nothing is taken away.
  await panel.run("GET", "/api/account/export");
  who = undefined;
  panel.window.fetch = async (url) => {
    panel.sent.push({ url: String(url), method: "GET" });
    return { ok: false, status: 429, statusText: "Too Many Requests", text: async () => "{}" };
  };
  await panel.seen();
  assert.ok(panel.link());
});

test("when the panel could not learn who is signed in, it takes nothing away on the next look", async (t) => {
  let answer = { ok: false, status: 429, statusText: "Too Many Requests", text: async () => "{}" };
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return answer;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  const freed = [];
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  await panel.run("GET", "/api/account/export");
  // The first answer only says who it is from now on.
  answer = sessionAnswer("member-a");
  await panel.seen();
  assert.ok(panel.link());
  assert.deepEqual(freed, []);
});

test("a password typed for a sign-in is cleared from the box once sent", async (t) => {
  const panel = await openPanel(t);
  const body = panel.window.document.getElementById("requestBody");
  await panel.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "hunter2" }');
  assert.deepEqual(JSON.parse(panel.sent[0].body), { email: "a@example.com", password: "hunter2" });
  assert.deepEqual(JSON.parse(body.value), { email: "a@example.com", password: "" });
  // A typed sign-out sends the box as it is now: the password is not in it.
  panel.window.document.getElementById("requestPath").value = "/api/auth/logout";
  panel.window.document.getElementById("requestForm").requestSubmit();
  await panel.settle();
  assert.ok(!panel.sent.some(({ url, body: sent }) => url === "/api/auth/logout" && /hunter2/u.test(sent)));
});

test("leaving the page asks first while a file or an answer would be lost", async (t) => {
  const leaves = (doc) => [
    doc.getElementById("googleConnectBtn"),
    doc.getElementById("githubConnectBtn"),
    ...[...doc.querySelectorAll(".endpoint-button")].filter((button) => NAVIGATES.test(button.textContent)),
  ];
  const WHERE = ["Google", "GitHub", "Google", "GitHub", "Google", "GitHub"];
  // With nothing to lose, the sign-in and connect buttons go on at once.
  const plain = await openPanel(t);
  assert.equal(leaves(plain.window.document).length, 6);
  assert.equal(plain.asksBeforeUnload(), false);
  plain.window.document.getElementById("googleConnectBtn").click();
  assert.equal(plain.left.length, 1);
  assert.deepEqual(plain.asked, []);

  // A made video waits to be saved: a no stays on the page and keeps the
  // console and the link alive; a yes leaves and lets the file go.
  const freed = [];
  const kept = await openPanel(t, { respond: (url, window) => (url === "/api/videos" ? videoAnswer(window) : null) });
  kept.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  kept.window.URL.revokeObjectURL = (url) => freed.push(url);
  await kept.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  const doc = kept.window.document;
  doc.getElementById("requestBody").value = '{ "prompt": "още едно" }';
  assert.equal(kept.asksBeforeUnload(), true, "Back, reload or closing the tab ask too");
  kept.asked.length = 0;
  kept.window.confirm = (question) => {
    kept.asked.push(question);
    return false;
  };
  for (const button of leaves(doc)) button.click();
  assert.equal(kept.left.length, 0, "a no stays on the page");
  assert.deepEqual(
    kept.asked,
    WHERE.map((where) => `Връзката за сваляне на novarium-file.mp4 е само на тази страница и ще се загуби. Да продължа ли към ${where}?`),
  );
  assert.match(kept.output(), /NOT_SENT[\s\S]*Остана на страницата\.[\s\S]*Свали novarium-file\.mp4$/u);
  assert.deepEqual(freed, [], "the video's link is kept");
  assert.deepEqual(
    ["requestMethod", "requestPath", "requestBody"].map((id) => doc.getElementById(id).value),
    ["POST", "/api/videos", '{ "prompt": "още едно" }'],
    "a no leaves the console as it was",
  );
  kept.window.confirm = () => true;
  doc.getElementById("githubConnectBtn").click();
  assert.equal(kept.left.length, 1, "a yes leaves");
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"]);
  assert.equal(kept.output(), "Няма изпълнена заявка.", "Back does not bring the answer back");
  assert.equal(kept.asksBeforeUnload(), false, "the panel already asked");

  // A video still being made: leaving asks too, and a no keeps the note
  // that it is on its way. With a kept file as well, both are named.
  const making = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => (url === "/api/account/export" ? dataCopyAnswer(window) : null),
  });
  making.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  making.window.URL.revokeObjectURL = () => {};
  await making.run("GET", "/api/account/export");
  await making.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  making.window.confirm = (question) => {
    making.asked.push(question);
    return false;
  };
  making.window.document.getElementById("googleConnectBtn").click();
  assert.equal(making.left.length, 0);
  assert.equal(
    making.asked.at(-1),
    "Заявка още чака отговор (например видео, което се прави). Ако страницата се смени, отговорът ще се загуби. " +
      "Връзката за сваляне на novarium-data-2026-12-04.json е само на тази страница и ще се загуби. Да продължа ли към Google?",
  );
  assert.match(making.output(), /POST \/api\/videos -> 0 SENDING/u);
  assert.equal(making.asksBeforeUnload(), true);
  // After the panel's own question and a yes, the browser does not ask again.
  making.window.confirm = () => true;
  making.window.document.getElementById("googleConnectBtn").click();
  assert.equal(making.left.length, 1);
  assert.equal(making.asksBeforeUnload(), false);
  making.release();
  await making.settle();
});

test("only text answers are read as text", async (t) => {
  const types = {
    "text/html": true,
    "text/plain": true,
    "application/json": true,
    "application/problem+json": true,
    "application/xml": true,
    "application/javascript": true,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": false,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": false,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": false,
    "application/pdf": false,
    "application/epub+zip": false,
    "image/svg+xml": false,
    "video/mp4": false,
  };
  let type = "";
  const panel = await openPanel(t, {
    respond: (url, window) => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: headersOf({ "Content-Type": `${type}; charset=utf-8` }),
      text: async () => "1",
      blob: async () => new window.Blob(["1"], { type }),
    }),
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/x";
  panel.window.URL.revokeObjectURL = () => {};
  const read = {};
  for (type of Object.keys(types)) {
    await panel.run("GET", "/api/x");
    read[type] = !panel.output().includes("Свали го с връзката отдолу.");
  }
  assert.deepEqual(read, types);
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
