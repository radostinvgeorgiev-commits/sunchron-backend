// A button only loads its request into the console; nothing is sent before
// „Изпълни“. There is no button for PUT /api/library or PUT
// /api/avatar-profile: those replace the whole library or avatar profile,
// so a sample body would erase the person's own data.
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
      { method: "GET", path: "/mcp" },
    ],
  },
  {
    title: "Чат и AI",
    items: [
      { method: "POST", path: "/chat/chat", body: { message: "Тест", sessionId: "sess-control-panel" } },
      { method: "GET", path: "/chat/models" },
      { method: "GET", path: "/chat/assistants" },
      { method: "POST", path: "/chat/search", body: { message: "тест" } },
      { method: "POST", path: "/chat/compare", body: { message: "тест" } },
      { method: "POST", path: "/api/images", body: { prompt: "dark neon control panel" } },
      { method: "POST", path: "/api/videos", body: { prompt: "AI control panel walkthrough" } },
      { method: "POST", path: "/api/voice/transcribe", body: { audioBase64: "" } },
      { method: "POST", path: "/api/claude-work", body: { task: "Създай кратък отчет" } },
      { method: "POST", path: "/search/ai", body: { query: "" } },
    ],
  },
  {
    title: "Памет и файлове",
    items: [
      { method: "GET", path: "/memory/profile" },
      { method: "POST", path: "/memory/profile", body: { text: "Нова памет" } },
      { method: "GET", path: "/memory/knowledge" },
      { method: "POST", path: "/memory/knowledge/preview", body: { text: "Тест" } },
      { method: "GET", path: "/api/knowledge-files" },
      { method: "POST", path: "/api/knowledge-files", body: { content: "Тест", title: "Бележка" } },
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
      { method: "POST", path: "/api/routines", body: { name: "Сутрешна рутина" } },
      { method: "GET", path: "/api/tasks" },
      { method: "POST", path: "/api/tasks", body: { title: "Нова задача", description: "" } },
      { method: "GET", path: "/api/task-runs" },
      { method: "POST", path: "/api/task-runs", body: { taskId: "" } },
      { method: "GET", path: "/api/reminders" },
      { method: "POST", path: "/api/reminders", body: { text: "Напомняне", when: "" } },
      { method: "POST", path: "/api/daily-plan", body: { goal: "План за деня" } },
      { method: "GET", path: "/api/quiz/today" },
      { method: "POST", path: "/api/quiz/submit", body: { answers: {} } },
      { method: "GET", path: "/api/books" },
      { method: "GET", path: "/api/books/{bookId}/export?format=docx" },
      { method: "POST", path: "/api/books/{bookId}/suggest", body: { chapter: "" } },
      { method: "POST", path: "/api/books/{bookId}/check", body: { chapter: "" } },
    ],
  },
  {
    title: "Общност и медия",
    items: [
      { method: "GET", path: "/api/community" },
      { method: "POST", path: "/api/community", body: { category: "good", body: "" } },
      { method: "GET", path: "/api/causes" },
      { method: "POST", path: "/api/causes", body: { title: "", description: "" } },
      { method: "GET", path: "/api/media" },
      { method: "POST", path: "/api/media", body: { text: "Нов пост" } },
      { method: "GET", path: "/api/market" },
      { method: "GET", path: "/api/dm" },
      { method: "POST", path: "/api/dm", body: { peer: "", text: "" } },
      { method: "GET", path: "/api/avatar-profile" },
      { method: "GET", path: "/api/avatar-link" },
      { method: "POST", path: "/api/avatar-link/share", body: {} },
    ],
  },
  {
    title: "Owner инструменти",
    items: [
      { method: "GET", path: "/api/tools/check" },
      { method: "POST", path: "/api/tools/report", body: { items: [] } },
      { method: "GET", path: "/api/tools/switches" },
      { method: "PUT", path: "/api/tools/switches/{toolId}", body: { enabled: true } },
      { method: "GET", path: "/api/ai-spend" },
      { method: "PUT", path: "/api/ai-spend/limit", body: { limitUsd: "" } },
      { method: "GET", path: "/api/code-workspace/repository" },
      { method: "POST", path: "/api/code-workspace/prepare", body: { prompt: "Промяна в код" } },
      { method: "POST", path: "/api/code-workspace/confirm", body: { runId: "" } },
    ],
  },
];

const state = {
  lastResponse: null,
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

// A request that can change the person's data, or use paid AI, is sent
// only after a yes.
function confirmChange(method, path) {
  if (["GET", "HEAD"].includes(method)) return true;
  const question =
    QUESTIONS_BY_PATH[path.split("?")[0]] ||
    `Да изпратя ли ${method} ${path}? Заявката може да промени твои данни или да ползва платен AI.`;
  return window.confirm(question);
}

function consoleNote(method, path, statusText, message) {
  return { timestamp: nowLabel(), method, path, status: 0, statusText, body: message };
}

async function runApiRequest({ method, path, body }) {
  const headers = { Accept: "application/json, text/plain;q=0.9, */*;q=0.8" };
  const options = { method, headers, credentials: "same-origin" };
  if (body && !["GET", "HEAD"].includes(method)) {
    headers["Content-Type"] = "application/json";
    options.body = body;
  }
  const response = await fetch(path, options);
  const raw = await response.text();
  let parsed = raw;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = raw;
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    path,
    method,
    timestamp: nowLabel(),
    body: parsed,
  };
}

function setResponse(response, isError = false) {
  state.lastResponse = response;
  const head = `[${response.timestamp}] ${response.method} ${response.path} -> ${response.status} ${response.statusText || ""}`;
  const text = `${head}\n\n${formatData(response.body)}`;
  els.responseOutput.textContent = text;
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

async function sendRequest(request) {
  els.runBtn.disabled = true;
  try {
    const response = await runApiRequest(request);
    setResponse(response, !response.ok);
    return response;
  } catch (error) {
    setResponse(consoleNote(request.method, request.path, "CLIENT_ERROR", error.message), true);
    return null;
  } finally {
    els.runBtn.disabled = false;
  }
}

// Disconnect and Revoke: the site's question first, then the request, and
// the card is read again only after the server has answered.
async function stopConnection(request, refresh) {
  loadIntoConsole(request);
  if (!confirmChange(request.method, request.path)) {
    setResponse(consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."));
    return;
  }
  await sendRequest({ ...request, body: JSON.stringify(request.body ?? {}) });
  await refresh();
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
        els.requestPath.focus();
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
  });

  els.clearResponseBtn.addEventListener("click", () => {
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
    stopConnection({ method: "POST", path: "/api/google/disconnect", body: {} }, refreshGoogleStatus),
  );

  els.githubStatusBtn.addEventListener("click", async () => {
    await refreshGithubStatus();
  });
  els.githubConnectBtn.addEventListener("click", () => {
    window.location.assign("/api/github/connect");
  });
  els.githubDisconnectBtn.addEventListener("click", () =>
    stopConnection({ method: "POST", path: "/api/github/disconnect", body: {} }, refreshGithubStatus),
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
    return stopConnection(request, refreshConnectionsStatus);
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
