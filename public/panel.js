// A button only loads its request into the console; nothing is sent before
// „Изпълни“. There is no button for PUT /api/library or PUT
// /api/avatar-profile: those replace the whole library or avatar profile,
// so a sample body would erase the person's own data. Each sample uses the
// field names its route reads; an empty value is for the person to fill in
// (tests/controlPanelSamples.test.js sends the filled samples to the routes).
const ENDPOINT_GROUPS = [
  {
    title: "Auth и вход",
    items: [
      { method: "GET", path: "/api/auth/session" },
      { method: "POST", path: "/api/auth/login", body: { email: "", password: "" } },
      { method: "POST", path: "/api/auth/logout", body: {} },
      { method: "POST", path: "/api/auth/password-reset", body: { email: "" } },
      { method: "GET", path: "/api/auth/google/start", navigate: true },
      { method: "GET", path: "/api/auth/github/start", navigate: true },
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
      { method: "GET", path: "/api/google/connect", navigate: true },
      { method: "POST", path: "/api/google/disconnect", body: {} },
      { method: "GET", path: "/api/github/status" },
      { method: "GET", path: "/api/github/connect", navigate: true },
      { method: "POST", path: "/api/github/disconnect", body: {} },
      { method: "GET", path: "/api/connections" },
      { method: "POST", path: "/api/connections/revoke", body: { grantId: "" } },
    ],
  },
  {
    title: "Чат и AI",
    items: [
      { method: "POST", path: "/chat/chat", body: { message: "Тест", sessionId: "sess-control-panel" } },
      { method: "GET", path: "/chat/models" },
      { method: "GET", path: "/chat/assistants" },
      { method: "POST", path: "/chat/search", body: { message: "тест", sessionId: "sess-control-panel" } },
      { method: "POST", path: "/chat/compare", body: { message: "тест" } },
      { method: "POST", path: "/api/images", body: { prompt: "dark neon control panel" } },
      { method: "POST", path: "/api/videos", body: { prompt: "AI control panel walkthrough" } },
      { method: "POST", path: "/api/voice/transcribe", body: { audio: "", mimeType: "audio/webm", language: "bg" } },
      { method: "POST", path: "/api/claude-work", body: { task: "Създай кратък отчет" } },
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
      { method: "POST", path: "/api/todos/from-note", body: { note: "Списък със задачи от бележка" } },
      { method: "GET", path: "/api/routines" },
      { method: "POST", path: "/api/routines", body: { title: "Сутрешна рутина", prompt: "" } },
      { method: "GET", path: "/api/tasks" },
      { method: "POST", path: "/api/tasks", body: { title: "Нова задача", note: "" } },
      { method: "GET", path: "/api/task-runs" },
      { method: "POST", path: "/api/task-runs", body: { title: "Нова AI задача", steps: [] } },
      { method: "GET", path: "/api/reminders" },
      { method: "POST", path: "/api/reminders", body: { title: "Напомняне", dueAt: "", idempotencyKey: "" } },
      { method: "POST", path: "/api/daily-plan", body: { note: "", period: "day" } },
      { method: "GET", path: "/api/quiz/today" },
      { method: "POST", path: "/api/quiz/submit", body: { answers: {} } },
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
  // The link of a file answer shown in the console, freed when replaced.
  fileUrl: "",
  // Requests sent and not yet answered; „Изпълни“ waits for all of them.
  running: 0,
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

// The route a path reaches. The server's routes ignore letter case and a
// trailing slash, so "/API/Google/Disconnect/" is the same Disconnect.
function routeKey(path) {
  return path.split(/[?#]/u)[0].replace(/\/+$/u, "").toLowerCase() || "/";
}

// A request that can change the person's data, or use paid AI, is sent
// only after a yes.
function confirmChange(method, path) {
  if (["GET", "HEAD"].includes(method)) return true;
  const question =
    QUESTIONS_BY_PATH[routeKey(path)] ||
    `Да изпратя ли ${method} ${path}? Заявката може да промени твои данни или да ползва платен AI.`;
  return window.confirm(question);
}

function consoleNote(method, path, statusText, message) {
  return { timestamp: nowLabel(), method, path, status: 0, statusText, body: message };
}

// An answer that is a file (a book export, a made video, a data copy) is
// kept as a file the person can save, not printed as text.
const TEXT_TYPE = /^text\/|json|xml|javascript|x-www-form-urlencoded/u;
const FILE_EXTENSIONS = {
  "application/epub+zip": "epub",
  "application/pdf": "pdf",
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
  if (!state.fileUrl) return;
  URL.revokeObjectURL?.(state.fileUrl);
  state.fileUrl = "";
}

function setResponse(response, isError = false) {
  state.lastResponse = response;
  dropFileLink();
  let moved = "";
  if (response.redirectedTo) {
    const to = new URL(response.redirectedTo, window.location.href);
    moved = ` (пренасочено към ${to.pathname}${to.search}${to.hash})`;
  }
  const head = `[${response.timestamp}] ${response.method} ${response.path} -> ${response.status} ${response.statusText || ""}${moved}`;
  const text = `${head}\n\n${formatData(response.body)}`;
  els.responseOutput.textContent = text;
  if (response.file && typeof URL.createObjectURL === "function") {
    state.fileUrl = URL.createObjectURL(response.file.blob);
    const link = document.createElement("a");
    link.href = state.fileUrl;
    link.download = response.file.name;
    link.textContent = `Свали ${response.file.name}`;
    els.responseOutput.append("\n\n", link);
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

// „Изпълни“ stays off while any request is on its way, so the same request
// is not sent twice.
async function sendRequest(request) {
  state.running += 1;
  els.runBtn.disabled = true;
  setResponse(consoleNote(request.method, request.path, "SENDING", "Изпраща се…"));
  try {
    const response = await runApiRequest(request);
    setResponse(response, !response.ok);
    return response;
  } catch (error) {
    setResponse(consoleNote(request.method, request.path, "CLIENT_ERROR", error.message), true);
    return null;
  } finally {
    state.running -= 1;
    els.runBtn.disabled = state.running > 0;
  }
}

// Disconnect and Revoke: the site's question first, then the request, and
// the card is read again only after the server has answered. The card's
// button is off until then, as the site's own buttons are.
async function stopConnection(request, refresh, button) {
  loadIntoConsole(request);
  if (!confirmChange(request.method, request.path)) {
    setResponse(consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."));
    return;
  }
  button.disabled = true;
  try {
    await sendRequest({ ...request, body: JSON.stringify(request.body ?? {}) });
    await refresh();
  } finally {
    button.disabled = false;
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
      // and connect buttons go on at once, as the site's own buttons do.
      btn.addEventListener("click", () => {
        loadIntoConsole(item);
        if (item.navigate) {
          window.location.assign(item.path);
          return;
        }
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
        // The page stays at the clicked button, also on a phone.
        els.requestPath.focus({ preventScroll: true });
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

function bindForm() {
  els.requestForm.addEventListener("submit", async (event) => {
    event.preventDefault();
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
    await sendRequest(request);
    const refresh = request.method === "GET" ? null : cardRefreshFor(request.path);
    if (refresh) await refresh();
  });

  els.clearResponseBtn.addEventListener("click", () => {
    dropFileLink();
    els.responseOutput.textContent = "Няма изпълнена заявка.";
    els.responseOutput.classList.remove("error");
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
  els.googleConnectBtn.addEventListener("click", () => {
    window.location.assign("/api/google/connect");
  });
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
  els.githubConnectBtn.addEventListener("click", () => {
    window.location.assign("/api/github/connect");
  });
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

async function bootstrap() {
  renderEndpointGroups();
  bindForm();
  bindStaticButtons();
  bindConnectorButtons();
  await Promise.all([
    refreshServerStatus(),
    refreshGoogleStatus(),
    refreshGithubStatus(),
    refreshConnectionsStatus(),
  ]);
}

bootstrap();
