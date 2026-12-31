import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

function readPublic(name) {
  return readFileSync(resolve("public", name), "utf8");
}

// The page's check for a password alone (cutMarks to givesPassword in
// panel.js), to run in a context of its own with a limit on its time.
function checkSource() {
  const page = readPublic("panel.js");
  const from = page.indexOf("function cutMarks(");
  return page.slice(from, page.indexOf("\n}\n", page.indexOf("function givesPassword(")) + 2);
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

test("the browser does not fill the console or the grant id back in for whoever comes next", () => {
  // Back or Forward loads the panel again (it is not kept), and the browser
  // would fill typed fields back in from its history.
  const html = readPublic("panel.html");
  assert.match(html, /<form id="requestForm"[^>]*\sautocomplete="off"/u);
  assert.match(html, /<input id="grantIdInput"[^>]*\sautocomplete="off"/u);
});

test("control panel script defines backend endpoint buttons", () => {
  const app = readPublic("panel.js");
  assert.match(app, /"Система и диагностика"/u);
  assert.match(app, /\/api\/google\/status/u);
  assert.match(app, /\/api\/github\/status/u);
  assert.match(app, /\/chat\/chat/u);
  assert.match(app, /\/api\/connections\/revoke/u);
});

test("the panel lives at /panel on the work center; the home page and Поверителност stay the site's", async () => {
  process.env.NODE_ENV = "test";
  const { default: request } = await import("supertest");
  const { default: app } = await import("../server.js");
  const panel = await request(app).get("/panel").set("Host", "cloudaicore.com").expect(302);
  assert.equal(panel.headers.location, "/?owner_login=1");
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
// or with what respond(url, window) gives when the request is sent, except
// a request that hold(url) matches, which waits for its release() (or
// releaseWhere(url) for that address only). confirm answers with `yes`.
// `sent` has the requests the panel sends for the person; `all` also has
// its reads of who is signed in (GET /api/auth/session), before every
// request and when the page is seen again. `modes` has the cache mode of
// every request since the page opened. jsdom cannot leave a page: each try
// to is counted in `left`. An error inside a click or another handler of
// the panel fails the test (jsdom itself only reports it).
async function openPanel(t, { yes = true, hold = () => false, respond = () => null } = {}) {
  const { JSDOM, VirtualConsole } = await import("jsdom");
  const left = [];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.forwardTo(console, { jsdomErrors: "none" });
  virtualConsole.on("jsdomError", (error) => {
    if (/navigation to another Document/u.test(error.message)) {
      left.push(error.message);
      return;
    }
    errors.push(error.message);
    // A failing test body would hide the failing check below: the cause is
    // printed too.
    console.error(error.cause ?? error.detail ?? error);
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
  const all = [];
  const modes = [];
  const asked = [];
  const held = [];
  const answer = (url) =>
    respond(url, window) || { ok: true, status: 200, statusText: "OK", text: async () => "{}" };
  window.fetch = (url, init = {}) => {
    const request = { url: String(url), method: init.method || "GET", body: init.body };
    modes.push(init.cache);
    all.push(request);
    if (request.url !== "/api/auth/session") sent.push(request);
    const value = answer(request.url);
    if (!hold(request.url)) return Promise.resolve(value);
    return new Promise((resolve) => held.push({ url: request.url, go: () => resolve(value) }));
  };
  window.confirm = (question) => {
    asked.push(question);
    return yes;
  };
  window.eval(readPublic("panel.js"));
  // The page's check for a password runs first alone, with a limit on its
  // time (a second, and a second more for each million signs of the text):
  // a check that never ended would hold the page, and npm test would give
  // up on the whole file after 2 minutes without naming a test. So the test
  // that typed the text fails by its name, and on this page no check runs
  // after that (the page clears the box, as for a body it cannot check). An
  // error of the check's own code (a stack too deep for it, say) is the
  // page's to give; one of Node (it has a code) fails the test too.
  const alone = vm.createContext({});
  vm.runInContext(checkSource(), alone);
  let stuck = "";
  for (const name of ["cutMarks", "givesPassword"]) {
    const own = window[name];
    window[name] = (text) => {
      if (stuck) throw new Error(stuck);
      alone.text = text;
      try {
        vm.runInContext(`${name}(text);`, alone, { timeout: 1000 + Math.ceil(text.length / 1000) });
      } catch (error) {
        if (error.code) {
          stuck = `${name} on ${JSON.stringify(text.slice(0, 40))}: ${error.message}`;
          errors.push(stuck);
          throw error;
        }
      }
      return own(text);
    };
  }
  const settle = () => new Promise((done) => setTimeout(done, 0));
  await settle();
  sent.length = 0;
  all.length = 0;
  const doc = window.document;
  const look = async (event) => {
    window.dispatchEvent(event);
    await settle();
    await settle();
  };
  return {
    window,
    sent,
    all,
    modes,
    asked,
    left,
    settle,
    release: () => held.splice(0).forEach(({ go }) => go()),
    releaseWhere: (url) => {
      const now = held.filter((request) => request.url === url);
      held.splice(0, held.length, ...held.filter((request) => request.url !== url));
      now.forEach(({ go }) => go());
    },
    // Lets only the oldest held request to url go, as a network that
    // answers in the order of sending; false when none is held.
    releaseFirst: (url) => {
      const index = held.findIndex((request) => request.url === url);
      if (index < 0) return false;
      held.splice(index, 1)[0].go();
      return true;
    },
    requests: () => sent.map(({ method, url }) => `${method} ${url}`),
    everything: () => all.map(({ method, url }) => `${method} ${url}`),
    output: () => doc.getElementById("responseOutput").textContent,
    link: () => doc.querySelector("#responseOutput a"),
    console: () => ["requestMethod", "requestPath", "requestBody"].map((id) => doc.getElementById(id).value),
    cards: () => ["googleStatus", "githubStatus", "mcpStatus"].map((id) => doc.getElementById(id).textContent),
    // „Провери пак“ under a hidden answer.
    checkAgain: async () => {
      doc.querySelector("#responseOutput button").click();
      await settle();
      await settle();
    },
    // Types a request into the console and presses „Изпълни“.
    run: async (method, path, body = "") => {
      doc.getElementById("requestMethod").value = method;
      doc.getElementById("requestPath").value = path;
      doc.getElementById("requestBody").value = body;
      doc.getElementById("requestForm").requestSubmit();
      await settle();
      await settle();
    },
    // The panel is no longer seen: another tab or app is in front, or the
    // page goes into the browser's memory for Back.
    hide: async ({ back = false } = {}) => {
      if (back) {
        window.dispatchEvent(new window.PageTransitionEvent("pagehide", { persisted: true }));
      } else {
        Object.defineProperty(doc, "visibilityState", { value: "hidden", configurable: true });
        doc.dispatchEvent(new window.Event("visibilitychange"));
      }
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
    // The panel's window is used again (a window beside the site's is
    // never hidden).
    focus: () => look(new window.FocusEvent("focus")),
    // Another tab of the site writes to the site's storage.
    storage: (key) => look(new window.StorageEvent("storage", { key })),
    // Whether the browser would ask before the page is left another way.
    asksBeforeUnload: () => {
      const event = new window.Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

// Who is signed in, as GET /api/auth/session answers.
function sessionAnswer(id, role = "member") {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    text: async () => JSON.stringify({ authenticated: Boolean(id), user: id ? { id, role } : null }),
  };
}

// The server cannot say who is signed in (a limit, or sign-in is down).
const NO_ANSWER = { ok: false, status: 429, statusText: "Too Many Requests", text: async () => "{}" };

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

// A person's own text answer, with no file (GET /memory/profile).
function textAnswer(body) {
  const text = JSON.stringify(body);
  return { ok: true, status: 200, statusText: "OK", text: async () => text };
}

const SECRET = { facts: ["Лична тайна на A"] };

// Why a request did not go while something was hidden and no look could
// tell who is signed in, and how to go on.
const UNSURE_HIDDEN =
  "не беше ясно кой е влязъл в сайта, а тук имаше скрито. Изпрати я пак, щом „Провери пак“ разбере кой е или „Изчисти“ го махне.";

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
  // A disconnect can sign the person out: who is signed in is read again,
  // and every card.
  assert.deepEqual(panel.everything(), [
    "GET /api/auth/session",
    "POST /api/github/disconnect",
    "GET /api/auth/session",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);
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
  assert.deepEqual(github.requests(), [
    "POST https://novariumai.com/API/GitHub/Disconnect",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);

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
    // Who is signed in is read before and again after, and every card.
    assert.deepEqual(
      panel.everything(),
      [
        "GET /api/auth/session",
        "GET /api/account/export",
        "GET /api/auth/session",
        `POST ${path}`,
        "GET /api/auth/session",
        "GET /api/google/status",
        "GET /api/github/status",
        "GET /api/connections",
      ],
      path,
    );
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

test("a sign-out or another person's sign-in elsewhere takes the answer, the file and the console away", async (t) => {
  let who = "member-a";
  let made = 0;
  const freed = [];
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return who === undefined ? NO_ANSWER : sessionAnswer(who);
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
  assert.deepEqual(panel.everything(), ["GET /api/auth/session", "GET /api/account/export", "GET /api/auth/session"]);
  assert.match(panel.output(), /"memories": \[\][\s\S]*Свали novarium-data-2026-12-04\.json$/u);
  await panel.seen({ back: true });
  assert.ok(panel.link());
  assert.deepEqual(freed, []);

  // Signed out in another tab: the copy, the answer and the request in the
  // console go, and the cards are read again.
  who = null;
  panel.all.length = 0;
  await panel.seen();
  assert.equal(panel.output(), "Входът в сайта се смени, затова последният отговор и файлът са махнати.");
  assert.equal(panel.link(), null);
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"]);
  assert.deepEqual(panel.console(), ["GET", "/health", ""]);
  assert.deepEqual(panel.everything(), [
    "GET /api/auth/session",
    "GET /api/auth/session",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);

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

  // When the server cannot say who is signed in, the answer and the file
  // are hidden, not let go; „Провери пак“ shows them to the same person.
  await panel.run("GET", "/api/account/export");
  who = undefined;
  await panel.seen();
  assert.equal(
    panel.output(),
    "Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити. Провери пак",
  );
  assert.equal(panel.link(), null);
  assert.equal(freed.length, 2);
  who = "member-c";
  await panel.checkAgain();
  assert.match(panel.output(), /"memories": \[\][\s\S]*Свали novarium-data-2026-12-04\.json$/u);
});

test("an answer that came while nobody could say who is signed in goes once the panel learns who it is", async (t) => {
  let session = NO_ANSWER;
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  const freed = [];
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  // The panel can be used while the server cannot say who is signed in.
  await panel.run("GET", "/api/account/export");
  assert.ok(panel.link());
  // Then the server says who is signed in: whose the copy was, nobody can
  // tell, so it goes.
  session = sessionAnswer("member-a");
  await panel.seen();
  assert.equal(panel.output(), "Не беше ясно кой е влязъл в сайта, затова последният отговор и файлът са махнати.");
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"]);
  // From then on the panel knows: the next copy stays for the same person.
  await panel.run("GET", "/api/account/export");
  await panel.seen();
  assert.ok(panel.link());
});

test("while the page is not seen, the answer and the file are hidden until a look says who it is", async (t) => {
  let session = sessionAnswer("member-a");
  let made = 0;
  const freed = [];
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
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
  const shown = panel.output();
  assert.ok(panel.link());

  // Another tab or app in front: whoever looks next sees only a note until
  // the server says who is signed in.
  await panel.hide();
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  assert.equal(panel.link(), null);
  await panel.seen();
  assert.equal(panel.output(), shown);
  assert.ok(panel.link());

  // Going into the browser's memory for Back hides them too.
  await panel.hide({ back: true });
  assert.equal(panel.link(), null);
  await panel.seen({ back: true });
  assert.equal(panel.output(), shown);

  // A look that gets no answer keeps them hidden, with „Провери пак“.
  await panel.hide();
  session = NO_ANSWER;
  await panel.seen();
  assert.equal(
    panel.output(),
    "Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити. Провери пак",
  );
  assert.equal(panel.link(), null);
  // While they are hidden, no request goes (it would show under them), and
  // a line under them says why.
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.requests(), ["GET /api/account/export"]);
  const why = `Заявката GET /api/todos не е изпратена: ${UNSURE_HIDDEN}`;
  assert.equal(
    panel.output(),
    `Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити. Провери пак\n\n${why}`,
  );
  // The same person, once the server answers: back as they were, and the
  // line stays under them, so the person learns the request did not go.
  session = sessionAnswer("member-a");
  await panel.checkAgain();
  assert.equal(panel.output(), `${shown}\n\n${why}`);
  assert.deepEqual(freed, []);
  // The line goes once the page is not seen: the person has seen it, and
  // whoever comes next does not.
  await panel.hide();
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  await panel.seen();
  assert.equal(panel.output(), shown);

  // An answer that comes while the page is not seen waits for the look too.
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  await panel.hide();
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  assert.equal(panel.link(), null);
  await panel.seen();
  assert.match(panel.output(), /POST \/api\/videos -> 200 OK[\s\S]*Свали novarium-file\.mp4$/u);

  // „Изчисти“ lets go of what was hidden, and the next answer shows.
  await panel.hide();
  session = NO_ANSWER;
  await panel.seen();
  assert.equal(panel.link(), null);
  const clear = panel.window.document.getElementById("clearResponseBtn");
  clear.click();
  assert.equal(panel.output(), "Няма изпълнена заявка.");
  await panel.run("GET", "/api/todos");
  assert.match(panel.output(), /GET \/api\/todos -> 200 OK/u);

  // An answer that was on its way stays hidden after „Изчисти“: it is the
  // person's before.
  session = sessionAnswer("member-a");
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  session = NO_ANSWER;
  await panel.focus();
  clear.click();
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.equal(panel.link(), null);
  assert.match(panel.output(), /^Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити\./u);
  session = sessionAnswer("member-a");
  await panel.checkAgain();
  assert.match(panel.output(), /Свали novarium-file\.mp4$/u);
});

const loadSample = (panel, text) =>
  [...panel.window.document.querySelectorAll(".endpoint-button")].find((button) => button.textContent === text).click();

test("a text answer alone, a file under a loaded request and an answer on its way are each hidden while the page is not seen", async (t) => {
  // A text answer alone (the person's memory): hidden, and hidden still
  // after a look that cannot tell; no request goes meanwhile, and one whose
  // read names the same person goes and shows its answer.
  let session = sessionAnswer("member-a");
  const text = await openPanel(t, {
    respond: (url) => {
      if (url === "/api/auth/session") return session;
      if (url === "/memory/profile") return textAnswer(SECRET);
      return null;
    },
  });
  await text.run("GET", "/memory/profile");
  assert.match(text.output(), /Лична тайна на A/u);
  await text.hide();
  assert.equal(text.output(), "Проверявам кой е влязъл в сайта…");
  session = NO_ANSWER;
  await text.seen();
  assert.equal(text.output(), "Не успях да проверя кой е влязъл в сайта, затова последният отговор е скрит. Провери пак");
  await text.run("GET", "/api/todos");
  assert.deepEqual(text.requests(), ["GET /memory/profile"]);
  assert.doesNotMatch(text.output(), /Лична тайна/u);
  session = sessionAnswer("member-a");
  await text.run("GET", "/api/todos");
  assert.deepEqual(text.requests(), ["GET /memory/profile", "GET /api/todos"]);
  assert.match(text.output(), /GET \/api\/todos -> 200 OK/u);

  // A kept file under a request loaded from a button (the last answer is a
  // note of the panel now).
  const file = await openPanel(t, { respond: (url, window) => (url === "/api/videos" ? videoAnswer(window) : null) });
  file.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  file.window.URL.revokeObjectURL = () => {};
  await file.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  loadSample(file, "GET/api/todos");
  assert.match(file.output(), /LOADED[\s\S]*Свали novarium-file\.mp4$/u);
  await file.hide();
  assert.equal(file.output(), "Проверявам кой е влязъл в сайта…");
  assert.equal(file.link(), null);
  await file.seen();
  assert.match(file.output(), /LOADED[\s\S]*Свали novarium-file\.mp4$/u);

  // Nothing kept, only an answer on its way: it comes hidden, also when the
  // page went into the browser's memory for Back.
  for (const back of [false, true]) {
    const made = await openPanel(t, {
      hold: (url) => url === "/api/videos",
      respond: (url, window) => (url === "/api/videos" ? videoAnswer(window) : null),
    });
    made.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
    made.window.URL.revokeObjectURL = () => {};
    await made.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
    await made.hide({ back });
    made.release();
    await made.settle();
    await made.settle();
    assert.equal(made.output(), "Проверявам кой е влязъл в сайта…", String(back));
    assert.equal(made.link(), null, String(back));
    await made.seen({ back });
    assert.match(made.output(), /POST \/api\/videos -> 200 OK[\s\S]*Свали novarium-file\.mp4$/u, String(back));
  }

  // A note of the panel itself is nobody's answer: it stays.
  const note = await openPanel(t);
  loadSample(note, "GET/api/todos");
  await note.hide();
  assert.match(note.output(), /GET \/api\/todos -> 0 LOADED/u);
});

test("a request the panel does not send always says why, and what is hidden stays as it is", async (t) => {
  // An answer of the person before on its way, hidden after a look that
  // could not tell: a Disconnect does not go and says so, and the answer
  // comes hidden.
  let session = sessionAnswer("member-a");
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  await panel.hide();
  session = NO_ANSWER;
  await panel.seen();
  panel.window.document.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["POST /api/videos", "GET /api/google/status"]);
  assert.match(
    panel.output(),
    /POST \/api\/google\/disconnect -> 0 NOT_SENT\n\nНе успях да проверя кой е влязъл в сайта, затова заявката не е изпратена\. Опитай пак\.$/u,
  );
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.equal(panel.link(), null);
  assert.equal(panel.output(), "Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити. Провери пак");
  session = sessionAnswer("member-a");
  await panel.checkAgain();
  assert.match(panel.output(), /POST \/api\/videos -> 200 OK[\s\S]*Свали novarium-file\.mp4$/u);

  // Under a hidden file, a request loaded from a button takes the place of
  // the line that said why the last one was not sent.
  session = NO_ANSWER;
  await panel.hide();
  await panel.seen();
  await panel.run("GET", "/api/todos");
  assert.ok(panel.output().endsWith(`\n\nЗаявката GET /api/todos не е изпратена: ${UNSURE_HIDDEN}`), panel.output());
  loadSample(panel, "GET/api/media");
  assert.equal(panel.output(), "Не успях да проверя кой е влязъл в сайта, затова файлът е скрит. Провери пак");
});

test("a request refused before the look says why under what is hidden, and the line stays once it shows", async (t) => {
  let session = sessionAnswer("member-a");
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  const doc = panel.window.document;
  const no = (question) => {
    panel.asked.push(question);
    return false;
  };
  // With nothing hidden, the refusal is the answer: a mistake in the
  // request shows as an error, a no does not.
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко"');
  assert.match(panel.output(), /POST \/api\/todos -> 0 CLIENT_ERROR\n\nНевалиден JSON body\.$/u);
  assert.equal(doc.getElementById("responseOutput").classList.contains("error"), true);
  panel.window.confirm = no;
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко" }');
  assert.match(panel.output(), /POST \/api\/todos -> 0 NOT_SENT\n\nЗаявката не е изпратена\.$/u);
  assert.equal(doc.getElementById("responseOutput").classList.contains("error"), false);
  panel.window.confirm = () => true;

  await panel.run("GET", "/api/account/export");
  const shown = panel.output();
  await panel.hide();
  session = NO_ANSWER;
  await panel.seen();
  const hidden = "Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити. Провери пак";
  assert.equal(panel.output(), hidden);
  // Each refusal says why under what is hidden, which stays as it is: a
  // mistake in the request, a {..} left in the path, Revoke with no grant
  // id, and a no to the question from the console or from a card.
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко"');
  assert.equal(panel.output(), `${hidden}\n\nЗаявката POST /api/todos не е изпратена: Невалиден JSON body.`);
  await panel.run("GET", "/api/books/{bookId}/export?format=docx");
  assert.equal(
    panel.output(),
    `${hidden}\n\nЗаявката GET /api/books/{bookId}/export?format=docx не е изпратена: Замени параметрите в скобите {..} преди изпълнение.`,
  );
  doc.getElementById("revokeConnectionBtn").click();
  await panel.settle();
  assert.equal(panel.output(), `${hidden}\n\nЗаявката POST /api/connections/revoke не е изпратена: Впиши grantId на връзката.`);
  panel.window.confirm = no;
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко" }');
  assert.equal(panel.output(), `${hidden}\n\nЗаявката POST /api/todos не е изпратена.`);
  doc.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  assert.equal(panel.output(), `${hidden}\n\nЗаявката POST /api/google/disconnect не е изпратена.`);
  assert.deepEqual(panel.requests(), ["GET /api/account/export"]);
  panel.window.confirm = () => true;

  // The same person: what was hidden shows again as it was, with the line
  // under it, and the next answer takes the line's place.
  session = sessionAnswer("member-a");
  await panel.checkAgain();
  assert.equal(panel.output(), `${shown}\n\nЗаявката POST /api/google/disconnect не е изпратена.`);
  assert.ok(panel.link());
  await panel.run("GET", "/api/todos");
  assert.match(panel.output(), /GET \/api\/todos -> 200 OK\n\n\{\}\n\nПоследният файл \(GET \/api\/account\/export, [^)]+\): Свали novarium-data-2026-12-04\.json$/u);

  // „Изчисти“ lets the line go with what it was about.
  await panel.hide();
  session = NO_ANSWER;
  await panel.seen();
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко"');
  assert.match(panel.output(), /\n\nЗаявката POST \/api\/todos не е изпратена: Невалиден JSON body\.$/u);
  doc.getElementById("clearResponseBtn").click();
  assert.equal(panel.output(), "Няма изпълнена заявка.");
});

test("a sign-out, a GitHub Disconnect or an account delete goes while the answer is hidden, and no question names what is hidden", async (t) => {
  const hiddenCopy = async () => {
    let session = sessionAnswer("member-a");
    const freed = [];
    const panel = await openPanel(t, {
      respond: (url, window) => {
        if (url === "/api/auth/session") return session;
        if (url === "/api/account/export") return dataCopyAnswer(window);
        return null;
      },
    });
    panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
    panel.window.URL.revokeObjectURL = (url) => freed.push(url);
    await panel.run("GET", "/api/account/export");
    await panel.hide();
    session = NO_ANSWER;
    await panel.seen();
    assert.equal(panel.link(), null);
    return { panel, freed };
  };
  for (const [path, question] of [
    ["/api/auth/logout", GENERIC("POST", "/api/auth/logout")],
    ["/api/github/disconnect", "Да спра ли достъпа на NovariumAI до GitHub?"],
    ["/api/account/delete", GENERIC("POST", "/api/account/delete")],
  ]) {
    const { panel, freed } = await hiddenCopy();
    if (path === "/api/github/disconnect") {
      panel.window.document.getElementById("githubDisconnectBtn").click();
      await panel.settle();
      await panel.settle();
    } else {
      await panel.run("POST", path, "{}");
    }
    assert.deepEqual(
      panel.asked,
      [`${question} Скритият файл ще изчезне. Ако е твой и още не е свален, откажи и го свали, щом се покаже.`],
      path,
    );
    assert.ok(panel.requests().includes(`POST ${path}`), path);
    // What was hidden goes first; the answer is the person's after.
    assert.deepEqual(freed, ["blob:https://novariumai.com/1"], path);
    assert.ok(panel.output().includes(`POST ${path} -> 200 OK`), panel.output());
    assert.equal(panel.link(), null, path);
  }

  // Leaving for a sign-in or connect page asks without naming what is
  // hidden, and a no leaves it as it was.
  const { panel: leaving, freed } = await hiddenCopy();
  const hidden = leaving.output();
  leaving.window.confirm = (question) => {
    leaving.asked.push(question);
    return false;
  };
  leaving.window.document.getElementById("googleConnectBtn").click();
  assert.deepEqual(leaving.asked, ["Скритото на тази страница ще се загуби. Да продължа ли към Google?"]);
  assert.equal(leaving.left.length, 0);
  assert.equal(leaving.output(), hidden);
  assert.deepEqual(freed, []);
});

test("a look that ends while the page is not seen shows nothing; the look when it is seen again does", async (t) => {
  let holdRead = false;
  let made = 0;
  const panel = await openPanel(t, {
    hold: (url) => holdRead && url === "/api/auth/session",
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer("member-a");
      if (url === "/api/account/export") return dataCopyAnswer(window);
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => {
    made += 1;
    return `blob:https://novariumai.com/${made}`;
  };
  panel.window.URL.revokeObjectURL = () => {};
  await panel.run("GET", "/api/account/export");
  const shown = panel.output();
  await panel.hide();
  // The site starts a chat in another tab: the same person is signed in,
  // but whoever comes to this tab next has not been looked at yet.
  await panel.storage("synchronSessionId");
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  assert.equal(panel.link(), null);
  await panel.seen();
  assert.equal(panel.output(), shown);

  // „Изпълни“, and the page is left before its read is back: the answer
  // comes hidden.
  holdRead = true;
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  await panel.hide();
  holdRead = false;
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.ok(panel.requests().includes("POST /api/videos"));
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  assert.equal(panel.link(), null);
  await panel.seen();
  assert.match(panel.output(), /POST \/api\/videos -> 200 OK[\s\S]*Свали novarium-file\.mp4$/u);
});

test("the answer to a sign-in from the panel shows even when a look started while it was on its way", async (t) => {
  let holdReads = false;
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/auth/login" || (holdReads && url === "/api/auth/session"),
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer("member-a");
      if (url === "/api/auth/login") {
        return { ok: false, status: 401, statusText: "Unauthorized", text: async () => '{"error":"AUTH_INVALID"}' };
      }
      return null;
    },
  });
  await panel.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "x" }');
  assert.match(panel.output(), /SENDING/u);
  // Another tab, and back, while the sign-in is on its way; the look's read
  // is still on its way when the answer comes.
  await panel.hide();
  holdReads = true;
  await panel.seen();
  panel.releaseWhere("/api/auth/login");
  await panel.settle();
  await panel.settle();
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  holdReads = false;
  panel.release();
  await panel.settle();
  await panel.settle();
  await panel.settle();
  assert.match(panel.output(), /POST \/api\/auth\/login -> 401 Unauthorized[\s\S]*AUTH_INVALID/u);
});

test("the answer to a sign-in sent just before the page is not seen waits for a look", async (t) => {
  // „Изпълни“, and another tab is in front before the read before sending
  // is back: the answer (who signed in, with the email) is not drawn into
  // the page nobody sees, for whoever comes to it next.
  let who = null;
  let holdRead = false;
  const panel = await openPanel(t, {
    hold: (url) => holdRead && url === "/api/auth/session",
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/auth/login") {
        who = "member-b";
        return textAnswer({ authenticated: true, user: { id: "member-b", email: "b@example.com" } });
      }
      return null;
    },
  });
  holdRead = true;
  await panel.run("POST", "/api/auth/login", '{ "email": "b@example.com", "password": "hunter2" }');
  await panel.hide();
  holdRead = false;
  panel.release();
  await panel.settle();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests().slice(0, 1), ["POST /api/auth/login"]);
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  await panel.seen();
  assert.match(panel.output(), /POST \/api\/auth\/login -> 200 OK[\s\S]*b@example\.com/u);
});

test("while nobody has said who is signed in, only reads, sign-ins and sign-outs go", async (t) => {
  const panel = await openPanel(t, { respond: (url) => (url === "/api/auth/session" ? NO_ANSWER : null) });
  // A paid video made now would have to go once the panel learns who it is.
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  assert.deepEqual(panel.requests(), []);
  assert.match(
    panel.output(),
    /POST \/api\/videos -> 0 NOT_SENT\n\nНе успях да проверя кой е влязъл в сайта, затова заявката не е изпратена\. Опитай пак\.$/u,
  );
  await panel.run("GET", "/health/status");
  await panel.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "x" }');
  assert.deepEqual(panel.requests(), [
    "GET /health/status",
    "POST /api/auth/login",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);

  // Under a hidden answer, the line says so too: „Изчисти“ lets a read go,
  // not a change; a change waits for a look that says who it is.
  const hiding = await openPanel(t, {
    respond: (url) => {
      if (url === "/api/auth/session") return NO_ANSWER;
      if (url === "/memory/profile") return textAnswer(SECRET);
      return null;
    },
  });
  await hiding.run("GET", "/memory/profile");
  await hiding.hide();
  await hiding.seen();
  const hidden = "Не успях да проверя кой е влязъл в сайта, затова последният отговор е скрит. Провери пак";
  assert.equal(hiding.output(), hidden);
  await hiding.run("POST", "/api/todos", '{ "text": "Нова задача" }');
  assert.equal(
    hiding.output(),
    `${hidden}\n\nЗаявката POST /api/todos не е изпратена: сайтът още не е казал кой е влязъл, а дотогава тръгват само четения. Изпрати я пак, щом „Провери пак“ разбере кой е.`,
  );
  await hiding.run("GET", "/api/todos");
  assert.equal(hiding.output(), `${hidden}\n\nЗаявката GET /api/todos не е изпратена: ${UNSURE_HIDDEN}`);
  hiding.window.document.getElementById("clearResponseBtn").click();
  await hiding.run("GET", "/api/todos");
  assert.deepEqual(hiding.requests(), ["GET /memory/profile", "GET /api/todos"]);
});

test("after a look that could not tell, the first person known takes away what the page had", async (t) => {
  // A read still on its way is not shown to them.
  let session = NO_ANSWER;
  const onWay = await openPanel(t, {
    hold: (url) => url === "/api/account/export",
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  onWay.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  onWay.window.URL.revokeObjectURL = () => {};
  await onWay.run("GET", "/api/account/export");
  assert.deepEqual(onWay.requests(), ["GET /api/account/export"]);
  session = sessionAnswer("member-b");
  await onWay.focus();
  onWay.release();
  await onWay.settle();
  await onWay.settle();
  assert.match(onWay.output(), /GET \/api\/account\/export -> 0 NOT_SHOWN/u);
  assert.equal(onWay.link(), null);

  // A typed request, a typed grant id and the cards go, and the cards are
  // read for the person now.
  let reads = NO_ANSWER;
  let cardsOf = "member-a";
  const typed = await openPanel(t, {
    respond: (url) => {
      if (url === "/api/auth/session") return reads;
      if (url === "/api/connections") {
        const body = JSON.stringify({ grants: [{ grantId: `grant-of-${cardsOf}` }] });
        return { ok: true, status: 200, statusText: "OK", text: async () => body };
      }
      return null;
    },
  });
  assert.match(typed.cards()[2], /grant-of-member-a/u);
  const doc = typed.window.document;
  doc.getElementById("requestMethod").value = "POST";
  doc.getElementById("requestPath").value = "/api/dm";
  doc.getElementById("requestBody").value = '{ "to": "x", "body": "Лична тайна на A" }';
  doc.getElementById("grantIdInput").value = "grant-of-member-a";
  // A signs out and B signs in where the panel does not hear it.
  cardsOf = "member-b";
  reads = sessionAnswer("member-b");
  typed.all.length = 0;
  await typed.focus();
  assert.deepEqual(typed.console(), ["GET", "/health", ""]);
  assert.equal(doc.getElementById("grantIdInput").value, "");
  assert.match(typed.cards()[2], /grant-of-member-b/u);
  assert.equal(typed.output(), "Не беше ясно кой е влязъл в сайта.");
  assert.deepEqual(typed.everything(), [
    "GET /api/auth/session",
    "GET /api/auth/session",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);

  // A kept answer goes, also when the server says nobody is signed in, and
  // when the read before a request is the first to say who it is.
  for (const how of ["nobody", "request"]) {
    let now = NO_ANSWER;
    const kept = await openPanel(t, {
      respond: (url, window) => {
        if (url === "/api/auth/session") return now;
        if (url === "/api/account/export") return dataCopyAnswer(window);
        return null;
      },
    });
    kept.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
    kept.window.URL.revokeObjectURL = () => {};
    await kept.run("GET", "/api/account/export");
    if (how === "nobody") {
      now = sessionAnswer(null);
      await kept.seen();
      assert.equal(kept.output(), "Не беше ясно кой е влязъл в сайта, затова последният отговор и файлът са махнати.");
    } else {
      now = sessionAnswer("member-a");
      await kept.run("GET", "/api/todos");
      assert.match(
        kept.output(),
        /GET \/api\/todos -> 0 NOT_SENT\n\nНе беше ясно кой е влязъл в сайта, затова последният отговор и файлът са махнати\. Заявката не е изпратена\.$/u,
      );
      assert.ok(!kept.requests().includes("GET /api/todos"), kept.requests().join(", "));
    }
    assert.equal(kept.link(), null, how);
  }

  // One read naming a person and one with no answer: nobody is known yet,
  // so the answer stays hidden.
  const queue = [];
  const doubt = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return queue.shift() ?? NO_ANSWER;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  doubt.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  doubt.window.URL.revokeObjectURL = () => {};
  await doubt.run("GET", "/api/account/export");
  queue.push(sessionAnswer("member-b"), NO_ANSWER);
  await doubt.seen();
  assert.equal(doubt.link(), null);
  assert.match(doubt.output(), /^Не успях да проверя кой е влязъл в сайта, затова последният отговор и файлът са скрити\./u);
});

test("looks that overlap: the newest decides, and a request waits for it", async (t) => {
  let holdNextRead = false;
  const options = {
    hold: (url) => {
      if (url !== "/api/auth/session" || !holdNextRead) return false;
      holdNextRead = false;
      return true;
    },
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer("member-a");
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  };
  // The site opens another chat in another tab while the read before a
  // request is on its way.
  const sending = await openPanel(t, options);
  sending.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  sending.window.URL.revokeObjectURL = () => {};
  await sending.run("GET", "/api/account/export");
  holdNextRead = true;
  await sending.run("GET", "/api/todos");
  await sending.storage("synchronSessionId");
  sending.release();
  await sending.settle();
  await sending.settle();
  assert.deepEqual(sending.requests(), ["GET /api/account/export", "GET /api/todos"]);
  assert.match(sending.output(), /GET \/api\/todos -> 200 OK/u);

  // Seen and used again at once, as the browser tells both; the newer read
  // answers first.
  const back = await openPanel(t, options);
  back.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  back.window.URL.revokeObjectURL = () => {};
  await back.run("GET", "/api/account/export");
  const shown = back.output();
  await back.hide();
  holdNextRead = true;
  await back.seen();
  await back.focus();
  back.release();
  await back.settle();
  await back.settle();
  assert.equal(back.output(), shown);
});

test("a request read while a newer look finds another person signed in is not sent", async (t) => {
  // „Изпълни“, and the read before sending is slow. Meanwhile another tab
  // of the site writes its storage, the window is used again, or „Провери
  // пак“ is pressed, and that newer look finds another person: the request
  // was read from the console of the person before.
  for (const newer of ["storage", "focus", "Провери пак"]) {
    let who = "member-a";
    let unknown = false;
    let holdNext = false;
    const panel = await openPanel(t, {
      hold: (url) => {
        if (url !== "/api/auth/session" || !holdNext) return false;
        holdNext = false;
        return true;
      },
      respond: (url) => {
        if (url === "/api/auth/session") return unknown ? NO_ANSWER : sessionAnswer(who);
        if (url === "/memory/profile") return textAnswer(SECRET);
        return null;
      },
    });
    const doc = panel.window.document;
    await panel.run("GET", "/memory/profile");
    doc.getElementById("grantIdInput").value = "grant-of-member-a";
    if (newer === "Провери пак") {
      // The look on return could not tell: the answer is hidden.
      await panel.hide();
      unknown = true;
      await panel.seen();
      unknown = false;
      assert.match(panel.output(), /^Не успях да проверя кой е влязъл в сайта, затова последният отговор е скрит\./u);
    }
    // A signed out and B signed in where the panel does not hear it.
    who = "member-b";
    holdNext = true;
    await panel.run("POST", "/memory/profile", '{ "sessionId": "sess-control-panel", "fact": "Лична тайна на A" }');
    if (newer === "storage") await panel.storage("synchronSessionId");
    else if (newer === "focus") await panel.focus();
    else await panel.checkAgain();
    assert.deepEqual(panel.console(), ["GET", "/health", ""], newer);
    panel.release();
    await panel.settle();
    await panel.settle();
    // Only reads went: the person's memory before, the cards after.
    assert.deepEqual(panel.requests().filter((request) => !request.startsWith("GET ")), [], newer);
    assert.match(
      panel.output(),
      /POST \/memory\/profile -> 0 NOT_SENT\n\nВходът в сайта се смени, затова последният отговор е махнат\. Заявката не е изпратена\.$/u,
      newer,
    );
    assert.equal(doc.getElementById("grantIdInput").value, "", newer);
    assert.doesNotMatch(panel.output(), /Лична тайна/u, newer);
  }
});

test("a read that a newer look took over decides nothing, even when it answers first", async (t) => {
  // „Изпълни“, and its read (made while A was signed in) is slow. Then
  // another tab signs A out and B in and writes the site's storage: the
  // newer look reads B. The older read answers first; the request does not
  // go for B on what it said.
  let who = "member-a";
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/auth/session",
    respond: (url) => (url === "/api/auth/session" ? sessionAnswer(who) : null),
  });
  panel.releaseFirst("/api/auth/session");
  await panel.settle();
  await panel.run("POST", "/memory/profile", '{ "fact": "Лична тайна на A" }');
  who = "member-b";
  await panel.storage("synchronSessionId");
  panel.releaseFirst("/api/auth/session");
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests(), []);
  for (let reads = 0; reads < 4 && panel.releaseFirst("/api/auth/session"); reads += 1) {
    await panel.settle();
    await panel.settle();
  }
  assert.deepEqual(panel.requests().filter((request) => !request.startsWith("GET ")), []);
  assert.match(panel.output(), /POST \/memory\/profile -> 0 NOT_SENT\n\nВходът в сайта се смени\. Заявката не е изпратена\.$/u);
});

test("a sign-out or GitHub Disconnect read while a newer look finds another person signed in is not sent", async (t) => {
  // It was pressed on the page of the person before; it would sign the
  // other person out.
  for (const press of ["POST /api/auth/logout", "POST /api/github/disconnect"]) {
    let who = "member-a";
    let holdNext = false;
    const panel = await openPanel(t, {
      hold: (url) => {
        if (url !== "/api/auth/session" || !holdNext) return false;
        holdNext = false;
        return true;
      },
      respond: (url) => (url === "/api/auth/session" ? sessionAnswer(who) : null),
    });
    who = "member-b";
    holdNext = true;
    if (press === "POST /api/auth/logout") {
      await panel.run("POST", "/api/auth/logout", "{}");
    } else {
      panel.window.document.getElementById("githubDisconnectBtn").click();
      await panel.settle();
    }
    await panel.storage("synchronSessionId");
    panel.release();
    await panel.settle();
    await panel.settle();
    assert.deepEqual(panel.requests().filter((request) => !request.startsWith("GET ")), [], press);
    assert.ok(
      panel.output().endsWith(`${press} -> 0 NOT_SENT\n\nВходът в сайта се смени. Заявката не е изпратена.`),
      panel.output(),
    );
  }
});

test("requests whose looks overlap all go, the one asked first first, also beside the person's own sign-out", async (t) => {
  // One request, and Disconnect or Revoke (said yes to) while the read
  // before the first is on its way. The network answers the reads in the
  // order they were sent: neither request is left with its read always
  // taken over by the other's. The person's own sign-out or GitHub
  // Disconnect is no other person's sign-in: what they said yes to beside
  // it goes, and its answer shows.
  const firsts = [
    ["GET /api/todos", (panel) => panel.run("GET", "/api/todos")],
    [
      "POST /api/github/disconnect",
      async (panel) => {
        panel.window.document.getElementById("githubDisconnectBtn").click();
        await panel.settle();
      },
    ],
    ["POST /api/auth/logout", (panel) => panel.run("POST", "/api/auth/logout", "{}")],
  ];
  const seconds = [
    ["POST /api/google/disconnect", "googleDisconnectBtn"],
    ["POST /api/connections/revoke", "revokeConnectionBtn"],
  ];
  for (const [first, press] of firsts) {
    for (const [second, button] of seconds) {
      const name = `${first}, then ${second}`;
      let who = "member-a";
      const panel = await openPanel(t, {
        hold: (url) => url === "/api/auth/session",
        respond: (url) => {
          if (url === "/api/auth/session") return sessionAnswer(who);
          if (url === "/api/auth/logout") who = null;
          return null;
        },
      });
      // The first look of the page.
      panel.releaseFirst("/api/auth/session");
      await panel.settle();
      await press(panel);
      const doc = panel.window.document;
      doc.getElementById("grantIdInput").value = "grant-1";
      doc.getElementById(button).click();
      await panel.settle();
      await panel.settle();
      // The second joins the look of the first: one read for both.
      assert.deepEqual(
        panel.everything().filter((request) => request.endsWith(" /api/auth/session")),
        ["GET /api/auth/session"],
        name,
      );
      for (let reads = 0; reads < 8 && panel.releaseFirst("/api/auth/session"); reads += 1) {
        await panel.settle();
        await panel.settle();
        await panel.settle();
      }
      assert.deepEqual(
        panel.requests().filter((request) => request === first || request === second),
        [first, second],
        name,
      );
      if (second === "POST /api/connections/revoke") {
        const revoke = panel.sent.find(({ url }) => url === "/api/connections/revoke");
        assert.deepEqual(JSON.parse(revoke.body), { grantId: "grant-1" }, name);
      }
      assert.doesNotMatch(panel.output(), /NOT_SENT|NOT_SHOWN|Входът в сайта се смени|Не успях/u, name);
      assert.match(panel.output(), /-> 200 OK/u, name);
      // Both went on that one look (the second's turn came at once); only a
      // sign-out reads again, after its answer.
      assert.equal(
        panel.everything().filter((request) => request.endsWith(" /api/auth/session")).length,
        first === "GET /api/todos" ? 1 : 2,
        name,
      );
    }
  }

  // A request pressed while the look on the window's return is on its way
  // joins that look too.
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/auth/session",
    respond: (url) => (url === "/api/auth/session" ? sessionAnswer("member-a") : null),
  });
  panel.releaseFirst("/api/auth/session");
  await panel.settle();
  await panel.focus();
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.everything(), ["GET /api/auth/session"]);
  panel.releaseFirst("/api/auth/session");
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests(), ["GET /api/todos"]);
  assert.match(panel.output(), /GET \/api\/todos -> 200 OK/u);
});

test("requests go in the order asked, also when a newer look took the first one's look over before the second was asked", async (t) => {
  // The read before the first request is slow; another tab of the site
  // writes its storage (a newer look), and only then is Disconnect or
  // Revoke pressed: it joins that newer look, and so does the first once
  // its own read is taken over. The first goes first all the same, so a
  // Disconnect pressed after the person's own sign-out does not pass it,
  // and its answer shows.
  const firsts = [
    ["GET /api/todos", (panel) => panel.run("GET", "/api/todos")],
    [
      "POST /api/github/disconnect",
      async (panel) => {
        panel.window.document.getElementById("githubDisconnectBtn").click();
        await panel.settle();
      },
    ],
    ["POST /api/auth/logout", (panel) => panel.run("POST", "/api/auth/logout", "{}")],
  ];
  const seconds = [
    ["POST /api/google/disconnect", "googleDisconnectBtn"],
    ["POST /api/connections/revoke", "revokeConnectionBtn"],
  ];
  for (const [first, press] of firsts) {
    for (const [second, button] of seconds) {
      const name = `${first}, a newer look, then ${second}`;
      let who = "member-a";
      const panel = await openPanel(t, {
        hold: (url) => url === "/api/auth/session",
        respond: (url) => {
          if (url === "/api/auth/session") return sessionAnswer(who);
          if (url === "/api/auth/logout") who = null;
          return null;
        },
      });
      panel.releaseFirst("/api/auth/session");
      await panel.settle();
      await press(panel);
      await panel.storage("synchronSessionId");
      const doc = panel.window.document;
      doc.getElementById("grantIdInput").value = "grant-1";
      doc.getElementById(button).click();
      await panel.settle();
      await panel.settle();
      // The first request's read and the newer look's; the second joined
      // the newer look.
      assert.deepEqual(
        panel.everything().filter((request) => request.endsWith(" /api/auth/session")),
        ["GET /api/auth/session", "GET /api/auth/session"],
        name,
      );
      for (let reads = 0; reads < 8 && panel.releaseFirst("/api/auth/session"); reads += 1) {
        await panel.settle();
        await panel.settle();
        await panel.settle();
      }
      assert.deepEqual(
        panel.requests().filter((request) => request === first || request === second),
        [first, second],
        name,
      );
      assert.doesNotMatch(panel.output(), /NOT_SENT|NOT_SHOWN|Входът в сайта се смени|Не успях/u, name);
      assert.ok(panel.output().includes(`${second} -> 200 OK`), `${name}\n${panel.output()}`);
    }
  }

  // When that newer look cannot tell who is signed in, the GitHub
  // Disconnect asked first still goes (a sign-out goes all the same); the
  // Disconnect asked after it does not, though the sign-out let go what was
  // hidden before it was sent: another tab may have signed another person
  // in.
  let read = 0;
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/auth/session",
    respond: (url) => {
      if (url !== "/api/auth/session") return null;
      read += 1;
      return read === 1 ? sessionAnswer("member-a") : NO_ANSWER;
    },
  });
  panel.releaseFirst("/api/auth/session");
  await panel.settle();
  const doc = panel.window.document;
  doc.getElementById("githubDisconnectBtn").click();
  await panel.settle();
  await panel.storage("synchronSessionId");
  doc.getElementById("googleDisconnectBtn").click();
  for (let reads = 0; reads < 8 && panel.releaseFirst("/api/auth/session"); reads += 1) {
    await panel.settle();
    await panel.settle();
    await panel.settle();
  }
  assert.deepEqual(
    panel.requests().filter((request) => request.startsWith("POST ")),
    ["POST /api/github/disconnect"],
  );
});

test("a request whose read stalls goes on the next look, and nothing goes for whoever signs in after", async (t) => {
  // „Изпълни“, and the read before it stalls (the server ends it only after
  // its time limit). The person looks at another tab and back: that newer
  // look decides for the request, and it goes at once. Google Disconnect,
  // said yes to, goes too, for the same person. Then another person signs
  // in in another tab: whether or not the panel notices before the stalled
  // read ends, nothing goes for them.
  for (const noticed of [true, false]) {
    let who = "member-a";
    let holdNext = false;
    const reached = [];
    const panel = await openPanel(t, {
      hold: (url) => {
        if (url !== "/api/auth/session" || !holdNext) return false;
        holdNext = false;
        return true;
      },
      respond: (url) => {
        if (url === "/api/auth/session") return sessionAnswer(who);
        if (url === "/memory/profile" || url === "/api/google/disconnect") reached.push(`${url} for ${who}`);
        return null;
      },
    });
    holdNext = true;
    await panel.run("POST", "/memory/profile", '{ "sessionId": "sess-control-panel", "fact": "Лична тайна на A" }');
    assert.deepEqual(reached, []);
    await panel.hide();
    await panel.seen();
    assert.deepEqual(reached, ["/memory/profile for member-a"]);
    panel.window.document.getElementById("googleDisconnectBtn").click();
    await panel.settle();
    await panel.settle();
    const went = ["/memory/profile for member-a", "/api/google/disconnect for member-a"];
    assert.deepEqual(reached, went);
    who = "member-b";
    if (noticed) {
      await panel.hide();
      await panel.seen();
      assert.match(panel.output(), /^Входът в сайта се смени/u);
    }
    panel.release();
    for (let ticks = 0; ticks < 6; ticks += 1) await panel.settle();
    assert.deepEqual(reached, went, `noticed: ${noticed}`);
  }
});

test("a request that waits for its turn does not go once a newer look finds another person signed in", async (t) => {
  // B signed in where the panel did not hear it. „Изпълни“: its look notices
  // B, and the cards are read again for B, slowly. Meanwhile B presses
  // Google Disconnect and says yes: its look names B, and it waits for the
  // turn of the request asked before it. Before that turn comes, C signs in
  // in another tab and the panel notices: what B asked for does not go for
  // C.
  let who = "member-a";
  let holdCards = false;
  const reached = [];
  const panel = await openPanel(t, {
    hold: (url) => holdCards && ["/api/google/status", "/api/github/status", "/api/connections"].includes(url),
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/google/disconnect") reached.push(`${url} for ${who}`);
      return null;
    },
  });
  who = "member-b";
  holdCards = true;
  await panel.run("POST", "/api/todos", '{ "text": "Нова задача" }');
  assert.equal(panel.output(), "Входът в сайта се смени.");
  holdCards = false;
  panel.window.document.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(reached, []);
  who = "member-c";
  await panel.storage("synchronSessionId");
  const sessionReads = () => panel.everything().filter((request) => request === "GET /api/auth/session").length;
  const readsBefore = sessionReads();
  panel.release();
  for (let ticks = 0; ticks < 6; ticks += 1) await panel.settle();
  assert.deepEqual(reached, []);
  assert.deepEqual(panel.requests().filter((request) => request.startsWith("POST ")), []);
  // The change the panel noticed already stops it: it reads nothing again.
  assert.equal(sessionReads(), readsBefore);
  assert.ok(
    panel.output().endsWith("POST /api/google/disconnect -> 0 NOT_SENT\n\nВходът в сайта се смени. Заявката не е изпратена."),
    panel.output(),
  );
});

test("a refusal on a look that cannot tell hides the kept answer at once, also beside a request whose read stalled", async (t) => {
  // The read before „Изпълни“ stalls; the window is used again (a newer
  // look, which decides for that request too). Google Disconnect is pressed
  // then, and its look reads one person and then another: it does not go,
  // and the person's answer is hidden at once, not only once the stalled
  // read ends.
  const reads = [];
  let holdNext = false;
  const panel = await openPanel(t, {
    hold: (url) => {
      if (url !== "/api/auth/session" || !holdNext) return false;
      holdNext = false;
      return true;
    },
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(reads.shift() ?? "member-a");
      if (url === "/api/todos") return textAnswer({ todos: ["Лична тайна на A"] });
      return null;
    },
  });
  holdNext = true;
  await panel.run("POST", "/api/todos", '{ "text": "Лична тайна на A" }');
  await panel.focus();
  assert.match(panel.output(), /POST \/api\/todos -> 200 OK[\s\S]*Лична тайна на A/u);
  reads.push("member-b", "member-c");
  panel.window.document.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  const refused = `Не успях да проверя кой е влязъл в сайта, затова последният отговор е скрит. Провери пак\n\nЗаявката POST /api/google/disconnect не е изпратена: ${UNSURE_HIDDEN}`;
  assert.equal(panel.output(), refused);
  panel.release();
  for (let ticks = 0; ticks < 6; ticks += 1) await panel.settle();
  assert.equal(panel.output(), refused);
  assert.deepEqual(panel.requests().filter((request) => request.startsWith("POST ")), ["POST /api/todos"]);
});

test("a burst of newer looks decides nothing for a request: the newest look does, also for a sign-out, GitHub Disconnect or an account delete", async (t) => {
  // Every read of who is signed in is slow. The person says yes to GitHub
  // Disconnect, or sends an account delete, a sign-out or a read from the
  // console. While the read before it is on its way, another tab of the
  // site writes its storage and the panel's window is used again three
  // times: each newer look takes the one before over at once. The reads
  // answer in the order sent. When nobody else has signed in, the request
  // goes; when another person signed in meanwhile, nothing goes for them.
  const presses = [
    [
      "POST /api/github/disconnect",
      async (panel) => {
        panel.window.document.getElementById("githubDisconnectBtn").click();
        await panel.settle();
      },
    ],
    ["POST /api/account/delete", (panel) => panel.run("POST", "/api/account/delete", '{ "confirm": "ИЗТРИЙ" }')],
    ["POST /api/auth/logout", (panel) => panel.run("POST", "/api/auth/logout", "{}")],
    ["GET /api/todos", (panel) => panel.run("GET", "/api/todos")],
  ];
  for (const [press, send] of presses) {
    for (const other of [null, "member-b"]) {
      const name = `${press}, ${other ?? "nobody else"} signed in`;
      const path = press.split(" ")[1];
      let who = "member-a";
      let holdReads = false;
      const reached = [];
      const panel = await openPanel(t, {
        hold: (url) => holdReads && url === "/api/auth/session",
        respond: (url) => {
          if (url === "/api/auth/session") return sessionAnswer(who);
          if (url === path) reached.push(`${url} for ${who}`);
          return null;
        },
      });
      holdReads = true;
      await send(panel);
      if (other) who = other;
      await panel.storage("synchronSessionId");
      for (let looks = 0; looks < 3; looks += 1) await panel.focus();
      assert.deepEqual(reached, [], name);
      for (let reads = 0; reads < 12 && panel.releaseFirst("/api/auth/session"); reads += 1) {
        await panel.settle();
        await panel.settle();
        await panel.settle();
      }
      if (other) {
        assert.deepEqual(reached, [], name);
        assert.ok(
          panel.output().endsWith(`${press} -> 0 NOT_SENT\n\nВходът в сайта се смени. Заявката не е изпратена.`),
          `${name}\n${panel.output()}`,
        );
      } else {
        assert.deepEqual(reached, [`${path} for member-a`], name);
        assert.doesNotMatch(panel.output(), /NOT_SENT|Не успях/u, name);
      }
    }
  }
});

test("a request whose turn comes after the request before it read the cards looks again: nothing goes for whoever signed in meanwhile", async (t) => {
  // B signed in where the panel did not hear it. „Изпълни“: its look notices
  // B, and the cards are read again for B, slowly. B says yes to Google
  // Disconnect: its look names B, and it waits for the turn of the request
  // asked before it. B leaves the panel's tab, and C signs in in another
  // tab, which the panel does not hear (a sign-in writes nothing to the
  // site's storage). Once the cards are read, the Disconnect looks again:
  // it does not go for C. When nobody else signed in, it goes for B.
  for (const other of ["member-c", null]) {
    let who = "member-a";
    let holdCards = false;
    const reached = [];
    const panel = await openPanel(t, {
      hold: (url) => holdCards && ["/api/google/status", "/api/github/status", "/api/connections"].includes(url),
      respond: (url) => {
        if (url === "/api/auth/session") return sessionAnswer(who);
        if (url === "/api/google/disconnect") reached.push(`${url} for ${who}`);
        return null;
      },
    });
    who = "member-b";
    holdCards = true;
    await panel.run("POST", "/api/todos", '{ "text": "Нова задача" }');
    assert.equal(panel.output(), "Входът в сайта се смени.");
    holdCards = false;
    panel.window.document.getElementById("googleDisconnectBtn").click();
    await panel.settle();
    await panel.settle();
    assert.deepEqual(reached, []);
    await panel.hide();
    if (other) who = other;
    panel.release();
    for (let ticks = 0; ticks < 8; ticks += 1) await panel.settle();
    if (other) {
      assert.deepEqual(reached, []);
      assert.ok(
        panel.output().endsWith("POST /api/google/disconnect -> 0 NOT_SENT\n\nВходът в сайта се смени. Заявката не е изпратена."),
        panel.output(),
      );
    } else {
      assert.deepEqual(reached, ["/api/google/disconnect for member-b"]);
    }
  }
});

test("a request its look did not send stays not sent when its turn comes after the request before it read the cards", async (t) => {
  // B signed in where the panel did not hear it. „Изпълни“: its look notices
  // B, and the cards are read again for B, slowly. B says yes to Google
  // Disconnect, and its look cannot tell (one read names C, the next one
  // D): it is not sent, and that holds once its turn comes, although a read
  // then would name B again.
  let who = "member-a";
  let holdCards = false;
  const reads = [];
  const reached = [];
  const panel = await openPanel(t, {
    hold: (url) => holdCards && ["/api/google/status", "/api/github/status", "/api/connections"].includes(url),
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(reads.shift() ?? who);
      if (url === "/api/google/disconnect") reached.push(`${url} for ${who}`);
      return null;
    },
  });
  who = "member-b";
  holdCards = true;
  await panel.run("POST", "/api/todos", '{ "text": "Нова задача" }');
  assert.equal(panel.output(), "Входът в сайта се смени.");
  holdCards = false;
  reads.push("member-c", "member-d");
  panel.window.document.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(reached, []);
  panel.release();
  for (let ticks = 0; ticks < 8; ticks += 1) await panel.settle();
  assert.deepEqual(reached, []);
  assert.ok(
    panel
      .output()
      .endsWith("POST /api/google/disconnect -> 0 NOT_SENT\n\nНе успях да проверя кой е влязъл в сайта, затова заявката не е изпратена. Опитай пак."),
    panel.output(),
  );
});

test("a look while the read after a sign-out from the panel is on its way compares with whom that read names", async (t) => {
  // The person signs out from the console. Before the read after it is
  // back, the window is used again and Google Disconnect is pressed: both
  // compare with nobody signed in, as that read says, not with the person
  // before, so the sign-out is not taken for another person's sign-in.
  let who = "member-a";
  let holdNext = false;
  const panel = await openPanel(t, {
    hold: (url) => {
      if (url !== "/api/auth/session" || !holdNext) return false;
      holdNext = false;
      return true;
    },
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/auth/logout") {
        who = null;
        holdNext = true;
        return textAnswer({ authenticated: false });
      }
      if (url === "/api/google/disconnect") {
        return { ok: false, status: 401, statusText: "Unauthorized", text: async () => '{"error":"AUTH_REQUIRED"}' };
      }
      return null;
    },
  });
  await panel.run("POST", "/api/auth/logout", "{}");
  assert.match(panel.output(), /POST \/api\/auth\/logout -> 200 OK/u);
  await panel.focus();
  panel.window.document.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.match(panel.output(), /POST \/api\/auth\/logout -> 200 OK/u);
  assert.deepEqual(panel.requests(), ["POST /api/auth/logout"]);
  panel.release();
  for (let i = 0; i < 4; i += 1) await panel.settle();
  assert.deepEqual(
    panel.requests().filter((request) => request.startsWith("POST ")),
    ["POST /api/auth/logout", "POST /api/google/disconnect"],
  );
  assert.match(panel.output(), /POST \/api\/google\/disconnect -> 401 Unauthorized[\s\S]*AUTH_REQUIRED/u);
  assert.doesNotMatch(panel.output(), /Входът в сайта се смени|NOT_SENT/u);
});

test("before a request goes, the panel reads who is signed in: nothing of the person before goes out or stays", async (t) => {
  let who = "member-a";
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/account/export") return dataCopyAnswer(window);
      if (url === "/api/connections") {
        const body = JSON.stringify({ grants: [{ grantId: `grant-of-${who}` }] });
        return { ok: true, status: 200, statusText: "OK", text: async () => body };
      }
      return null;
    },
  });
  const freed = [];
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  const doc = panel.window.document;
  assert.match(panel.cards()[2], /grant-of-member-a/u);
  await panel.run("GET", "/api/account/export");
  // A types a message and a grant id, then signs out in the window beside
  // the panel, and B signs in there; the panel is never hidden.
  doc.getElementById("requestMethod").value = "POST";
  doc.getElementById("requestPath").value = "/chat/chat";
  doc.getElementById("requestBody").value = '{ "message": "Лична тайна на A" }';
  doc.getElementById("grantIdInput").value = "grant-of-member-a";
  who = "member-b";
  panel.all.length = 0;
  doc.getElementById("requestForm").requestSubmit();
  await panel.settle();
  await panel.settle();
  // Two reads say it is B: A's message is not sent for B, and A's answer,
  // file, console and grant id go; the cards are read for B.
  assert.deepEqual(panel.everything(), [
    "GET /api/auth/session",
    "GET /api/auth/session",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);
  assert.equal(panel.link(), null);
  assert.deepEqual(freed, ["blob:https://novariumai.com/1"]);
  assert.match(
    panel.output(),
    /POST \/chat\/chat -> 0 NOT_SENT\n\nВходът в сайта се смени, затова последният отговор и файлът са махнати\. Заявката не е изпратена\.$/u,
  );
  assert.deepEqual(panel.console(), ["GET", "/health", ""]);
  assert.equal(doc.getElementById("grantIdInput").value, "");
  assert.match(panel.cards()[2], /grant-of-member-b/u);
  assert.ok(!panel.sent.some(({ url }) => url === "/chat/chat"));
  // B's own request then goes.
  panel.sent.length = 0;
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.requests(), ["GET /api/todos"]);
});

test("the panel looks again when its window is used again and when another tab of the site writes its storage", async (t) => {
  let who = "member-a";
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  await panel.run("GET", "/api/account/export");
  panel.all.length = 0;
  // What the site keeps for other things is no sign-in or sign-out.
  await panel.storage("novariumTheme");
  assert.deepEqual(panel.everything(), []);
  // The site writes its chat number when it starts or opens a chat...
  await panel.storage("synchronSessionId");
  assert.deepEqual(panel.everything(), ["GET /api/auth/session"]);
  assert.ok(panel.link(), "the same person keeps the copy");
  // ...and when it signs out: once before the sign-out request (the server
  // still says A), and again when the signed-out site loads.
  await panel.storage("synchronSessionId");
  assert.ok(panel.link());
  who = null;
  await panel.storage("synchronSessionId");
  assert.equal(panel.link(), null);
  assert.equal(panel.output(), "Входът в сайта се смени, затова последният отговор и файлът са махнати.");
  // A sign-in there writes nothing: a window beside the site's is looked at
  // again when it is used again.
  who = "member-b";
  await panel.focus();
  await panel.run("GET", "/api/account/export");
  assert.ok(panel.link());
  // Deleting the account there empties the site's storage.
  who = null;
  await panel.storage(null);
  assert.equal(panel.link(), null);
  assert.equal(panel.output(), "Входът в сайта се смени, затова последният отговор и файлът са махнати.");
});

test("the owner is one person signed in with GitHub or with Google only, and one odd read takes nothing away", async (t) => {
  const queue = [];
  let session = sessionAnswer("radostinvgeorgiev-commits", "owner");
  const freed = [];
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return queue.shift() ?? session;
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = (url) => freed.push(url);
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  const shown = panel.output();
  assert.ok(panel.link());
  // Signed in with Google only, the owner has another id.
  session = sessionAnswer("uid-of-the-owner", "owner");
  await panel.seen();
  assert.equal(panel.output(), shown);
  // One read that says nobody, then the owner again: no sign-out.
  queue.push(sessionAnswer(null));
  await panel.seen();
  assert.equal(panel.output(), shown);
  // One read that says someone else and one with no answer: hidden, not
  // let go, until a look says it is the owner.
  queue.push(sessionAnswer("member-x"), NO_ANSWER);
  await panel.seen();
  assert.equal(panel.link(), null);
  assert.match(panel.output(), /^Не успях да проверя кой е влязъл в сайта/u);
  await panel.checkAgain();
  assert.equal(panel.output(), shown);
  assert.deepEqual(freed, [], "the paid video stays to be saved");
  // A request does not go while the reads disagree, and says so.
  queue.push(sessionAnswer("member-x"), NO_ANSWER);
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.requests(), ["POST /api/videos"]);
  assert.equal(panel.link(), null);
  await panel.checkAgain();
  assert.equal(panel.output(), `${shown}\n\nЗаявката GET /api/todos не е изпратена: ${UNSURE_HIDDEN}`);
});

test("a request with nothing kept goes when the server cannot say who is signed in, but not when its reads disagree", async (t) => {
  const queue = [];
  const panel = await openPanel(t, {
    respond: (url) => (url === "/api/auth/session" ? (queue.shift() ?? sessionAnswer("member-a")) : null),
  });
  // No answer: the person using the panel goes on.
  queue.push(NO_ANSWER);
  await panel.run("GET", "/health/status");
  assert.deepEqual(panel.requests(), ["GET /health/status"]);
  panel.window.document.getElementById("clearResponseBtn").click();
  // One read says someone else and the next does not say the same.
  queue.push(sessionAnswer("member-b"), NO_ANSWER);
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.requests(), ["GET /health/status"]);
  assert.match(
    panel.output(),
    /GET \/api\/todos -> 0 NOT_SENT\n\nНе успях да проверя кой е влязъл в сайта, затова заявката не е изпратена\. Опитай пак\.$/u,
  );
  await panel.run("GET", "/api/todos");
  assert.deepEqual(panel.requests(), ["GET /health/status", "GET /api/todos"]);
});

test("a noticed change says what it took away", async (t) => {
  let who = "member-a";
  const panel = await openPanel(t, {
    respond: (url, window) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  const doc = panel.window.document;
  const change = async (to) => {
    who = to;
    await panel.seen();
    return panel.output();
  };
  await panel.run("GET", "/api/todos");
  assert.equal(await change("member-b"), "Входът в сайта се смени, затова последният отговор е махнат.");
  // A click that loads a request leaves the file and no answer.
  await panel.run("GET", "/api/account/export");
  [...doc.querySelectorAll(".endpoint-button")].find((button) => button.textContent === "GET/api/todos").click();
  assert.equal(await change("member-c"), "Входът в сайта се смени, затова файлът е махнат.");
  assert.equal(await change("member-d"), "Входът в сайта се смени.");
});

test("after a sign-in from the panel, only an answer of the server says who it is", async (t) => {
  let session = sessionAnswer(null);
  // The read after the sign-in waits; the one before it does not.
  let reads = null;
  const panel = await openPanel(t, {
    hold: (url) => {
      if (url !== "/api/auth/session" || reads === null) return false;
      reads += 1;
      return reads === 2;
    },
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      // The server signs the person in.
      if (url === "/api/auth/login") session = sessionAnswer("member-a");
      if (url === "/api/account/export") return dataCopyAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  const doc = panel.window.document;
  reads = 0;
  await panel.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "x" }');
  assert.match(panel.output(), /POST \/api\/auth\/login -> 200 OK/u);
  // While the read after the sign-in is on its way, nothing waits for an
  // answer: „Изпълни“ is on, and leaving loses nothing.
  assert.equal(doc.getElementById("runBtn").disabled, false);
  assert.equal(panel.asksBeforeUnload(), false);
  // Meanwhile A signs out in another tab and B signs in there, and the
  // page is seen: that newer look says it is B, and the older read (which
  // still says A) does not undo it.
  reads = null;
  session = sessionAnswer("member-b");
  await panel.seen();
  panel.release();
  await panel.settle();
  await panel.run("GET", "/api/account/export");
  assert.ok(panel.link(), "B's copy is made");
  await panel.seen();
  assert.ok(panel.link(), "and stays for B");

  // A sign-out whose read gets no answer: the page still compares with the
  // person before, so the next person's look takes the answer away.
  session = NO_ANSWER;
  await panel.run("POST", "/api/auth/logout", "{}");
  assert.match(panel.output(), /POST \/api\/auth\/logout -> 200 OK/u);
  session = sessionAnswer("member-c");
  await panel.seen();
  assert.equal(panel.output(), "Входът в сайта се смени, затова последният отговор е махнат.");
});

test("after a sign-in from the panel, the person the server names is the page's person", async (t) => {
  let session = sessionAnswer(null);
  const panel = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/auth/login") session = sessionAnswer("member-b");
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  panel.window.URL.revokeObjectURL = () => {};
  await panel.run("POST", "/api/auth/login", '{ "email": "b@example.com", "password": "x" }');
  await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  assert.ok(panel.requests().includes("POST /api/videos"));
  // Seen again while the video is made: the same person, so it is shown.
  await panel.seen();
  panel.release();
  await panel.settle();
  await panel.settle();
  assert.match(panel.output(), /POST \/api\/videos -> 200 OK[\s\S]*Свали novarium-file\.mp4$/u);
});

test("the panel reads who is signed in when it opens, so the next person gets the cards read again", async (t) => {
  let who = "member-a";
  const panel = await openPanel(t, {
    respond: (url) => {
      if (url === "/api/auth/session") return sessionAnswer(who);
      if (url === "/api/connections") {
        const body = JSON.stringify({ grants: [{ grantId: `grant-of-${who}` }] });
        return { ok: true, status: 200, statusText: "OK", text: async () => body };
      }
      return null;
    },
  });
  assert.match(panel.cards()[2], /grant-of-member-a/u);
  // B signs in elsewhere before anything is sent from the panel.
  who = "member-b";
  await panel.seen();
  assert.match(panel.cards()[2], /grant-of-member-b/u);
  assert.equal(panel.output(), "Входът в сайта се смени.");
});

test("every answer comes from the server, never from the browser's memory", async (t) => {
  // Back or Forward loads the panel again, and the browser would give its
  // reads (the cards, who is signed in) as they were for the person before.
  const panel = await openPanel(t);
  await panel.run("GET", "/api/todos");
  await panel.run("POST", "/api/todos", '{ "text": "Купи мляко" }');
  assert.ok(panel.modes.length >= 8, String(panel.modes.length));
  assert.deepEqual([...new Set(panel.modes)], ["no-store"]);
});

test("GitHub Disconnect stays off until its card is read, and while another request runs", async (t) => {
  const panel = await openPanel(t, {
    hold: (url) => ["/api/github/status", "/api/google/disconnect", "/api/todos"].includes(url),
  });
  const doc = panel.window.document;
  const github = doc.getElementById("githubDisconnectBtn");
  github.click();
  await panel.settle();
  await panel.settle();
  // Answered at once; the cards are read again, and the GitHub one waits.
  assert.deepEqual(panel.requests(), [
    "POST /api/github/disconnect",
    "GET /api/google/status",
    "GET /api/github/status",
    "GET /api/connections",
  ]);
  assert.equal(github.disabled, true, "no second Disconnect while its card is read");
  // A Google Disconnect goes meanwhile. When the GitHub card has been read,
  // its button stays off while the Google one runs.
  doc.getElementById("googleDisconnectBtn").click();
  await panel.settle();
  await panel.settle();
  assert.deepEqual(panel.requests().slice(4), ["POST /api/google/disconnect"]);
  panel.releaseWhere("/api/github/status");
  await panel.settle();
  await panel.settle();
  assert.equal(github.disabled, true, "off while the Google Disconnect runs");
  panel.releaseWhere("/api/google/disconnect");
  await panel.settle();
  await panel.settle();
  assert.equal(github.disabled, false);
  // Turned on by force while a request runs, its click still sends
  // nothing: a sign-out waits for the answers on their way.
  await panel.run("GET", "/api/todos");
  github.disabled = false;
  github.click();
  await panel.settle();
  assert.equal(panel.asked.length, 2, "no question either");
  assert.equal(panel.requests().filter((request) => request === "POST /api/github/disconnect").length, 1);
  panel.release();
  await panel.settle();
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
  // Leaving the page blanks a password at any depth; a body that is no
  // JSON and gives a password goes whole.
  const doc = panel.window.document;
  body.value = '{ "user": { "Password": "hunter2" }, "note": "остава" }';
  doc.getElementById("googleConnectBtn").click();
  assert.deepEqual(JSON.parse(body.value), { user: { Password: "" }, note: "остава" });
  body.value = '{ "password": "hunter2"';
  doc.getElementById("githubConnectBtn").click();
  assert.equal(body.value, "");
  assert.equal(panel.left.length, 2);

  // The box is cleared as the request goes, not when its answer comes, and
  // so is any key with "password" in its name.
  const slow = await openPanel(t, { hold: (url) => url === "/api/auth/login" });
  const slowBox = slow.window.document.getElementById("requestBody");
  await slow.run("POST", "/api/auth/login", '{ "email": "a@example.com", "password": "hunter2" }');
  assert.deepEqual(JSON.parse(slowBox.value), { email: "a@example.com", password: "" });
  slow.release();
  await slow.settle();
  const change = await openPanel(t, { hold: (url) => url === "/api/account/password" });
  const changeBox = change.window.document.getElementById("requestBody");
  await change.run("POST", "/api/account/password", '{ "currentPassword": "old1", "newPassword": "new2" }');
  assert.deepEqual(JSON.parse(change.sent[0].body), { currentPassword: "old1", newPassword: "new2" });
  assert.deepEqual(JSON.parse(changeBox.value), { currentPassword: "", newPassword: "" });
  change.release();
  await change.settle();
});

test("a typed password leaves the box when the page is not seen, and stays while its request is not sent", async (t) => {
  // Another tab, Back or Forward would bring it back for the next person.
  const panel = await openPanel(t);
  const body = panel.window.document.getElementById("requestBody");
  body.value = '{ "email": "a@example.com", "password": "hunter2" }';
  await panel.hide();
  assert.deepEqual(JSON.parse(body.value), { email: "a@example.com", password: "" });
  await panel.seen();
  body.value = '{ "currentPassword": "old1" }';
  await panel.hide({ back: true });
  assert.deepEqual(JSON.parse(body.value), { currentPassword: "" });
  await panel.seen({ back: true });
  // A key in letters as wide as a character.
  body.value = '{ "email": "a@example.com", "ｐａｓｓｗｏｒｄ": "hunter2" }';
  await panel.hide();
  assert.deepEqual(JSON.parse(body.value), { email: "a@example.com", ｐａｓｓｗｏｒｄ: "" });
  await panel.seen();
  const BACKSLASH = String.fromCharCode(92);
  // A body that is no JSON goes whole only when it gives a password, not
  // when it only names the word: a task being typed stays. Quotes a phone
  // types (an iPhone turns " into “ ”), Bulgarian quotes and quotes escaped
  // in code give a password all the same.
  for (const [typed, left] of [
    ['{ "task": "Оправи password reset страницата:\n1. бутонът не работи', null],
    ["„Оправи password reset страницата“, после „Изход“", null],
    ["It's the password reset page's bug", null],
    ['{ "password": "hunter2"', ""],
    ['{ "task": "x", "newPassword": "hunter2"', ""],
    ['{ "task": "x", "passwordConfirm": "hunter2"', ""],
    ["password=hunter2", ""],
    ["{“email”: “a@example.com”, “password”: “hunter2”}", ""],
    ["{‘email’: ‘a@example.com’, ‘password’: ‘hunter2’}", ""],
    ["{„email“: „a@example.com“, „password“: „hunter2“}", ""],
    [String.raw`{\"email\":\"a@example.com\",\"password\":\"hunter2\"}`, ""],
    [String.raw`{\\\"password\\\":\\\"hunter2\\\"}`, ""],
    [String.raw`"{\"email\": \"a@example.com\", \"password\": \"hunter2\"}"`, ""],
    ['{ "task": "x", "password confirmation": "hunter2"', ""],
    ['{ "task": "x", "password.new": "hunter2"', ""],
    ['{ "task": "x", "password ": "hunter2" }x', ""],
    ['{ "task": "x", "password" "hunter2" }', ""],
    ["curl -X POST /api/auth/login --password hunter2", ""],
    // Names without quotes, and a piece of a JSON text, plain or escaped.
    ["password_confirmation: hunter2", ""],
    ["password-confirmation: hunter2", ""],
    ["password.new=hunter2", ""],
    ['password": "hunter2"', ""],
    [String.raw`password\": \"hunter2\"`, ""],
    // A quoted name counts only where a key starts: at the start of a line,
    // or after "{" or ",".
    ['"password confirmation": hunter2', ""],
    ['email: a@example.com\n"password confirmation": hunter2', ""],
    ['{ "password confirmation": "hunter2"', ""],
    // A quoted button name in a task, and a value that ends a line, are no
    // key. Nor is a quoted name at the start of a line before a dash.
    ['{ "task": "Оправи бутона „Reset password“"', null],
    [`{ "task": "Оправи бутона 'Reset password'"`, null],
    ['{ "task": "Добави линк „Забравена парола (password)“", "note": "до петък"', null],
    [`{ "task": "Check the user's password"\n  "note": "x" }`, null],
    ["„Забравена парола (password)“ — бутонът не работи", null],
    // The dash a phone or a document makes of "--".
    ["curl -X POST /api/auth/login —password hunter2", ""],
    ["curl -X POST /api/auth/login –password hunter2", ""],
    ["curl -X POST /api/auth/login ‒password hunter2", ""],
    ["user[password—confirm]=hunter2", ""],
    // Form fields (curl -d, and as the browser shows and sends them).
    ["user[email]=a@example.com&user[password]=hunter2", ""],
    ["user[email]: a@example.com\nuser[password]: hunter2", ""],
    ["password[confirm]=hunter2", ""],
    ["user%5Bemail%5D=a%40example.com&user%5Bpassword%5D=hunter2", ""],
    // What a Chinese keyboard types, also with letters as wide as a
    // character.
    ["{“email”：“a@example.com”，“password”：“hunter2”}", ""],
    ["{「email」：「a@example.com」，「password」：「hunter2」}", ""],
    ["{『password』: 『hunter2』}", ""],
    ["{＂password＂: ＂hunter2＂}", ""],
    ["password＝hunter2", ""],
    ["ｐａｓｓｗｏｒｄ＝ｈｕｎｔｅｒ２", ""],
    ["｛＂ｅｍａｉｌ＂：＂ａ＠ｅｘａｍｐｌｅ．ｃｏｍ＂，＂ｐａｓｓｗｏｒｄ＂：＂ｈｕｎｔｅｒ２＂｝", ""],
    ["user【email】=a@example.com&user【password】=hunter2", ""],
    ["password【confirm】=hunter2", ""],
    // A password set in code.
    ["data['password'] = 'hunter2'", ""],
    ['config["password"] = "hunter2"', ""],
    ["data[ 'password' ] = 'hunter2'", ""],
    ['$config[ "password" ] = "hunter2";', ""],
    ['const body = { ["password"]: "hunter2" };', ""],
    // The option at the start, or after a quote; a dash between two words,
    // or a list of buttons after a comma, is no option and no key.
    ["—password hunter2", ""],
    ["--password hunter2 --user a@example.com", ""],
    ['["--user", "a@example.com", "--password", "hunter2"', ""],
    ["[“—user”, “a@example.com”, “—password”, “hunter2”]", ""],
    ['{ "task": "Fix the login page—password reset fails on Safari"', null],
    ['{ "task": "Fix the login page--password reset"', null],
    ['{ "text": "Вход–password reset страницата"', null],
    ['{ "task": "Pages 3–password reset"', null],
    ['{ "task": "Pages 3--password reset"', null],
    ['{ "task": "Провери бутоните „Вход“, „Reset password“"', null],
    ['{ "task": "Check the “Sign in”, “Reset password”"', null],
    // Right after a letter of a script written without spaces (Chinese,
    // Japanese, Thai, Lao, Khmer, Burmese) the option counts, also with the
    // dash a phone makes of "--" or the wide "－－"; the Chinese dash „——“
    // between two words is none, nor is a dash after a mark on a letter
    // (Hindi, Arabic).
    ["｛“task”：“连接测试数据库时加上--password hunter2”｝", ""],
    ["パスワードは--password hunter2で指定", ""],
    ["加上—password hunter2", ""],
    ["加上－－password hunter2", ""],
    ["接続テスト--password hunter2", ""],
    ["ใช้--password hunter2", ""],
    ["ໃຊ້--password hunter2", ""],
    ["ប្រើ--password hunter2", ""],
    ["သုံး--password hunter2", ""],
    ["mysql -u root ——password hunter2", ""],
    ['{ "task": "登录页面——password重置失败"', null],
    ['{ "task": "Fix the login page——password reset"', null],
    ['{ "task": "लॉगिन वाले पन्ने—password reset ठीक करो', null],
    ['{ "task": "लॉगिन वाले पन्ने--password reset ठीक करो', null],
    ['{ "task": "صفحةِ—password reset', null],
    // Before "--" a typographic dash is no part of a word (the Chinese dash
    // „——“ that brings in the option, a closed em dash, en dash or figure
    // dash), and nor are ´ typed as a quote and an emoji with its variation
    // selector; three hyphens are a dash as LaTeX writes it, and a hyphen
    // before a typographic dash is a dash too. A button name in brackets
    // before ":" or "=>", a key compared in brackets, or a key in brackets
    // without "password" in it, gives no password.
    ["需要加一个参数——--password hunter2，否则连不上", ""],
    ["Pass it inline—--password hunter2—then run the dump", ""],
    ["Hänge –--password hunter2– an den Befehl an", ""],
    ["Run it with ‒--password hunter2 once more", ""],
    ["Füge ´--password hunter2´ an den mysql-Befehl an", ""],
    ["mysql ´—password hunter2´", ""],
    ["\u26A0\uFE0F--password hunter2", ""],
    ['{ "task": "Fix the login page---password reset"', null],
    ['{ "task": "Fix the login page-—password reset"', null],
    ['{ "task": "Click [ “Reset password” ]: nothing happens"', null],
    ['{ "task": "Click [ “Reset password” ] => nothing happens"', null],
    ["if ( $_POST[ 'password' ] === '' ) {", null],
    ["$user[ 'name' ] = 'Bob'; // then the password reset page", null],
    // A key in brackets with spaces is set also through .value, [0] or []
    // after the brackets, and not when it is compared there; a mark after a
    // typographic dash changes nothing. A Greek Ι or ι is a letter, so a
    // dash right after it joins two words.
    ['form.elements[ "password" ].value = "hunter2";', ""],
    ["document.forms[ 0 ][ 'password' ].value = 'hunter2'", ""],
    ["data[ 'password' ][0] = 'hunter2'", ""],
    ["$_POST[ 'password' ][] = 'hunter2';", ""],
    ["form[ 'password' ][0].$viewValue = 'hunter2'", ""],
    ["mysql —\u0301--password hunter2", ""],
    ["if ( $_POST[ 'password' ][0] === '' ) {", null],
    ['if (form.elements[ "password" ].value == "") {', null],
    ['{ "task": "Φάση ΙΙ—password reset στο Safari', null],
    ['{ "task": "Κεφάλαιο ΙΙΙ--password reset', null],
    ['{ "task": "Βήμα ι—password reset', null],
    // An index with spaces or a name in it, and a property with a digit or _
    // in its name, are steps too.
    ['data[ "password" ][ 0 ] = "hunter2";', ""],
    ["$_POST[ 'password' ][ $i ] = 'hunter2';", ""],
    ["settings[ 'password' ][ key ] = 'hunter2'", ""],
    ["form[ 'password' ].new_value = 'hunter2'", ""],
    ["form[ 'password' ].value2 = 'hunter2'", ""],
    // Any sign but a quote or "]" in an index, more than one index, an index
    // after a property, and no space before "=".
    ["$_POST[ 'password' ][ $i - 1 ] = 'hunter2';", ""],
    ["settings[ 'password' ][ obj.key ] = 'hunter2'", ""],
    ["data[ 'password' ][ 0 ][ 1 ] = 'hunter2'", ""],
    ["form[ 'password' ].values[ 0 ] = 'hunter2'", ""],
    ["data[ 'password' ]='hunter2'", ""],
    // A name in quotes before "=>", after a quote or a dot, with a dash in
    // it, or with spaces before "="; a quoted name with spaces in it at the
    // start of a line after spaces, or after a comma; an option right after
    // a letter of a script written without spaces, after an en dash or a
    // figure dash.
    ["$data = ['password' => 'hunter2'];", ""],
    ["curl -X POST /api/auth/login -d 'password=hunter2'", ""],
    ["spring.datasource.password=hunter2", ""],
    ["new-password: hunter2", ""],
    ["user     = admin\npassword   = hunter2", ""],
    ['email: a@example.com\n  "password confirmation": hunter2', ""],
    ["data = {'email': 'a@example.com', 'password confirmation': 'hunter2'", ""],
    ["加上–password hunter2", ""],
    ["接続テスト‒password hunter2", ""],
    // A "[" inside a key in brackets starts a key of its own.
    ["[ 'password[ ' ] password' ] = 'hunter2'", ""],
    // A second "password" after one that gives none, a single quote before
    // "]", an en or a figure dash inside a name, a tab before "=" or inside a
    // key's brackets, and more than one space before a key's "=".
    ["reset password via curl -d 'password=hunter2'", ""],
    ["const body = { ['password']: 'hunter2' };", ""],
    ["user[password–confirm]=hunter2", ""],
    ["user[password‒confirm]=hunter2", ""],
    ["DB_PASSWORD\t= hunter2", ""],
    ["data[\t'password'\t] = 'hunter2'", ""],
    ["$cfg[ 'password' ]\t= 'hunter2';", ""],
    ["$config[ 'password' ]   = 'hunter2';", ""],
    // Three typographic dashes are a run as two are: after a space they
    // bring in the option, between two words they do not.
    ["mysql -u root ———password hunter2", ""],
    ['{ "task": "登录页面———password重置失败"', null],
    // More than one space inside a key's brackets, and a key in brackets
    // after another one. A quoted name with "password" anywhere in it,
    // before "=" (also after two spaces), after "{" and two spaces, or
    // before a quoted value after one or two spaces; a quoted text with an
    // apostrophe in it is none, nor are two quoted words with a word between
    // them, nor a quote that goes on to the next line, in brackets or not. A
    // quote ends a name (the password's: …), and "]" ends an index: a key
    // compared with == stays so when another one is set after it.
    ["data[  'password'  ] = 'hunter2'", ""],
    ["{ ['email']: 'x', ['password']: 'hunter2' }", ""],
    ["'password confirmation' = 'hunter2'", ""],
    ["'new password confirmation': hunter2", ""],
    ["{  'password confirmation': 'hunter2'}", ""],
    ["'password confirmation'  'hunter2'", ""],
    ["'password confirmation' 'hunter2'", ""],
    ["{ 'task': 'It's the password reset page' }", null],
    ["'password confirmation'  = 'hunter2'", ""],
    ["'password' or 'passphrase': both work", null],
    ['"password" or "passphrase": both work', null],
    ["'password\nnote': x", null],
    ["The password's: at least 8 signs", null],
    ["data[ 'password\nnote' ] = x", null],
    ["if ($a[ 'password' ][0] == $b[0]) $c[0] = 1;", null],
    // Every quote a phone, a document or a Chinese keyboard types, each on
    // its own, single quotes escaped in code, and a second key in 【 】.
    ["„password confirmation“: hunter2", ""],
    ["data[ „password“ ] = „hunter2“", ""],
    ["‟password confirmation‟: hunter2", ""],
    ["«password confirmation»: hunter2", ""],
    ["″password confirmation″: hunter2", ""],
    ["「password confirmation」: hunter2", ""],
    ["『password confirmation』: hunter2", ""],
    ["‘password confirmation’: hunter2", ""],
    ["‚password confirmation’: hunter2", ""],
    ["‛password confirmation’: hunter2", ""],
    ["′password confirmation′: hunter2", ""],
    [String.raw`{\'password\': \'hunter2\'}`, ""],
    ["$cfg【 'user' 】 = 'a'; $cfg【 'password' 】 = 'hunter2';", ""],
    // Two figure or en dashes right after a letter join two words, as the
    // Chinese dash does; two marks before such a dash, or after it before
    // "--", change nothing.
    ["x‒‒password hunter2", null],
    ["x––password hunter2", null],
    ["x \u0300\u0301–password hunter2", ""],
    ["–\u0300\u0301--password hunter2", ""],
    // A space on one side only inside a key's brackets; a quoted name right
    // after "{" or "," with no space, or with signs other than letters in it.
    // Two spaces before a typographic dash are no part of a word either, and
    // a new line after two dashes ends their run.
    ["data['password' ] = 'hunter2'", ""],
    ['{"password confirmation":"hunter2"', ""],
    [',"password confirmation":"hunter2"', ""],
    ['{ "task": "x", "password (re-type)": "hunter2"', ""],
    ["mysql -u root  —password hunter2", ""],
    ["Fix the login page ——\npassword reset fails", null],
    // A name in backticks, as MySQL and Markdown write one (also in a note
    // pasted with its line breaks, so no JSON), and a name or a key set with
    // "?=", "??=" or "||=". A quoted label before ":" or "=>" (a task about a
    // button, a line of translations) gives none.
    ["UPDATE `users` SET `password`='hunter2' WHERE `id`=1;", ""],
    ['{\n  "name": "Бележка",\n  "text": "Достъпи до базата:\n- `DB_HOST`: `db1`\n- `DB_PASSWORD`: `hunter2`"\n}', ""],
    ["DB_PASSWORD ?= hunter2", ""],
    ["ENV['DB_PASSWORD'] ||= 'hunter2'", ""],
    ["process.env.DB_PASSWORD ??= 'hunter2'", ""],
    ["$config[ 'password' ] ??= 'hunter2';", ""],
    ['{ "task": "Бутонът „Forgot password“: не прави нищо на Safari', null],
    ["Click “Reset password”: nothing happens", null],
    ['$t = ["Forgot password" => "Забравена парола"];', null],
    // After ー, which makes a Japanese sound long (サーバー), the option
    // counts as after any Japanese letter. A dash after a Hindi vowel sign
    // beside its letter (वाला) joins two words, as after a sign over a
    // letter, and ≠ is no "=".
    ["パラメーター--password hunter2を追加", ""],
    ['{ "task": "लॉगिन वाला—password reset ठीक करो', null],
    ["Check that the new password ≠ the old password", null],
    // A key with a letter written as \u and its number, and a JSON text in
    // quotes whose new line (written \n) starts an option: as JSON reads
    // them.
    [`{"pass${BACKSLASH}u0077ord": "hunter2"}`, '{\n  "password": ""\n}'],
    [`"mysql -u root${BACKSLASH}n--password hunter2"`, ""],
  ]) {
    body.value = typed;
    await panel.hide();
    assert.equal(body.value, left ?? typed, typed);
    await panel.seen();
  }
  // Not sent, nothing went: the box stays as typed.
  const unsure = await openPanel(t, { respond: (url) => (url === "/api/auth/session" ? NO_ANSWER : null) });
  await unsure.run("POST", "/api/account/password", '{ "currentPassword": "old1", "newPassword": "new2" }');
  assert.deepEqual(unsure.requests(), []);
  assert.match(unsure.output(), /NOT_SENT/u);
  assert.deepEqual(JSON.parse(unsure.window.document.getElementById("requestBody").value), {
    currentPassword: "old1",
    newPassword: "new2",
  });
});

test("the check reads a run of more than 30 marks as its first 30, and a run of typographic dashes as two", () => {
  // What the check reads after cutMarks: the first 30 marks of each longer
  // run (a mark from beyond the first 65 536 signs of Unicode counts as one
  // mark, though it is two signs long; a mark set beside its letter, as the
  // Korean tone mark 〮, is a mark NFKC sorts too), every shorter run and
  // every other sign as typed (null below). A cut at another place, or a
  // long run left whole, changes what the check reads or makes NFKC slow
  // (see the next test). Then what the part of the check with the u flag
  // reads: a run of more than two typographic dashes as its first two.
  const check = checkSource();
  const read = (name, text) => vm.runInNewContext(`${check}\n${name}(text);`, { text }, { timeout: 1000 });
  const [ACUTE, GRAVE_BELOW, SOUND, SEMI, TONE] = [0x301, 0x316, 0xff9e, 0xff9f, 0x302e].map((code) =>
    String.fromCharCode(code),
  );
  const ASTRAL = String.fromCodePoint(0x1d167);
  const marks = (count, mark = ACUTE) => mark.repeat(count);
  for (const [typed, cut] of [
    ["", null],
    ["password", null],
    [`x${ACUTE}y${ACUTE}${GRAVE_BELOW}z${marks(3)} password`, null],
    [`x${marks(29)}y${marks(30)} password`, null],
    [`x${marks(31)} password`, `x${marks(30)} password`],
    [`x${marks(40)} password`, `x${marks(30)} password`],
    [`x${marks(1040)}`, `x${marks(30)}`],
    [`x${marks(2100)} password`, `x${marks(30)} password`],
    [`${marks(40)}x password`, `${marks(30)}x password`],
    [`x${marks(5)}y${marks(40)} password`, `x${marks(5)}y${marks(30)} password`],
    [`x${marks(30)}y${marks(40)} password`, `x${marks(30)}y${marks(30)} password`],
    [`x${marks(40)}y${marks(40)} password`, `x${marks(30)}y${marks(30)} password`],
    [`x${(GRAVE_BELOW + ACUTE).repeat(20)}`, `x${(GRAVE_BELOW + ACUTE).repeat(15)}`],
    [`x${marks(30, ASTRAL)} password`, null],
    [`x${marks(40, ASTRAL)} password`, `x${marks(30, ASTRAL)} password`],
    [`x${marks(15, ASTRAL)}y${marks(40)} password`, `x${marks(15, ASTRAL)}y${marks(30)} password`],
    [`x${marks(15, ASTRAL)}${marks(40)} password`, `x${marks(15, ASTRAL)}${marks(15)} password`],
    [`x${marks(40, SOUND)} password`, `x${marks(30, SOUND)} password`],
    [`x${marks(40, SEMI)} password`, `x${marks(30, SEMI)} password`],
    [`x${marks(20)}${marks(20, SEMI)}`, `x${marks(20)}${marks(10, SEMI)}`],
    [`x${marks(40, TONE)} password`, `x${marks(30, TONE)} password`],
    [`x${(TONE + ACUTE).repeat(20)}`, `x${(TONE + ACUTE).repeat(15)}`],
  ]) {
    assert.equal(read("cutMarks", typed), cut ?? typed, JSON.stringify(typed.slice(0, 40)));
  }
  // Every other sign right after a run, or in a run of 30 before a mark,
  // stays as typed: a quote, a sign of a name or a key, a new line, a space,
  // a letter (a Greek ι too, which the i flag would read as a mark).
  for (const sign of [..."\"'.:=[]-—\n x0ι"]) {
    for (const typed of [`x${marks(30)}${sign}y`, `${sign.repeat(30)}${ACUTE}y`]) {
      assert.equal(read("cutMarks", typed), typed, JSON.stringify(typed));
    }
  }
  // A text whose runs of marks are all one or two marks long is read in one
  // search: cutMarks goes back to the page's own code only for a longer run,
  // once for each run of three marks (and once more at the end).
  const searches = (text) =>
    vm.runInNewContext(
      `const exec = RegExp.prototype.exec;
      let count = 0;
      RegExp.prototype.exec = function (string) {
        count += 1;
        return exec.call(this, string);
      };
      ${check}
      cutMarks(text);
      count;`,
      { text },
      { timeout: 1000 },
    );
  assert.equal(searches(`${("x" + ACUTE).repeat(1000)}${("x" + ACUTE + GRAVE_BELOW).repeat(1000)} password`), 1);
  assert.equal(searches(`${("x" + marks(3)).repeat(1000)} password`), 1001);
  // A run longer than 30 marks is read on 1 000 marks at a time, so no search
  // loops more often than that (see givesPassword): one search for the first
  // 30 marks, two for the next 2 000, one that finds the end of the run and
  // one that finds no other run.
  assert.equal(searches(`x${marks(2030)} password`), 5);
  for (const [typed, dashes] of [
    ["a—b a——b", "a—b a——b"],
    ["a———b", "a——b"],
    ["a————————b", "a——b"],
    ["a‒‒‒b–––c———d", "a‒‒b––c——d"],
    ["a–‒—‒–b", "a–‒b"],
    ["a-—-—-b", "a-—-—-b"],
    // Other signs next to a run stay as typed.
    ["a  —b", "a  —b"],
    ["a——\nb", "a——\nb"],
    ['a——"b', 'a——"b'],
    ["a——'b", "a——'b"],
  ]) {
    assert.equal(read("twoDashes", typed), dashes, typed);
  }
});

test("the check takes just the signs it should at each place of a name, a quoted key, an index, an option or a run of dashes", () => {
  // The check alone, on shapes with a hole: the hole gets nothing, then each
  // sign below in turn, and the signs that give a password are named. Most
  // checks that took one sign more or one less as part of a name, a quote, a
  // key, an index, what comes after "=", an option or a run of dashes differ
  // on one of them (some differ only on a text of the table above).
  const context = vm.createContext({});
  vm.runInContext(checkSource(), context);
  const givesPassword = (text) => {
    context.text = text;
    return vm.runInContext("givesPassword(text);", context, { timeout: 1000 });
  };
  const [LINE, ACUTE, VOWEL_SIGN] = [0x2028, 0x301, 0x93e].map((code) => String.fromCharCode(code));
  const signs = (text) => [...text];
  const NOTHING = [""];
  const SPACES = signs(" \t");
  const LINE_ENDS = signs(`\n\r${LINE}`);
  // Every quote the check reads as " or '.
  const QUOTES = signs(`"'“”„‟«»″「」『』‘’‚‛′＂＇`);
  const EQUALS = signs(":=：＝");
  const DASHES = signs("—–‒");
  // What a name is made of (letters a to z, digits, _ . % [ ] and dashes),
  // and the signs of a word that no option follows (a mark over a letter,
  // and one beside it, as the Hindi vowel sign ा).
  const NAME = signs("%-.0[]_xMp—–‒－【】");
  const WORD = [...signs("0xMpéιЖ"), ACUTE, VOWEL_SIGN];
  // Letters of a script written without spaces after which an option
  // counts: also ー, which makes a Japanese sound long, and 〆.
  const SPACELESS = signs("加ใーｰ〆");
  const SIGNS = [
    ...new Set([
      ...NOTHING,
      ...SPACES,
      ...LINE_ENDS,
      ...QUOTES,
      ...EQUALS,
      ...DASHES,
      ...NAME,
      ...WORD,
      ...SPACELESS,
      ...signs("!#$&()*+,/;<>?@\\^`{|}~－´≠"),
      "😀",
    ]),
  ];
  const all = (...groups) => SIGNS.filter((sign) => groups.some((group) => group.includes(sign)));
  const allBut = (...groups) => SIGNS.filter((sign) => !groups.some((group) => group.includes(sign)));
  for (const [shape, giving] of [
    // A quoted name where a key starts holds any sign but a quote or a new
    // line, before or after "password". A key starts at the start of a line
    // (after spaces or tabs too), or after "{" or "," and white space (new
    // lines too); its quotes are any quote (a typographic dash before the
    // name makes it an option); then white space (new lines too) and ":" or
    // "=", or white space before a quoted value.
    [(sign) => `{ "${sign}password confirmation": "hunter2"`, allBut(QUOTES, ["\n"])],
    [(sign) => `{ "password${sign}confirmation": "hunter2"`, allBut(QUOTES, ["\n"])],
    [(sign) => `Click${sign}"password reset": nothing happens`, all(LINE_ENDS, signs(",{"))],
    [(sign) => `${sign}"password confirmation": hunter2`, all(NOTHING, SPACES, LINE_ENDS, signs(",{\\"))],
    [(sign) => `{${sign}"password confirmation": "hunter2"`, all(NOTHING, SPACES, LINE_ENDS, signs(",{\\"))],
    [(sign) => `{ ${sign}password confirmation${sign}: hunter2`, all(QUOTES, DASHES)],
    [(sign) => `{ ${sign}password confirmation": hunter2`, all(QUOTES, DASHES)],
    [(sign) => `{ "password confirmation${sign}: hunter2`, QUOTES],
    [(sign) => `{ "password confirmation"${sign}: hunter2`, all(NOTHING, SPACES, LINE_ENDS, EQUALS)],
    [(sign) => `{ "password confirmation"${sign}"hunter2"`, all(SPACES, LINE_ENDS, EQUALS)],
    [(sign) => `{ "password confirmation" ${sign}hunter2`, all(QUOTES, EQUALS)],
    // A quoted key in brackets: spaces or tabs inside the brackets (a second
    // "[" starts a key of its own; a backslash before a quote goes), any
    // quote around the key (a typographic dash in place of the first one
    // makes an option), any sign but a quote or a new line in it; then its
    // steps (.name of letters, digits, _ and $, or an index with any sign but
    // a quote or "]" in it), spaces or tabs, and "=" not before "=" or ">"
    // (also "?=", "??=" or "||=").
    [(sign) => `data[${sign}'password' ] = 'hunter2'`, all(NOTHING, SPACES, signs("[\\【"))],
    [(sign) => `data[ ${sign}password' ] = 'hunter2'`, all(QUOTES, DASHES)],
    [(sign) => `data[ '${sign}password' ] = 'hunter2'`, allBut(QUOTES, ["\n"])],
    [(sign) => `data[ 'password${sign}' ] = 'hunter2'`, allBut(QUOTES, ["\n"])],
    [(sign) => `data[ 'password${sign} ] = 'hunter2'`, all(QUOTES, EQUALS)],
    [(sign) => `data[ 'password confirmation${sign} ] = 'hunter2'`, QUOTES],
    [(sign) => `data[ 'password confirmation'${sign}] = 'hunter2'`, all(NOTHING, SPACES)],
    [(sign) => `data[ 'password' ][${sign}] = 'hunter2'`, allBut(QUOTES, signs("]】"))],
    [(sign) => `data[ 'password' ].x${sign}= 'hunter2'`, all(NOTHING, SPACES, signs("$0_xMp?"))],
    [(sign) => `data[ 'password' ].x${sign}y = 'hunter2'`, all(NOTHING, signs("$.0=_xMp＝"))],
    [(sign) => `data[ 'password' ]${sign}= 'hunter2'`, all(NOTHING, SPACES, ["?"])],
    [(sign) => `data[ 'password' ] ${sign}|= 'hunter2'`, signs("=＝|")],
    [(sign) => `data[ 'password' ] ??${sign}= 'hunter2'`, NOTHING],
    [(sign) => `data[ 'password' ] =${sign}'hunter2'`, allBut(signs("=>＝"))],
    // A name: the signs it is made of around "password", a quote or a
    // backtick right before "]" as one of them, then one quote, one backtick
    // or none, white space (new lines too) and ":" or "=" (also "?=", "??="
    // or "||="). A backslash goes only before a quote, a run of them too. A
    // "password" after a space or a tab whose run a quote or a backtick ends
    // is a word of a quoted label.
    [(sign) => `user[password${sign}]=hunter2`, all(NOTHING, NAME, QUOTES, EQUALS, ["`"])],
    [(sign) => `user[password${sign}]`, EQUALS],
    [(sign) => `user[password${sign}confirm]=hunter2`, all(NOTHING, NAME, EQUALS)],
    [(sign) => `password${sign}=hunter2`, all(NOTHING, SPACES, LINE_ENDS, NAME, QUOTES, EQUALS, signs("?`"))],
    [(sign) => `password${sign}?=hunter2`, all(NOTHING, SPACES, LINE_ENDS, NAME, QUOTES, EQUALS, signs("?`"))],
    [(sign) => `password ${sign}|=hunter2`, all(EQUALS, ["|"])],
    [(sign) => `password??${sign}=hunter2`, all(NOTHING, signs("=＝"))],
    [(sign) => `password'${sign}=hunter2`, all(NOTHING, SPACES, LINE_ENDS, EQUALS, signs("]】?"))],
    [(sign) => `password${sign}hunter2`, EQUALS],
    [(sign) => `password\\${sign}=hunter2`, QUOTES],
    [(sign) => `password\\\\${sign}=hunter2`, QUOTES],
    [(sign) => `Click "Reset${sign}password": nothing happens`, allBut(SPACES)],
    [(sign) => `Click "Reset password${sign}: nothing happens`, all(NOTHING, SPACES, LINE_ENDS, EQUALS, DASHES, NAME)],
    // An option: "--", a typographic dash or a run of them after any sign but
    // a letter, a mark, a digit or a hyphen, with marks after that sign or
    // not (and "--" or one typographic dash after a letter of a script
    // written without spaces), or "--" right after a typographic dash.
    // Between two dashes another sign ends the run. NFKC joins a mark to
    // the l of mysql, not to an x.
    [(sign) => `mysql${sign}--password hunter2`, allBut(NOTHING, WORD, signs("-－"))],
    [(sign) => `x${sign}--password hunter2`, allBut(NOTHING, WORD, signs("-－"))],
    [(sign) => `mysql ${sign}password hunter2`, DASHES],
    [(sign) => `mysql ${sign}—password hunter2`, allBut(signs("-－0xMpéιЖ"))],
    [(sign) => `Fix the login page${sign}—password reset`, allBut(NOTHING, WORD, signs("-－"), DASHES)],
    [(sign) => `加上${sign}password hunter2`, DASHES],
    [(sign) => `加上—${sign}password hunter2`, NOTHING],
    [(sign) => `mysql —${sign}—password hunter2`, allBut(WORD, signs("-－"))],
    [(sign) => `mysql ——${sign}password hunter2`, all(NOTHING, DASHES)],
  ]) {
    for (const sign of SIGNS) {
      const text = shape(sign);
      assert.equal(givesPassword(text), giving.includes(sign), JSON.stringify(text));
    }
  }
});

test("a long body is checked for a password in time that grows with its length", async (t) => {
  // The page's own check first, alone, with a hard limit on each body (1
  // second; for a body of millions of signs 1, 2 or 4 seconds, and 2 for
  // cutMarks alone on one): a slow check is stopped there and fails this
  // test by its name (as each check the page runs in a test, see
  // openPanel). NFKC alone cannot be stopped there, so the bodies that would
  // make it slow have 100 000 marks: seconds, not minutes.
  const check = checkSource();
  const givesPassword = (text, limit = 1000) =>
    vm.runInNewContext(`${check}\ngivesPassword(text);`, { text }, { timeout: limit });
  const panel = await openPanel(t);
  const body = panel.window.document.getElementById("requestBody");
  const [LINE, PARAGRAPH, ACUTE, GRAVE_BELOW, SOUND, SEMI] = [0x2028, 0x2029, 0x301, 0x316, 0xff9e, 0xff9f].map(
    (code) => String.fromCharCode(code),
  );
  const ASTRAL = String.fromCodePoint(0x1d167);
  // First a key with 30 steps after it and no "=" ([ 'password' ][0][0]…,
  // [ 'password' ].a.a…): a check that tried every way to split the steps
  // would take seconds here. Then about 400 000 signs each, none of which
  // gives a password: a key in brackets again and again, each with a step
  // after it ([ 'password' ].a…); one key with many steps after it; one key
  // with one long step that is not closed ([ 'password' ].aaa…,
  // [ 'password' ][   …, [ 'password' ][000…); a quoted name that is not
  // closed ([ 'password password …, also after "{" and at the start of a
  // line); a quoted name before "]" again and again (password' ]…); one long
  // word (passwordpassword…); and many empty lines before a word. Then long
  // runs of what a name, a line, an option or a key is made of: quotes
  // before "]", %5b, dashes, line and paragraph separators, typographic
  // dashes, hyphens, %, Chinese letters, commas, brackets; marks over a
  // space, backslashes, marks out of order (NFKC sorts them), also with the
  // half-width sound marks in them, after a run of one, five or exactly 30
  // marks over a letter (or of 15 marks two signs long each), and in the
  // name of a JSON key, and many runs of 31 marks. A check that went over
  // the rest of the text again from every key, step, word, line, dash,
  // comma, bracket, backslash or cut run of marks, or that left a long run
  // of marks whole, would take seconds here, or would never finish.
  for (const typed of [
    `[ 'password' ]${"[0]".repeat(30)}`,
    `[ 'password' ]${".a".repeat(30)}`,
    "[ 'password' ].a".repeat(25_000),
    '[ "password" ].a'.repeat(25_000),
    `[ 'password' ]${"[0]".repeat(130_000)}`,
    `[ 'password' ]${".a".repeat(200_000)}`,
    `[ 'password' ]${".a[0]".repeat(80_000)}`,
    `[ 'password' ].${"a".repeat(400_000)}`,
    `[ 'password' ][${" ".repeat(400_000)}`,
    `[ 'password' ][${"0".repeat(400_000)}`,
    `[ '${"password ".repeat(44_444)}`,
    `{ '${"password ".repeat(44_444)}`,
    `'${"password ".repeat(44_444)}`,
    "password' ]".repeat(36_364),
    "password".repeat(50_000),
    `${"\n".repeat(400_000)}password`,
    `${" \n".repeat(200_000)}password`,
    `password${"']".repeat(200_000)}`,
    `${"']".repeat(200_000)} password`,
    `password${"%5b".repeat(133_333)}`,
    `password${"-—–‒".repeat(100_000)}`,
    `${LINE.repeat(400_000)}password`,
    `${LINE.repeat(400_000)}'password'`,
    `${PARAGRAPH.repeat(400_000)}password`,
    `${PARAGRAPH.repeat(400_000)}'password'`,
    `${"—".repeat(400_000)} password`,
    `${"-".repeat(400_000)} password`,
    `${"%".repeat(400_000)} password`,
    `${"密码".repeat(200_000)} password`,
    `${",".repeat(400_000)} password`,
    `${"[".repeat(400_000)} password`,
    ` ${ACUTE.repeat(400_000)}x password`,
    `password ${"\\".repeat(400_000)}`,
    `password ${(GRAVE_BELOW + ACUTE).repeat(50_000)}`,
    `password ${(SOUND + ACUTE).repeat(50_000)}`,
    `password ${(SEMI + ACUTE).repeat(50_000)}`,
    `x${ACUTE} password ${(GRAVE_BELOW + ACUTE).repeat(50_000)}`,
    `x${ACUTE.repeat(5)} password ${(GRAVE_BELOW + ACUTE).repeat(50_000)}`,
    `x${ACUTE.repeat(30)} password ${(GRAVE_BELOW + ACUTE).repeat(50_000)}`,
    `x${ASTRAL.repeat(15)} password ${(GRAVE_BELOW + ACUTE).repeat(50_000)}`,
    `${("x" + ACUTE.repeat(31)).repeat(12_500)} password`,
    `{ "a${(GRAVE_BELOW + ACUTE).repeat(50_000)}": "password" }`,
  ]) {
    const shown = JSON.stringify(typed.slice(0, 24));
    assert.equal(givesPassword(typed), false, shown);
    body.value = typed;
    const started = performance.now();
    await panel.hide();
    const took = performance.now() - started;
    assert.ok(took < 1000, `${shown}: ${Math.round(took)} ms`);
    assert.equal(body.value, typed, shown);
    await panel.seen();
  }
  // A lone CR (a box makes it a new line) in the check alone.
  assert.equal(givesPassword(`${"\r".repeat(400_000)}password`), false);
  // A long text before or around a password, where the browser gave up
  // before and left the password in the box: a name after 9 million signs,
  // 4.5 million steps after a key; in a text with a Cyrillic letter, 9
  // million typographic dashes before an option and 9 million signs of a
  // name that is not closed (Chrome gave up on all four); a password after a
  // long line, and after 800 000 signs of a token (Safari found no password
  // there). Then 9 million marks over a letter, and in a text with a
  // Cyrillic letter a key and an index of 9 million signs each, 9 million
  // spaces before the "=" of a name and of a key, 9 million mixed
  // typographic dashes, 9 million figure dashes, and 9 million em dashes
  // after a run of three, so that no part of the check reads them in one
  // long loop of the browser's own. Last 9 million signs of letters with 30
  // marks each, before and after a password. The limit on each is six to
  // twelve times what the check takes here, so a check that read every sign
  // many times over fails, and so does one that read each sign ten times
  // more often than this one. Three bodies are there for what the check
  // finds (a password after 9 million letters, after a long line, after a
  // long token), and their limit is far more than that.
  for (const [typed, gives, limit] of [
    [`${"a".repeat(9_000_000)} password=hunter2`, true, 1_000],
    [`[ 'password' ]${".a".repeat(4_500_000)} = 'hunter2'`, true, 1_000],
    [`Ж ${"—".repeat(9_000_000)}password hunter2`, true, 2_000],
    [`Ж { 'password${"x".repeat(9_000_000)}`, false, 4_000],
    [`x${ACUTE.repeat(9_000_000)} password=hunter2`, true, 1_000],
    [`Ж [ '${"x".repeat(9_000_000)}password' ] = 'hunter2'`, true, 1_000],
    [`Ж [ 'password' ][${"x".repeat(9_000_000)}] = 'hunter2'`, true, 1_000],
    [`Ж password${" ".repeat(9_000_000)}=hunter2`, true, 1_000],
    [`Ж [ 'password' ]${" ".repeat(9_000_000)}= 'hunter2'`, true, 1_000],
    [`Ж ${"–‒—".repeat(3_000_000)}password hunter2`, true, 2_000],
    [`Ж ${"‒".repeat(9_000_000)} x password`, false, 2_000],
    [`Ж ——— ${"—".repeat(9_000_000)} x password`, false, 2_000],
    [`${"x".repeat(400_000)}\npassword=hunter2`, true, 1_000],
    [`${"Aa0-_".repeat(160_000)}&password=hunter2`, true, 1_000],
    [`password ${("x" + ACUTE.repeat(30)).repeat(290_000)}`, false, 4_000],
    [`${("x" + ACUTE.repeat(30)).repeat(290_000)} password=hunter2`, true, 2_000],
  ]) {
    const shown = JSON.stringify(typed.slice(0, 24));
    assert.equal(givesPassword(typed, limit), gives, shown);
    body.value = typed;
    await panel.hide();
    assert.equal(body.value, gives ? "" : typed, shown);
    await panel.seen();
  }
  // cutMarks alone on 9 million signs of letters with 28, 29, 30 or 31 marks
  // each, or with one: each run of marks is read once, so it takes about a
  // fifth of a second here (one that read a run again from each of its marks
  // took 3 seconds on the first three).
  const cutLength = (text) => vm.runInNewContext(`${check}\ncutMarks(text).length;`, { text }, { timeout: 2_000 });
  for (const [unit, cut] of [
    [`x${ACUTE.repeat(28)}`, 0],
    [`x${ACUTE.repeat(29)}`, 0],
    [`x${ACUTE.repeat(30)}`, 0],
    [`x${ACUTE.repeat(31)}`, 1],
    [`x${ACUTE}`, 0],
  ]) {
    const runs = Math.floor(9_000_000 / unit.length);
    assert.equal(cutLength(unit.repeat(runs)), (unit.length - cut) * runs, `${unit.length - 1} marks`);
  }
});

test("a body the browser cannot check to the end leaves the box, and the page is still hidden", async (t) => {
  // A list nested deeper than the browser can follow: the check stops half
  // way. The box is cleared all the same, and the answer on the page is
  // hidden as for any other body.
  const panel = await openPanel(t);
  await panel.run("GET", "/api/memories");
  const shown = panel.output();
  const body = panel.window.document.getElementById("requestBody");
  body.value = `${"[".repeat(200_000)}{ "password": "hunter2" }${"]".repeat(200_000)}`;
  await panel.hide();
  assert.equal(body.value, "");
  assert.equal(panel.output(), "Проверявам кой е влязъл в сайта…");
  await panel.seen();
  assert.equal(panel.output(), shown);
});

test("a sign-in or sign-out from the panel lets a typed grant id go", async (t) => {
  const panel = await openPanel(t);
  const grant = panel.window.document.getElementById("grantIdInput");
  grant.value = "grant-of-member-a";
  await panel.run("POST", "/api/auth/logout", "{}");
  assert.equal(grant.value, "");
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
  // With nothing to lose, a printed answer still goes as the panel leaves.
  const printed = await openPanel(t);
  await printed.run("GET", "/api/memories");
  assert.match(printed.output(), /GET \/api\/memories -> 200 OK/u);
  printed.window.document.getElementById("githubConnectBtn").click();
  assert.equal(printed.left.length, 1);
  assert.equal(printed.output(), "Няма изпълнена заявка.");
  // Back after such a leave: the browser asks again for what is made later.
  await plain.seen({ back: true });
  const video = plain.window.document;
  video.getElementById("requestMethod").value = "POST";
  video.getElementById("requestPath").value = "/api/videos";
  video.getElementById("requestBody").value = '{ "prompt": "кафе на плажа" }';
  plain.window.fetch = () => new Promise(() => {});
  video.getElementById("requestForm").requestSubmit();
  await plain.settle();
  assert.equal(plain.asksBeforeUnload(), true);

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
  // If that leave does not happen after all (Stop, Esc), a file made later
  // makes the browser ask again.
  await kept.run("POST", "/api/videos", '{ "prompt": "още едно" }');
  assert.equal(kept.asksBeforeUnload(), true);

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

  // A video still being made and nothing kept: the browser asks too.
  const only = await openPanel(t, { hold: (url) => url === "/api/videos" });
  await only.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  assert.equal(only.asksBeforeUnload(), true);
  only.release();
  await only.settle();
  assert.equal(only.asksBeforeUnload(), false);
});

test("the leave question names a request on its way, also while a look is on its way or could not tell", async (t) => {
  const WAITING = "Заявка още чака отговор (например видео, което се прави). Ако страницата се смени, отговорът ще се загуби.";
  // Nothing kept, a video on its way, and the look on return could not
  // tell, or is still on its way: nothing on the page is hidden.
  for (const look of ["could not tell", "on its way"]) {
    let session = sessionAnswer("member-a");
    let holdReads = false;
    const panel = await openPanel(t, {
      hold: (url) => url === "/api/videos" || (holdReads && url === "/api/auth/session"),
      respond: (url, window) => {
        if (url === "/api/auth/session") return session;
        if (url === "/api/videos") return videoAnswer(window);
        return null;
      },
    });
    panel.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
    panel.window.URL.revokeObjectURL = () => {};
    await panel.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
    await panel.hide();
    if (look === "could not tell") session = NO_ANSWER;
    else holdReads = true;
    await panel.seen();
    const making = panel.output();
    assert.match(making, /POST \/api\/videos -> 0 SENDING\n\nИзпраща се…$/u, look);
    panel.window.confirm = (question) => {
      panel.asked.push(question);
      return false;
    };
    panel.window.document.getElementById("githubConnectBtn").click();
    assert.deepEqual(panel.asked.slice(1), [`${WAITING} Да продължа ли към GitHub?`], look);
    assert.equal(panel.left.length, 0, look);
    assert.equal(panel.output(), making, look);
    // Nothing is hidden, so a request refused meanwhile says why in the
    // answer's place.
    panel.window.document.getElementById("revokeConnectionBtn").click();
    await panel.settle();
    assert.match(panel.output(), /POST \/api\/connections\/revoke -> 0 CLIENT_ERROR\n\nВпиши grantId на връзката\.$/u, look);
    holdReads = false;
    panel.release();
    await panel.settle();
    await panel.settle();
  }

  // A hidden file and a video on its way: both are named, the file only as
  // what is hidden, and a no leaves both as they were.
  let session = sessionAnswer("member-a");
  const both = await openPanel(t, {
    hold: (url) => url === "/api/videos",
    respond: (url, window) => {
      if (url === "/api/auth/session") return session;
      if (url === "/api/account/export") return dataCopyAnswer(window);
      if (url === "/api/videos") return videoAnswer(window);
      return null;
    },
  });
  both.window.URL.createObjectURL = () => "blob:https://novariumai.com/1";
  both.window.URL.revokeObjectURL = () => {};
  await both.run("GET", "/api/account/export");
  await both.run("POST", "/api/videos", '{ "prompt": "кафе на плажа" }');
  await both.hide();
  session = NO_ANSWER;
  await both.seen();
  const hidden = both.output();
  assert.equal(hidden, "Не успях да проверя кой е влязъл в сайта, затова файлът е скрит. Провери пак");
  both.window.confirm = (question) => {
    both.asked.push(question);
    return false;
  };
  both.window.document.getElementById("googleConnectBtn").click();
  assert.equal(both.asked.at(-1), `${WAITING} Скритото на тази страница ще се загуби. Да продължа ли към Google?`);
  assert.equal(both.left.length, 0);
  assert.equal(both.output(), hidden);
  both.release();
  await both.settle();
  await both.settle();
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

test("paid read probes require confirmation but cache-only status is safe to view",async t=>{
  const panel = await openPanel(t,{yes:false});
  await panel.run("GET","/health/status");
  await panel.run("GET","/api/tools/check");
  assert.deepEqual(panel.requests(),[]);
  await panel.run("GET","/health/status?cached=1");
  assert.deepEqual(panel.requests(),["GET /health/status?cached=1"]);
  await panel.run("GET","/health/status?cached=1&cached=0");
  assert.deepEqual(panel.requests(),["GET /health/status?cached=1"]);
});

test("owner Google account choice uses exact console body, confirmation and identity boundary", async(t)=>{
  const path="/api/google/connector-account", id="a".repeat(64), revision="b".repeat(64);
  let current=sessionAnswer("owner-a","owner");
  let selectedGrantState="expired-access-only";
  const panel=await openPanel(t,{respond:(url)=>{
    if(url==="/api/auth/session")return current;
    if(url===path)return {ok:true,status:200,statusText:"OK",text:async()=>JSON.stringify({revision,state:"selected",selectedGrantState,candidates:[
      {choiceId:id,label:"per***@example.test · 12345678",sameVerifiedSubject:true,refreshability:"refresh-token-present"},
      {choiceId:"c".repeat(64),label:"temp***@example.test",refreshability:"access-only",expiresAt:"2026-12-29T04:00:00Z"},
    ]})};
  }});
  await panel.run("GET",path);
  const doc=panel.window.document;
  const buttons=()=>[...doc.querySelectorAll("[data-google-connector-choice]")];
  assert.equal(buttons().length,2);
  assert.match(buttons()[0].textContent,/per\*\*\*@example.test/);
  assert.match(buttons()[0].textContent,/има разрешение за обновяване/u);
  assert.match(doc.body.textContent,/Временно разрешение: temp\*\*\*@example.test/u);
  assert.match(doc.body.textContent,/Временното разрешение на избрания профил е изтекло/u);
  panel.window.confirm=()=>false;
  buttons()[0].click(); await panel.settle(); await panel.settle();
  assert.ok(!panel.requests().includes("POST "+path));
  await panel.run("GET",path);
  panel.window.confirm=()=>true;
  buttons()[0].click(); await panel.settle(); await panel.settle();
  const sent=panel.sent.find(x=>x.method==="POST"&&x.url===path);
  assert.deepEqual(JSON.parse(sent.body),{choiceId:id,expectedRevision:revision,consent:true});
  selectedGrantState="missing";
  await panel.run("GET",path);
  assert.match(doc.body.textContent,/Ако няма друго валидно разрешение за същия профил, свържи го отново и потвърди новия избор тук/u);
  selectedGrantState="unknown";
  await panel.run("GET",path);
  assert.equal(buttons().length,1);
  assert.match(buttons()[0].textContent,/Спри Google само за AI CORE/u);
  assert.match(doc.body.textContent,/изборът чака повторна проверка/u);
  await panel.hide();
  assert.equal(buttons().length,0);
  current=sessionAnswer("member-b","member"); await panel.seen();
  assert.equal(buttons().length,0);
});
