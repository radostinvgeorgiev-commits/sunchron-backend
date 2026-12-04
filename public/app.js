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
      { method: "GET", path: "/api/early-access" },
      { method: "POST", path: "/api/early-access", body: { email: "", code: "" } },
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
      { method: "GET", path: "/search/ai" },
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
      { method: "PUT", path: "/api/library", body: { items: [] } },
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
      { method: "GET", path: "/api/books/{bookId}" },
      { method: "POST", path: "/api/books/{bookId}/suggest", body: { chapter: "" } },
      { method: "POST", path: "/api/books/{bookId}/check", body: { chapter: "" } },
    ],
  },
  {
    title: "Общност и медия",
    items: [
      { method: "GET", path: "/api/community" },
      { method: "POST", path: "/api/community", body: { text: "Публикация" } },
      { method: "GET", path: "/api/causes" },
      { method: "POST", path: "/api/causes", body: { title: "Нова кауза", text: "" } },
      { method: "GET", path: "/api/media" },
      { method: "POST", path: "/api/media", body: { text: "Нов пост" } },
      { method: "GET", path: "/api/market" },
      { method: "GET", path: "/api/dm" },
      { method: "POST", path: "/api/dm", body: { peer: "", text: "" } },
      { method: "GET", path: "/api/avatar-profile" },
      { method: "PUT", path: "/api/avatar-profile", body: { displayName: "Avatar" } },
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
      { method: "PUT", path: "/api/ai-spend/limit", body: { dailyLimitUsd: 1 } },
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

async function executeFromConsole() {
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
  return runApiRequest({ method, path, body });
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
      btn.addEventListener("click", async () => {
        loadIntoConsole(item);
        if (item.navigate) {
          window.location.assign(item.path);
          return;
        }
        if (hasPathPlaceholder(item.path)) {
          setResponse(
            {
              timestamp: nowLabel(),
              method: item.method,
              path: item.path,
              status: 0,
              statusText: "WAITING_FOR_PARAMS",
              body: "Замени placeholder стойностите в URL и натисни Изпълни.",
            },
            true,
          );
          return;
        }
        try {
          const response = await executeFromConsole();
          setResponse(response, !response.ok);
        } catch (error) {
          setResponse(
            {
              timestamp: nowLabel(),
              method: item.method,
              path: item.path,
              status: 0,
              statusText: "CLIENT_ERROR",
              body: error.message,
            },
            true,
          );
        }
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
    els.runBtn.disabled = true;
    try {
      const response = await executeFromConsole();
      setResponse(response, !response.ok);
    } catch (error) {
      setResponse(
        {
          timestamp: nowLabel(),
          method: els.requestMethod.value,
          path: els.requestPath.value,
          status: 0,
          statusText: "CLIENT_ERROR",
          body: error.message,
        },
        true,
      );
    } finally {
      els.runBtn.disabled = false;
    }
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
  els.googleDisconnectBtn.addEventListener("click", async () => {
    loadIntoConsole({ method: "POST", path: "/api/google/disconnect", body: {} });
    els.requestForm.requestSubmit();
    await refreshGoogleStatus();
  });

  els.githubStatusBtn.addEventListener("click", async () => {
    await refreshGithubStatus();
  });
  els.githubConnectBtn.addEventListener("click", () => {
    window.location.assign("/api/github/connect");
  });
  els.githubDisconnectBtn.addEventListener("click", async () => {
    loadIntoConsole({ method: "POST", path: "/api/github/disconnect", body: {} });
    els.requestForm.requestSubmit();
    await refreshGithubStatus();
  });

  els.connectionsStatusBtn.addEventListener("click", async () => {
    await refreshConnectionsStatus();
  });
  els.revokeConnectionBtn.addEventListener("click", async () => {
    const grantId = els.grantIdInput.value.trim();
    loadIntoConsole({
      method: "POST",
      path: "/api/connections/revoke",
      body: { grantId },
    });
    els.requestForm.requestSubmit();
    await refreshConnectionsStatus();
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
