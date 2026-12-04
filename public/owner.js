(() => {
  const OWNER_ROLE = "owner";
  const SECRET_KEY_PATTERN =
    /(token|secret|password|cookie|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token)/iu;

  const state = {
    ownerApproved: false,
    session: null,
    cards: {},
    lastUpdated: null,
    refreshing: false,
  };

  const els = {
    ownerIdentity: document.getElementById("ownerIdentity"),
    ownerUpdated: document.getElementById("ownerUpdated"),
    ownerDenied: document.getElementById("ownerDenied"),
    ownerDeniedText: document.getElementById("ownerDeniedText"),
    ownerCockpit: document.getElementById("ownerCockpit"),
    refreshAllBtn: document.getElementById("refreshAllBtn"),
    exportDiagBtn: document.getElementById("exportDiagBtn"),
    healthStatus: document.getElementById("healthStatus"),
    githubStatus: document.getElementById("githubStatus"),
    workStatus: document.getElementById("workStatus"),
    peopleStatus: document.getElementById("peopleStatus"),
    diagStatus: document.getElementById("diagStatus"),
    healthContent: document.getElementById("healthContent"),
    githubContent: document.getElementById("githubContent"),
    workContent: document.getElementById("workContent"),
    peopleContent: document.getElementById("peopleContent"),
    diagContent: document.getElementById("diagContent"),
  };

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function cleanText(value, maxLength = 220) {
    return String(value ?? "")
      .replace(/[\u0000-\u001f\u007f]/gu, " ")
      .trim()
      .slice(0, maxLength);
  }

  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleString("bg-BG", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "Europe/Sofia",
    });
  }

  function setCardStatus(target, text, tone = "neutral") {
    target.textContent = text;
    target.dataset.tone = tone;
  }

  function setBusy(busy) {
    if (els.refreshAllBtn) els.refreshAllBtn.disabled = busy || !state.ownerApproved;
    if (els.exportDiagBtn) els.exportDiagBtn.disabled = busy || !state.ownerApproved;
  }

  function appendNote(container, text) {
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = text;
    container.appendChild(note);
  }

  function appendKeyValue(container, key, value) {
    const row = document.createElement("div");
    row.className = "kv";

    const keyEl = document.createElement("span");
    keyEl.className = "kv-key";
    keyEl.textContent = key;

    const valueEl = document.createElement("span");
    valueEl.className = "kv-value";
    valueEl.textContent = cleanText(value, 300);

    row.append(keyEl, valueEl);
    container.appendChild(row);
  }

  function appendMiniList(container, title, items) {
    if (!Array.isArray(items) || !items.length) return;
    const heading = document.createElement("p");
    heading.className = "note";
    heading.textContent = title;
    container.appendChild(heading);

    const list = document.createElement("ul");
    list.className = "mini-list";
    for (const item of items) {
      const li = document.createElement("li");
      li.textContent = cleanText(item, 320);
      list.appendChild(li);
    }
    container.appendChild(list);
  }

  function appendLinkList(container, title, links) {
    if (!Array.isArray(links) || !links.length) return;
    const heading = document.createElement("p");
    heading.className = "note";
    heading.textContent = title;
    container.appendChild(heading);

    const list = document.createElement("ul");
    list.className = "mini-list";
    for (const item of links) {
      const li = document.createElement("li");
      const anchor = document.createElement("a");
      anchor.href = item.url;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = cleanText(item.label, 260);
      li.appendChild(anchor);
      list.appendChild(li);
    }
    container.appendChild(list);
  }

  async function fetchJson(url) {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "application/json, text/plain;q=0.9, */*;q=0.8",
        },
      });
      const raw = await response.text();
      let data = null;
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch {
          data = { raw };
        }
      }
      return {
        ok: response.ok,
        status: response.status,
        url,
        data,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        url,
        data: null,
        error: cleanText(error?.message || error, 200),
      };
    }
  }

  async function fetchText(url) {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          Accept: "text/html, text/plain;q=0.9, */*;q=0.8",
        },
      });
      const text = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        url,
        data: text,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        url,
        data: "",
        error: cleanText(error?.message || error, 200),
      };
    }
  }

  function parseAdminRows(html) {
    if (!html) return { count: 0, rows: [] };
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const rows = Array.from(doc.querySelectorAll("tbody tr")).map((row) =>
      Array.from(row.querySelectorAll("td")).map((cell) =>
        cleanText(cell.textContent, 180),
      ),
    );
    return { count: rows.length, rows: rows.slice(0, 5) };
  }

  function countPassedSteps(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return Math.max(0, Math.trunc(value));
    }
    if (Array.isArray(value)) return value.length;
    return 0;
  }

  function bridgeStatusLabel(bridge) {
    if (!bridge || typeof bridge !== "object") return "unknown";
    if (bridge.configured === true && bridge.responding === true) {
      return "operational";
    }
    if (bridge.configured === true) return "incomplete";
    return "not-configured";
  }

  function checksSummary(checksResult, commit) {
    if (!checksResult.ok) {
      return `${commit.shortSha}: проверки недостъпни (${checksResult.status || "0"})`;
    }
    const checks = Array.isArray(checksResult.data?.checks)
      ? checksResult.data.checks
      : [];
    if (!checks.length) {
      return `${commit.shortSha}: няма check runs`;
    }
    const failed = checks.filter(
      (run) =>
        run.status === "completed" &&
        !["success", "neutral", "skipped"].includes(run.conclusion),
    ).length;
    const running = checks.filter((run) => run.status !== "completed").length;
    const passed = checks.length - failed - running;
    return `${commit.shortSha}: ${passed}/${checks.length} минали, ${running} в прогрес, ${failed} паднали`;
  }

  function extractPullRefs(commits) {
    const refs = new Map();
    for (const commit of commits) {
      const message = String(commit.message || "");
      const matches = message.matchAll(/#(\d{1,6})/gu);
      for (const match of matches) {
        const number = Number(match[1]);
        if (!refs.has(number)) {
          refs.set(number, {
            number,
            from: commit.shortSha || commit.sha?.slice(0, 7) || "unknown",
          });
        }
      }
    }
    return Array.from(refs.values()).slice(0, 8);
  }

  async function loadHealthCard() {
    setCardStatus(els.healthStatus, "Зареждане…", "neutral");
    clearNode(els.healthContent);

    const [health, ready, status, backups] = await Promise.all([
      fetchJson("/health"),
      fetchJson("/health/ready"),
      fetchJson("/health/status"),
      fetchJson("/health/backups"),
    ]);

    const commit = cleanText(health.data?.commit || "unknown", 120);
    appendKeyValue(els.healthContent, "Runtime commit", commit);
    appendKeyValue(
      els.healthContent,
      "Readiness",
      `${ready.data?.status || "unavailable"} (${ready.status})`,
    );
    appendKeyValue(
      els.healthContent,
      "Памет (Firestore)",
      `${ready.data?.checks?.memory?.status || "unknown"} / backend: ${
        ready.data?.checks?.memory?.backend || "n/a"
      }`,
    );
    const acceptance = ready.data?.checks?.memoryAcceptance || {};
    appendKeyValue(
      els.healthContent,
      "memoryAcceptance",
      `${acceptance.status || "unknown"} · стъпки: ${
        countPassedSteps(acceptance.passedSteps)
      }`,
    );
    const bridge = ready.data?.checks?.bridge;
    appendKeyValue(
      els.healthContent,
      "MCP bridge",
      `${bridgeStatusLabel(bridge)} · tools: ${bridge?.tools ?? "n/a"}`,
    );
    appendKeyValue(
      els.healthContent,
      "Backups",
      `${backups.data?.status || "unknown"} · ${
        backups.data?.checks?.firestore?.errorCode || "no-code"
      }`,
    );

    const models = Array.isArray(status.data?.models) ? status.data.models : [];
    appendMiniList(
      els.healthContent,
      "AI модели (working/error/disabled):",
      models.map(
        (model) =>
          `${model.name || "model"}: ${
            model.working === true ? "working" : model.state || "error"
          }`,
      ),
    );

    const okCount = [health, ready, status, backups].filter((item) => item.ok)
      .length;
    const tone = okCount === 4 ? "ok" : okCount >= 2 ? "warn" : "danger";
    setCardStatus(els.healthStatus, `${okCount}/4 източника`, tone);

    return { endpoints: { health, ready, status, backups }, okCount };
  }

  async function loadGithubCard() {
    setCardStatus(els.githubStatus, "Зареждане…", "neutral");
    clearNode(els.githubContent);

    const [oauth, summary, commits] = await Promise.all([
      fetchJson("/api/github/status"),
      fetchJson("/github/status"),
      fetchJson("/github/commits?limit=8"),
    ]);

    appendKeyValue(
      els.githubContent,
      "GitHub връзка",
      oauth.ok
        ? oauth.data?.connected
          ? `connected (${oauth.data?.login || "unknown"})`
          : "not connected"
        : `недостъпно (${oauth.status})`,
    );

    if (summary.ok) {
      appendKeyValue(
        els.githubContent,
        "Repository",
        `${summary.data?.repository || "—"} · branch: ${
          summary.data?.defaultBranch || "—"
        }`,
      );
    } else {
      appendKeyValue(els.githubContent, "Repository", `недостъпно (${summary.status})`);
    }

    const commitItems = Array.isArray(commits.data?.commits) ? commits.data.commits : [];
    appendMiniList(
      els.githubContent,
      "Последни commit-и:",
      commitItems.slice(0, 6).map((commit) => {
        const sha = commit.shortSha || cleanText(commit.sha || "", 7);
        return `${sha} · ${cleanText(commit.message || "", 120)}`;
      }),
    );

    let checks = [];
    if (commitItems.length && oauth.data?.connected === true) {
      checks = await Promise.all(
        commitItems.slice(0, 3).map((commit) =>
          fetchJson(`/api/code-workspace/checks/${encodeURIComponent(commit.sha)}`),
        ),
      );
      appendMiniList(
        els.githubContent,
        "Проверки по последни SHA:",
        checks.map((result, index) => checksSummary(result, commitItems[index])),
      );
    } else {
      appendNote(
        els.githubContent,
        "Проверките по SHA изискват активна GitHub owner сесия.",
      );
    }

    const pullRefs = extractPullRefs(commitItems);
    const repositoryUrl = cleanText(summary.data?.url || "", 240);
    if (pullRefs.length && repositoryUrl.startsWith("http")) {
      appendLinkList(
        els.githubContent,
        "PR номера от последните commit-и:",
        pullRefs.map((pullRef) => ({
          label: `#${pullRef.number} (от ${pullRef.from})`,
          url: `${repositoryUrl.replace(/\/+$/u, "")}/pull/${pullRef.number}`,
        })),
      );
      appendLinkList(els.githubContent, "Отворени PR-и в GitHub:", [
        {
          label: `${summary.data?.repository || "repository"} /pulls`,
          url: `${repositoryUrl.replace(/\/+$/u, "")}/pulls`,
        },
      ]);
    }

    const okCount = [oauth, summary, commits, ...checks].filter((item) => item.ok)
      .length;
    const total = 3 + checks.length;
    const tone = oauth.data?.connected === true ? (okCount >= 3 ? "ok" : "warn") : "warn";
    setCardStatus(els.githubStatus, `${okCount}/${total} източника`, tone);

    return { endpoints: { oauth, summary, commits, checks }, okCount, total };
  }

  async function loadWorkCard() {
    setCardStatus(els.workStatus, "Зареждане…", "neutral");
    clearNode(els.workContent);

    const [tasks, runs, routines, reminders] = await Promise.all([
      fetchJson("/api/tasks?unfinished=true&limit=12"),
      fetchJson("/api/task-runs?limit=8"),
      fetchJson("/api/routines"),
      fetchJson("/api/reminders"),
    ]);

    const taskItems = Array.isArray(tasks.data?.items) ? tasks.data.items : [];
    const runItems = Array.isArray(runs.data?.items) ? runs.data.items : [];
    const routineItems = Array.isArray(routines.data?.items) ? routines.data.items : [];
    const reminderItems = Array.isArray(reminders.data?.items)
      ? reminders.data.items
      : [];

    appendKeyValue(els.workContent, "Активни задачи", String(taskItems.length));
    appendKeyValue(els.workContent, "Task runs", String(runItems.length));
    appendKeyValue(els.workContent, "Рутини", String(routineItems.length));
    appendKeyValue(els.workContent, "Напомняния", String(reminderItems.length));

    appendMiniList(
      els.workContent,
      "Последни задачи:",
      taskItems.slice(0, 5).map((item) => `${item.title || "Задача"} [${item.status || "draft"}]`),
    );
    appendMiniList(
      els.workContent,
      "Последни изпълнения:",
      runItems
        .slice(0, 5)
        .map(
          (item) =>
            `${item.title || "Run"} [${item.status || "queued"}]${
              item.nextAction ? ` · ${cleanText(item.nextAction, 70)}` : ""
            }`,
        ),
    );

    const okCount = [tasks, runs, routines, reminders].filter((item) => item.ok)
      .length;
    const tone = okCount === 4 ? "ok" : okCount >= 2 ? "warn" : "danger";
    setCardStatus(els.workStatus, `${okCount}/4 източника`, tone);

    return { endpoints: { tasks, runs, routines, reminders }, okCount };
  }

  async function loadPeopleCard() {
    setCardStatus(els.peopleStatus, "Зареждане…", "neutral");
    clearNode(els.peopleContent);

    const [activity, tester, earlyAccess, contact] = await Promise.all([
      fetchJson("/api/activity?days=14"),
      fetchJson("/api/tester-auth/status"),
      fetchText("/admin/early-access"),
      fetchText("/admin/contact"),
    ]);

    const accountSummary = activity.data?.accounts || {};
    appendKeyValue(
      els.peopleContent,
      "Регистрации общо",
      accountSummary.total ?? "n/a",
    );
    appendKeyValue(
      els.peopleContent,
      "Влезли (7 дни)",
      accountSummary.signedInLast7Days ?? "n/a",
    );
    appendKeyValue(
      els.peopleContent,
      "Tester auth",
      tester.ok
        ? `${tester.data?.configured ? "configured" : "not configured"} · ${
            tester.data?.registrationEnabled ? "registration on" : "registration off"
          }`
        : `недостъпно (${tester.status})`,
    );

    const earlyRows = parseAdminRows(earlyAccess.data);
    const contactRows = parseAdminRows(contact.data);
    appendKeyValue(els.peopleContent, "Early access заявки", earlyRows.count);
    appendKeyValue(els.peopleContent, "Contact заявки", contactRows.count);

    appendMiniList(
      els.peopleContent,
      "Последни ранни заявки:",
      earlyRows.rows.slice(0, 3).map((cells) => cells.filter(Boolean).join(" · ")),
    );
    appendMiniList(
      els.peopleContent,
      "Последни контакт съобщения:",
      contactRows.rows.slice(0, 3).map((cells) => cells.filter(Boolean).join(" · ")),
    );

    const okCount = [activity, tester, earlyAccess, contact].filter(
      (item) => item.ok,
    ).length;
    const tone = okCount === 4 ? "ok" : okCount >= 2 ? "warn" : "danger";
    setCardStatus(els.peopleStatus, `${okCount}/4 източника`, tone);

    return {
      endpoints: { activity, tester, earlyAccess, contact },
      parsed: { earlyRows, contactRows },
      okCount,
    };
  }

  function sanitizeForExport(value, key = "") {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") {
      return value.length > 10_000 ? `${value.slice(0, 10_000)}…` : value;
    }
    if (typeof value !== "object") return value;
    if (Array.isArray(value)) {
      return value.slice(0, 80).map((item) => sanitizeForExport(item, key));
    }

    const output = {};
    for (const [entryKey, entryValue] of Object.entries(value)) {
      if (SECRET_KEY_PATTERN.test(entryKey)) {
        output[entryKey] = "[redacted]";
      } else {
        output[entryKey] = sanitizeForExport(entryValue, entryKey);
      }
    }
    return output;
  }

  function diagnosticsPayload() {
    return sanitizeForExport({
      generatedAt: new Date().toISOString(),
      mode: "owner-readonly-phase1",
      readOnly: true,
      session: state.session,
      lastUpdated: state.lastUpdated,
      cards: state.cards,
    });
  }

  function renderDiagnostics() {
    clearNode(els.diagContent);
    appendKeyValue(
      els.diagContent,
      "Последно обновяване",
      state.lastUpdated ? formatDate(state.lastUpdated) : "—",
    );
    appendKeyValue(
      els.diagContent,
      "Owner gate",
      state.ownerApproved ? "passed" : "blocked",
    );
    appendMiniList(els.diagContent, "Карти:", [
      `Жив статус: ${els.healthStatus.textContent}`,
      `GitHub & PR: ${els.githubStatus.textContent}`,
      `Задачи/Рутини: ${els.workStatus.textContent}`,
      `Потребители/Заявки: ${els.peopleStatus.textContent}`,
    ]);
    appendNote(
      els.diagContent,
      "Експортът премахва ключове, пароли, токени и други тайни.",
    );
  }

  async function refreshAll() {
    if (!state.ownerApproved || state.refreshing) return;
    state.refreshing = true;
    setBusy(true);
    setCardStatus(els.diagStatus, "Обновяване…", "neutral");

    const [health, github, work, people] = await Promise.all([
      loadHealthCard(),
      loadGithubCard(),
      loadWorkCard(),
      loadPeopleCard(),
    ]);

    state.cards = { health, github, work, people };
    state.lastUpdated = new Date().toISOString();
    els.ownerUpdated.textContent = `Обновено: ${formatDate(state.lastUpdated)}`;
    setCardStatus(els.diagStatus, "Готово", "ok");
    renderDiagnostics();
    state.refreshing = false;
    setBusy(false);
  }

  function triggerDiagnosticsExport() {
    const payload = diagnosticsPayload();
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
      type: "application/json",
    });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = `novarium-owner-diagnostics-${new Date()
      .toISOString()
      .replace(/[:.]/gu, "-")}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function isOwnerSession(result) {
    if (!result.ok || !result.data) return false;
    return (
      result.data.authenticated === true &&
      result.data.user?.role === OWNER_ROLE
    );
  }

  function showDenied(result) {
    state.ownerApproved = false;
    els.ownerCockpit.hidden = true;
    els.ownerDenied.hidden = false;
    els.ownerIdentity.textContent = "Достъпът е ограничен";

    const reason = !result.ok
      ? `Проверката на сесията върна ${result.status || 0}.`
      : result.data?.authenticated !== true
        ? "Няма активна сесия. Влез първо в профила."
        : `Ролята е ${cleanText(
            result.data?.user?.role || "unknown",
            40,
          )}. Нужна е owner роля.`;
    els.ownerDeniedText.textContent = `Само за собственика. ${reason}`;
    setBusy(true);
    renderDiagnostics();
  }

  function showCockpit(user) {
    state.ownerApproved = true;
    els.ownerDenied.hidden = true;
    els.ownerCockpit.hidden = false;
    els.ownerIdentity.textContent = `Собственик: ${
      cleanText(user?.displayName || user?.email || user?.id || "owner", 80)
    }`;
    setBusy(false);
  }

  async function init() {
    if (els.refreshAllBtn) {
      els.refreshAllBtn.addEventListener("click", () => {
        void refreshAll();
      });
    }
    if (els.exportDiagBtn) {
      els.exportDiagBtn.addEventListener("click", () => {
        if (!state.ownerApproved) return;
        triggerDiagnosticsExport();
      });
    }

    setBusy(true);
    const session = await fetchJson("/api/auth/session");
    state.session = sanitizeForExport({
      status: session.status,
      authenticated: session.data?.authenticated === true,
      role: session.data?.user?.role || null,
      id: session.data?.user?.id || null,
      displayName: session.data?.user?.displayName || null,
      authProvider: session.data?.user?.authProvider || null,
    });

    if (!isOwnerSession(session)) {
      showDenied(session);
      return;
    }

    showCockpit(session.data.user || {});
    await refreshAll();
  }

  window.addEventListener("DOMContentLoaded", () => {
    void init();
  });
})();
