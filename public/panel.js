// A button only loads its request into the console; nothing is sent before
// „Изпълни“. There is no button for PUT /api/library or PUT
// /api/avatar-profile: those replace the whole library or avatar profile,
// so a sample body would erase the person's own data. There is none for
// POST /api/quiz/submit either (an empty answer uses up the day's quiz;
// the quiz is played on the site) or POST /api/task-runs (the chat makes a
// run together with its steps; one made here has none, waits forever and
// cannot be deleted). Each sample uses the field names its route reads.
// A sample that would use paid AI or store the person's words leaves that
// text (a reminder its time) empty for the person to fill in, so sent as
// loaded it is refused and costs nothing. Only a new todo or task keeps its
// sample title („Нова задача“), which costs nothing, and the day plan's note
// may stay empty: as loaded it makes the plan, one paid AI request, after
// the yes every write asks (tests/controlPanelSamples.test.js checks every
// sample: its field names, the filled ones at their routes and the refused
// ones).
const ENDPOINT_GROUPS = [
  {
    title: "Auth и вход",
    items: [
      { method: "GET", path: "/api/auth/session" },
      { method: "POST", path: "/api/auth/login", body: { email: "", password: "" } },
      { method: "POST", path: "/api/auth/logout", body: {} },
      { method: "POST", path: "/api/auth/password-reset", body: { email: "" } },
      { method: "GET", path: "/api/auth/google/start", navigate: "Google" },
      { method: "GET", path: "/api/auth/github/start", navigate: "GitHub" },
      { method: "POST", path: "/api/early-access", body: { email: "", consent: "" } },
    ],
  },
  {
    title: "Система и диагностика",
    items: [
      { method: "GET", path: "/health" },
      { method: "GET", path: "/health/ready" },
      { method: "GET", path: "/health/status" },
      { method: "GET", path: "/health/dependencies" },
      { method: "GET", path: "/api/public-config" },
      { method: "GET", path: "/api/system/configuration" },
      { method: "GET", path: "/api/system/status" },
      { method: "GET", path: "/api/system/logs?limit=20&severity=WARNING" },
      { method: "GET", path: "/api/activity?days=14" },
    ],
  },
  {
    title: "Конектори",
    items: [
      { method: "GET", path: "/api/google/status" },
      { method: "GET", path: "/api/google/connect", navigate: "Google" },
      { method: "POST", path: "/api/google/disconnect", body: {} },
      { method: "GET", path: "/api/github/status" },
      { method: "GET", path: "/api/github/connect", navigate: "GitHub" },
      { method: "POST", path: "/api/github/disconnect", body: {} },
      { method: "GET", path: "/api/connections" },
      { method: "POST", path: "/api/connections/revoke", body: { grantId: "" } },
    ],
  },
  {
    title: "Чат и AI",
    items: [
      { method: "POST", path: "/chat/chat", body: { message: "", sessionId: "sess-control-panel" } },
      { method: "GET", path: "/chat/models" },
      { method: "GET", path: "/chat/assistants" },
      { method: "POST", path: "/chat/search", body: { message: "", sessionId: "sess-control-panel" } },
      { method: "POST", path: "/chat/compare", body: { message: "" } },
      { method: "POST", path: "/api/images", body: { prompt: "" } },
      { method: "POST", path: "/api/videos", body: { prompt: "" } },
      { method: "POST", path: "/api/voice/transcribe", body: { audio: "", mimeType: "audio/webm", language: "bg" } },
      { method: "POST", path: "/api/claude-work", body: { task: "" } },
      { method: "POST", path: "/search/ai", body: { query: "" } },
    ],
  },
  {
    title: "Памет и файлове",
    items: [
      { method: "GET", path: "/memory/profile" },
      { method: "POST", path: "/memory/profile", body: { sessionId: "sess-control-panel", fact: "" } },
      { method: "GET", path: "/memory/knowledge" },
      { method: "POST", path: "/memory/knowledge/preview", body: { text: "Тест" } },
      { method: "GET", path: "/api/knowledge-files" },
      { method: "POST", path: "/api/knowledge-files", body: { name: "Бележка", text: "" } },
      { method: "GET", path: "/api/library" },
      { method: "GET", path: "/api/share/{sessionId}" },
      { method: "POST", path: "/api/share", body: { sessionId: "sess-control-panel" } },
      { method: "GET", path: "/api/shared/{token}" },
      { method: "GET", path: "/api/account/export" },
    ],
  },
  {
    title: "Задачи и продуктивност",
    items: [
      { method: "GET", path: "/api/todos" },
      { method: "POST", path: "/api/todos", body: { text: "Нова задача" } },
      { method: "POST", path: "/api/todos/from-note", body: { note: "" } },
      { method: "GET", path: "/api/routines" },
      { method: "POST", path: "/api/routines", body: { title: "Сутрешна рутина", prompt: "" } },
      { method: "GET", path: "/api/tasks" },
      { method: "POST", path: "/api/tasks", body: { title: "Нова задача", note: "" } },
      { method: "GET", path: "/api/task-runs" },
      { method: "GET", path: "/api/reminders" },
      { method: "POST", path: "/api/reminders", body: { title: "Напомняне", dueAt: "", idempotencyKey: "" } },
      { method: "POST", path: "/api/daily-plan", body: { note: "", period: "day" } },
      { method: "GET", path: "/api/quiz/today" },
      { method: "GET", path: "/api/books" },
      { method: "GET", path: "/api/books/{bookId}/export?format=docx" },
      { method: "POST", path: "/api/books/{bookId}/suggest", body: { text: "", chapter: 1 } },
      { method: "POST", path: "/api/books/{bookId}/check", body: { text: "", chapter: 1 } },
    ],
  },
  {
    title: "Общност и медия",
    items: [
      { method: "GET", path: "/api/community" },
      { method: "POST", path: "/api/community", body: { category: "idea", title: "", body: "" } },
      { method: "GET", path: "/api/causes" },
      { method: "POST", path: "/api/causes", body: { title: "", description: "" } },
      { method: "GET", path: "/api/media" },
      { method: "POST", path: "/api/media", body: { title: "", videoUrl: "" } },
      { method: "GET", path: "/api/market" },
      { method: "GET", path: "/api/dm" },
      { method: "POST", path: "/api/dm", body: { to: "", body: "" } },
      { method: "GET", path: "/api/avatar-profile" },
      { method: "GET", path: "/api/avatar-link" },
      { method: "POST", path: "/api/avatar-link/share", body: { fact: "", shared: true } },
    ],
  },
  {
    title: "Owner инструменти",
    items: [
      { method: "GET", path: "/api/tools/check" },
      { method: "POST", path: "/api/tools/report", body: { items: [] } },
      { method: "GET", path: "/api/tools/switches" },
      { method: "PUT", path: "/api/tools/switches/{toolId}", body: { on: true } },
      { method: "GET", path: "/api/ai-spend" },
      { method: "PUT", path: "/api/ai-spend/limit", body: { limitUsd: "" } },
      { method: "GET", path: "/api/code-workspace/repository" },
      { method: "POST", path: "/api/code-workspace/prepare", body: { repository: "", message: "" } },
      { method: "POST", path: "/api/code-workspace/confirm", body: { confirmationId: "" } },
    ],
  },
];

const state = {
  lastResponse: null,
  // The last file answer (its link, name, request and time). Its link stays
  // under every later answer, so a made video can still be saved. It is
  // freed when another file comes, „Изчисти“ is pressed, the panel leaves
  // the page, or whose page this is changes: a sign-in or sign-out sent
  // from the panel (after a question that names the file) or one the panel
  // notices (see checkWho).
  file: null,
  // Requests sent and not yet answered; „Изпълни“ waits for all of them.
  running: 0,
  // Who is signed in, as the server last said: a user id, null for nobody,
  // undefined while not known.
  who: undefined,
  // Grows each time whose page this is changes. An answer to a request sent
  // before the change belongs to the person before and is not shown.
  whoChanges: 0,
  // The panel itself is leaving the page (see leavePage).
  leaving: false,
};

const els = {
  endpointGroups: document.getElementById("endpointGroups"),
  requestForm: document.getElementById("requestForm"),
  requestMethod: document.getElementById("requestMethod"),
  requestPath: document.getElementById("requestPath"),
  requestBody: document.getElementById("requestBody"),
  runBtn: document.getElementById("runBtn"),
  clearResponseBtn: document.getElementById("clearResponseBtn"),
  responseOutput: document.getElementById("responseOutput"),
  serverStatusChip: document.getElementById("serverStatusChip"),
  googleStatus: document.getElementById("googleStatus"),
  githubStatus: document.getElementById("githubStatus"),
  mcpStatus: document.getElementById("mcpStatus"),
  googleStatusBtn: document.getElementById("googleStatusBtn"),
  googleConnectBtn: document.getElementById("googleConnectBtn"),
  googleDisconnectBtn: document.getElementById("googleDisconnectBtn"),
  githubStatusBtn: document.getElementById("githubStatusBtn"),
  githubConnectBtn: document.getElementById("githubConnectBtn"),
  githubDisconnectBtn: document.getElementById("githubDisconnectBtn"),
  connectionsStatusBtn: document.getElementById("connectionsStatusBtn"),
  grantIdInput: document.getElementById("grantIdInput"),
  revokeConnectionBtn: document.getElementById("revokeConnectionBtn"),
};

function nowLabel() {
  return new Date().toISOString();
}

function formatData(data) {
  if (typeof data === "string") return data;
  return JSON.stringify(data, null, 2);
}

function hasPathPlaceholder(path) {
  return /\{[^/}]+\}/u.test(path);
}

// The site's own questions before it stops a connection (public/app.js,
// public/google-drive.js). Google keeps one permission per account, so
// stopping it stops Google on every device of the person.
const QUESTIONS_BY_PATH = {
  "/api/google/disconnect":
    "Да спра ли достъпа на NovariumAI до Google? Това спира Google на всички твои устройства. После пощата и Drive се разрешават отново.",
  "/api/github/disconnect": "Да спра ли достъпа на NovariumAI до GitHub?",
  "/api/connections/revoke": "Да прекъсна ли тази връзка? AI асистентът вече няма да вижда паметта ти.",
};

// The route a typed path reaches, read the way the browser sends it:
// "api/google/disconnect", the full address and "/api/google/./disconnect"
// all reach the same Disconnect. The server's routes ignore letter case and
// one trailing slash ("/API/Google/Disconnect/" is the same Disconnect, two
// slashes are no route). Another site's address is no route of this server.
function routeKey(path) {
  let url;
  try {
    url = new URL(path, window.location.href);
  } catch {
    return "";
  }
  if (url.origin !== window.location.origin) return "";
  const route = url.pathname.toLowerCase();
  return route.length > 1 && route.endsWith("/") ? route.slice(0, -1) : route;
}

// A sign-in or sign-out can change whose page this is: signing in, signing
// out, a GitHub disconnect (a sign-out for a person signed in only with
// GitHub) and deleting the account. Each is a POST.
const SIGN_IN_OR_OUT = new Set(["/api/auth/login", "/api/auth/logout", "/api/github/disconnect", "/api/account/delete"]);

function signsInOrOut({ method, path }) {
  return method === "POST" && SIGN_IN_OR_OUT.has(routeKey(path));
}

// Every request other than a read is sent only after a yes: it can change
// the person's data or use paid AI. A read is sent at once; a few reads
// (/health/status, /api/tools/check) ask each AI once in 10 minutes
// whether it answers, which costs next to nothing. A sign-in or sign-out
// lets the kept file go (see sendRequest), so its question names the file.
function confirmChange(method, path) {
  if (["GET", "HEAD"].includes(method)) return true;
  let question =
    QUESTIONS_BY_PATH[routeKey(path)] ||
    `Да изпратя ли ${method} ${path}? Заявката може да промени твои данни или да ползва платен AI.`;
  if (state.file && signsInOrOut({ method, path })) {
    question += ` Връзката за сваляне на ${state.file.name} ще изчезне. Ако файлът още не е свален, откажи и го свали първо.`;
  }
  return window.confirm(question);
}

function consoleNote(method, path, statusText, message) {
  return { timestamp: nowLabel(), method, path, status: 0, statusText, body: message };
}

// An answer that is a file (a book export, a made video, a data copy) is
// kept as a file the person can save, not printed as text. Text is text/*,
// JSON, XML (also as a "+json" or "+xml" ending), JavaScript and form data.
// A Word, Excel or PowerPoint file has "xml" inside its type name
// ("openxmlformats") and is a file.
const TEXT_TYPE =
  /^(?:text\/[\w.+-]+|application\/(?:json|xml|javascript|x-www-form-urlencoded|[\w.-]+\+(?:json|xml)))$/u;
const FILE_EXTENSIONS = {
  "application/epub+zip": "epub",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/zip": "zip",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

function fileName(disposition, type) {
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/iu.exec(disposition);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // The plain name below.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/iu.exec(disposition);
  if (plain) return (plain[1] || plain[2]).trim();
  return `novarium-file.${FILE_EXTENSIONS[type] || "bin"}`;
}

function parseText(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

async function runApiRequest({ method, path, body }) {
  const headers = { Accept: "application/json, text/plain;q=0.9, */*;q=0.8" };
  const options = { method, headers, credentials: "same-origin" };
  if (body && !["GET", "HEAD"].includes(method)) {
    headers["Content-Type"] = "application/json";
    options.body = body;
  }
  const response = await fetch(path, options);
  const type = (response.headers?.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const disposition = response.headers?.get("content-disposition") || "";
  const textual = !type || TEXT_TYPE.test(type);
  let parsed;
  let file = null;
  if (/^\s*attachment/iu.test(disposition) || !textual) {
    const blob = await response.blob();
    file = { blob, name: fileName(disposition, type) };
    parsed = textual
      ? parseText(await blob.text())
      : `Файл (${type}, ${blob.size} байта). Свали го с връзката отдолу.`;
  } else {
    parsed = parseText(await response.text());
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    path,
    method,
    timestamp: nowLabel(),
    body: parsed,
    file,
    // A form route answers with a redirect; where it led is the answer
    // (for example /plans?request=invalid).
    redirectedTo: response.redirected ? response.url : "",
  };
}

function dropFileLink() {
  if (!state.file) return;
  URL.revokeObjectURL?.(state.file.url);
  state.file = null;
}

function clearOutput(text = "Няма изпълнена заявка.") {
  state.lastResponse = null;
  els.responseOutput.textContent = text;
  els.responseOutput.classList.remove("error");
}

// Whose page this is changes, or may change now: the kept file and the
// answers still on their way belong to the person before.
function forgetPerson() {
  dropFileLink();
  state.whoChanges += 1;
}

// Who is signed in now (GET /api/auth/session): a user id, null for nobody,
// undefined when that is not known (no answer, a limit) or a newer read has
// started, which then decides.
let whoReads = 0;
async function readWho() {
  whoReads += 1;
  const mine = whoReads;
  let who;
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/auth/session" });
    if (result.ok && result.body && typeof result.body === "object") who = result.body.user?.id ?? null;
  } catch {
    // Not known.
  }
  return mine === whoReads ? who : undefined;
}

// A sign-out or another person's sign-in in another tab, or a session the
// server ended, is noticed when the panel is seen again, also when Back
// brings it back from the browser's memory: the last answer and the file
// of the person before go.
async function checkWho() {
  const who = await readWho();
  if (who === undefined) return;
  const before = state.who;
  state.who = who;
  if (before === undefined || before === who) return;
  forgetPerson();
  clearOutput("Входът в сайта се смени, затова последният отговор и файлът са махнати.");
}

function setResponse(response, isError = false) {
  state.lastResponse = response;
  if (response.file && typeof URL.createObjectURL === "function") {
    dropFileLink();
    state.file = {
      url: URL.createObjectURL(response.file.blob),
      name: response.file.name,
      from: `${response.method} ${response.path}, ${response.timestamp}`,
    };
  }
  let moved = "";
  if (response.redirectedTo) {
    // A browser never reports the #part of the address it was sent to.
    const to = new URL(response.redirectedTo, window.location.href);
    moved = ` (пренасочено към ${to.pathname}${to.search})`;
  }
  const head = `[${response.timestamp}] ${response.method} ${response.path} -> ${response.status} ${response.statusText || ""}${moved}`;
  els.responseOutput.textContent = `${head}\n\n${formatData(response.body)}`;
  if (state.file) {
    const link = document.createElement("a");
    link.href = state.file.url;
    link.download = state.file.name;
    link.textContent = `Свали ${state.file.name}`;
    els.responseOutput.append(`\n\nПоследният файл (${state.file.from}): `, link);
  }
  els.responseOutput.classList.toggle("error", isError);
}

function setServerChip(text, ok = false) {
  els.serverStatusChip.textContent = text;
  els.serverStatusChip.classList.toggle("error", !ok);
}

function loadIntoConsole(item) {
  els.requestMethod.value = item.method;
  els.requestPath.value = item.path;
  els.requestBody.value = item.body ? JSON.stringify(item.body, null, 2) : "";
}

// The request in the console, checked before anything is sent.
function readConsole() {
  const method = els.requestMethod.value.trim().toUpperCase();
  const path = els.requestPath.value.trim();
  if (!path) {
    throw new Error("Липсва path.");
  }
  if (hasPathPlaceholder(path)) {
    throw new Error("Замени параметрите в скобите {..} преди изпълнение.");
  }
  let body = "";
  if (!["GET", "HEAD"].includes(method) && els.requestBody.value.trim()) {
    try {
      JSON.parse(els.requestBody.value);
    } catch {
      throw new Error("Невалиден JSON body.");
    }
    body = els.requestBody.value;
  }
  return { method, path, body };
}

// The card buttons whose request, or the card read after it, is still on
// its way.
const busyButtons = new Set();

// „Изпълни“, the quick checks and GitHub Disconnect stay off while any
// request is on its way: the same request is not sent twice, and no answer
// comes after a sign-out sent from this page (GitHub Disconnect is one for
// a person signed in only with GitHub).
function setSending(on) {
  els.runBtn.disabled = on;
  els.githubDisconnectBtn.disabled = on || busyButtons.has(els.githubDisconnectBtn);
  document.querySelectorAll(".api-action").forEach((button) => {
    button.disabled = on;
  });
}

// A sign-in or sign-out lets the kept file of the person before go first
// (its question named the file), and then reads who is signed in now. An
// answer that comes after whose page this is changed is not shown.
async function sendRequest(request) {
  const signing = signsInOrOut(request);
  if (signing) forgetPerson();
  const whoChanges = state.whoChanges;
  state.running += 1;
  setSending(true);
  setResponse(consoleNote(request.method, request.path, "SENDING", "Изпраща се…"));
  const late = () =>
    setResponse(
      consoleNote(
        request.method,
        request.path,
        "NOT_SHOWN",
        "Входът в сайта се смени, докато заявката чакаше, затова отговорът не е показан.",
      ),
    );
  try {
    const response = await runApiRequest(request);
    if (whoChanges !== state.whoChanges) {
      late();
      return null;
    }
    setResponse(response, !response.ok);
    return response;
  } catch (error) {
    if (whoChanges !== state.whoChanges) late();
    else setResponse(consoleNote(request.method, request.path, "CLIENT_ERROR", error.message), true);
    return null;
  } finally {
    if (signing) state.who = await readWho();
    state.running -= 1;
    setSending(state.running > 0);
  }
}

// Leaving the page loses the kept file (its link lives only in this page)
// and the answer of a request still on its way, such as a video being made
// (its units are spent all the same). When leaving for a sign-in or connect
// page would lose one of them, the panel asks first and names where it
// goes; another way out (Back, reload, closing the tab) makes the browser
// ask where it can (see watchThePage). Leaving, the panel lets the file go
// and clears the answer, so Back does not bring them back for the next
// person.
function leavePage(path, where) {
  if (state.running > 0 || state.file) {
    const lost = [];
    if (state.running > 0) {
      lost.push("Заявка още чака отговор (например видео, което се прави). Ако страницата се смени, отговорът ще се загуби.");
    }
    if (state.file) lost.push(`Връзката за сваляне на ${state.file.name} е само на тази страница и ще се загуби.`);
    if (!window.confirm(`${lost.join(" ")} Да продължа ли към ${where}?`)) {
      // The note of a request still on its way stays.
      if (state.running === 0) setResponse(consoleNote("GET", path, "NOT_SENT", "Остана на страницата."));
      return;
    }
  }
  state.leaving = true;
  dropFileLink();
  clearOutput();
  window.location.assign(path);
}

// Disconnect and Revoke: the site's question first, then the request, and
// the card is read again only after the server has answered. The card's
// button is off until then, as the site's own buttons are.
async function stopConnection(request, refresh, button) {
  // A sign-out waits for the answers on their way (see setSending).
  if (state.running > 0 && signsInOrOut(request)) return;
  loadIntoConsole(request);
  if (!confirmChange(request.method, request.path)) {
    setResponse(consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."));
    return;
  }
  busyButtons.add(button);
  button.disabled = true;
  try {
    await sendRequest({ ...request, body: JSON.stringify(request.body ?? {}) });
    await refresh();
  } finally {
    busyButtons.delete(button);
    button.disabled = false;
    setSending(state.running > 0);
  }
}

// The card a stop request changes, so a Disconnect or Revoke sent from the
// console also shows on its card.
function cardRefreshFor(path) {
  switch (routeKey(path)) {
    case "/api/google/disconnect":
      return refreshGoogleStatus;
    case "/api/github/disconnect":
      return refreshGithubStatus;
    case "/api/connections/revoke":
      return refreshConnectionsStatus;
    default:
      return null;
  }
}

function renderEndpointGroups() {
  ENDPOINT_GROUPS.forEach((group) => {
    const wrapper = document.createElement("section");
    wrapper.className = "endpoint-group";

    const title = document.createElement("h3");
    title.textContent = group.title;
    wrapper.appendChild(title);

    const list = document.createElement("div");
    list.className = "endpoint-list";

    group.items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "endpoint-button";
      btn.innerHTML = `<span class="endpoint-method">${item.method}</span>${item.path}`;
      // A click loads the request; „Изпълни“ sends it. Only the sign-in
      // and connect buttons go on at once, as the site's own buttons do
      // (they ask first when leaving would lose a file or an answer, and a
      // no leaves the console as it was).
      btn.addEventListener("click", () => {
        if (item.navigate) {
          leavePage(item.path, item.navigate);
          return;
        }
        loadIntoConsole(item);
        const waiting = hasPathPlaceholder(item.path);
        setResponse(
          consoleNote(
            item.method,
            item.path,
            waiting ? "WAITING_FOR_PARAMS" : "LOADED",
            waiting
              ? "Замени placeholder стойностите в URL и натисни Изпълни."
              : "Заявката е в конзолата. Провери я и натисни Изпълни.",
          ),
          waiting,
        );
        // The next step is „Изпълни“. Focusing it keeps the page at the
        // clicked button, and on a phone it opens no keyboard (a text
        // field would).
        els.runBtn.focus({ preventScroll: true });
      });
      list.appendChild(btn);
    });

    wrapper.appendChild(list);
    els.endpointGroups.appendChild(wrapper);
  });
}

async function refreshGoogleStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/google/status" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.googleStatus.textContent = summary;
  } catch {
    els.googleStatus.textContent = "Google статусът не е достъпен.";
  }
}

async function refreshGithubStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/github/status" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.githubStatus.textContent = summary;
  } catch {
    els.githubStatus.textContent = "GitHub статусът не е достъпен.";
  }
}

async function refreshConnectionsStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/connections" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.mcpStatus.textContent = summary;
  } catch {
    els.mcpStatus.textContent = "MCP връзките не са достъпни.";
  }
}

async function refreshServerStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/health/ready" });
    setServerChip(result.ok ? "Backend: READY" : `Backend: ${result.status}`, result.ok);
  } catch {
    setServerChip("Backend: OFFLINE", false);
  }
}

// A password typed into the body is sent once and then cleared from the
// box, so it is not left on the page for the next person, nor sent again
// with the next request.
function forgetTypedPassword(body) {
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const typed = Object.keys(data).filter((key) => /password/iu.test(key) && data[key] !== "");
  if (!typed.length) return;
  typed.forEach((key) => {
    data[key] = "";
  });
  els.requestBody.value = JSON.stringify(data, null, 2);
}

function bindForm() {
  els.requestForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    // One request at a time, also for Enter in a field of the form.
    if (state.running > 0) return;
    let request;
    try {
      request = readConsole();
    } catch (error) {
      setResponse(consoleNote(els.requestMethod.value, els.requestPath.value, "CLIENT_ERROR", error.message), true);
      return;
    }
    if (!confirmChange(request.method, request.path)) {
      setResponse(consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."));
      return;
    }
    if (request.body) forgetTypedPassword(request.body);
    await sendRequest(request);
    const refresh = request.method === "GET" ? null : cardRefreshFor(request.path);
    if (refresh) await refresh();
  });

  els.clearResponseBtn.addEventListener("click", () => {
    dropFileLink();
    clearOutput();
  });
}

function bindStaticButtons() {
  document.querySelectorAll(".api-action").forEach((button) => {
    button.addEventListener("click", () => {
      const item = {
        method: button.dataset.method || "GET",
        path: button.dataset.path || "/health",
      };
      loadIntoConsole(item);
      els.requestForm.requestSubmit();
    });
  });
}

function bindConnectorButtons() {
  els.googleStatusBtn.addEventListener("click", async () => {
    await refreshGoogleStatus();
  });
  els.googleConnectBtn.addEventListener("click", () => leavePage("/api/google/connect", "Google"));
  els.googleDisconnectBtn.addEventListener("click", () =>
    stopConnection(
      { method: "POST", path: "/api/google/disconnect", body: {} },
      refreshGoogleStatus,
      els.googleDisconnectBtn,
    ),
  );

  els.githubStatusBtn.addEventListener("click", async () => {
    await refreshGithubStatus();
  });
  els.githubConnectBtn.addEventListener("click", () => leavePage("/api/github/connect", "GitHub"));
  els.githubDisconnectBtn.addEventListener("click", () =>
    stopConnection(
      { method: "POST", path: "/api/github/disconnect", body: {} },
      refreshGithubStatus,
      els.githubDisconnectBtn,
    ),
  );

  els.connectionsStatusBtn.addEventListener("click", async () => {
    await refreshConnectionsStatus();
  });
  els.revokeConnectionBtn.addEventListener("click", () => {
    const grantId = els.grantIdInput.value.trim();
    const request = { method: "POST", path: "/api/connections/revoke", body: { grantId } };
    if (!grantId) {
      loadIntoConsole(request);
      setResponse(consoleNote(request.method, request.path, "CLIENT_ERROR", "Впиши grantId на връзката."), true);
      return undefined;
    }
    return stopConnection(request, refreshConnectionsStatus, els.revokeConnectionBtn);
  });
}

// Whose page this is is read again when the panel is seen again (see
// checkWho).
function watchThePage() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkWho();
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    state.leaving = false;
    checkWho();
  });
  // Back, reload, closing the tab or another address would lose the kept
  // file or an answer on its way: the browser asks first where it can (not
  // on an iPhone or iPad).
  window.addEventListener("beforeunload", (event) => {
    if (state.leaving || (state.running === 0 && !state.file)) return;
    event.preventDefault();
    event.returnValue = true;
  });
}

async function bootstrap() {
  renderEndpointGroups();
  bindForm();
  bindStaticButtons();
  bindConnectorButtons();
  watchThePage();
  await Promise.all([
    refreshServerStatus(),
    refreshGoogleStatus(),
    refreshGithubStatus(),
    refreshConnectionsStatus(),
    checkWho(),
  ]);
}

bootstrap();
