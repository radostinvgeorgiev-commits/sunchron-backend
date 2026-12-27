(() => {
  const $ = (id) => document.getElementById(id);
  const panel = $("dotBridgePanel");
  if (!panel) return;
  const status = $("dotBridgeStatus"),
    form = $("dotBridgeForm"),
    subscriptions = $("dotBridgeSubscription"),
    input = $("dotBridgeText"),
    consent = $("dotBridgeConsent"),
    requests = $("dotBridgeRequests"),
    send = $("dotBridgeSend");
  let threadId = null,
    nonce = null,
    nonceText = null,
    registered = false,
    enabled = false;
  const url = "/api/dot-bridge";
  const encoded = encodeURIComponent;
  const text = (tag, value) => {
    const el = document.createElement(tag);
    el.textContent = value;
    return el;
  };
  async function api(path, body) {
    const response = await fetch(url + path, {
      cache: "no-store",
      credentials: "same-origin",
      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    const data = await response.json();
    if (!response.ok)
      throw Error(data.error || "Връзката временно не е достъпна.");
    return data;
  }
  function activeThread(id) {
    if (
      !threadId ||
      id !== threadId ||
      document.body.dataset.userRole !== "owner" ||
      !enabled
    )
      throw Error("Разговорът не е разрешен.");
  }
  async function registerTools() {
    if (registered || typeof document.modelContext?.registerTool !== "function")
      return;
    try {
      const props = {
        thread_id: { type: "string" },
        request_id: { type: "string" },
      };
      await document.modelContext.registerTool({
        name: "message_agent",
        description:
          "Read the exact owner-consented text in this pending NovariumAI Dot request. Resume only this thread using both IDs. No other history or tools.",
        inputSchema: {
          type: "object",
          properties: props,
          required: ["thread_id", "request_id"],
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async (args) => {
          activeThread(args.thread_id);
          return api(
            `/requests/${encoded(args.request_id)}?threadId=${encoded(threadId)}`,
          );
        },
      });
      await document.modelContext.registerTool({
        name: "return_novarium_dot_result",
        description:
          "Record a text-only reply in this exact consented NovariumAI thread using the browser account. This is not proof of a particular Dot identity; never share private memory, email or credentials.",
        inputSchema: {
          type: "object",
          properties: {
            ...props,
            result: { type: "string", minLength: 1, maxLength: 4000 },
          },
          required: ["thread_id", "request_id", "result"],
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: false,
          idempotentHint: true,
          destructiveHint: false,
        },
        execute: async (args) => {
          activeThread(args.thread_id);
          const id = threadId;
          const result = await api(
            `/requests/${encoded(args.request_id)}/browser-reply`,
            { threadId: id, result: args.result },
          );
          if (threadId === id) void refresh();
          return result;
        },
      });
      registered = true;
    } catch {
      /* normal browsers need no WebMCP support */
    }
  }
  const statuses = {
    prepared: "Подготвена",
    waiting: "Чакаща",
    completed: "Изпълнена",
    declined: "Отказана",
    expired: "Изтекла",
  };
  async function refresh() {
    if (!threadId || document.body.dataset.userRole !== "owner") return;
    const id = threadId;
    try {
      const data = await api(`?threadId=${encoded(id)}`);
      if (id !== threadId) return;
      enabled = data.enabled === true;
      status.textContent =
        data.connection === "paired-callback-unverified"
          ? "Проверен callback за избрания личен Dot. Все още не е потвърдено, че действително е твоят Dot."
          : "Не е свързан. " +
            (enabled
              ? data.eligible === false
                ? "Първо започни и запази разговор само в своя профил."
                : "Подготви маркер и го въведи в действителния личен Dot."
              : "Пилотната връзка не е активирана: " + data.reason);
      $("dotBridgePreparePair").hidden =
        !enabled || data.eligible === false || data.subscriptions.length > 0;
      if (data.subscriptions.length > 0)
        $("dotBridgePairCode").textContent = "";
      subscriptions.replaceChildren(
        ...data.subscriptions.map((sub) => {
          const option = text(
            "option",
            sub.subscriptionId + " · " + sub.expiresAt,
          );
          option.value = sub.subscriptionId;
          return option;
        }),
      );
      form.hidden = data.subscriptions.length === 0;
      requests.replaceChildren();
      for (const row of data.requests) {
        const block = document.createElement("section");
        block.append(
          text(
            "p",
            `${statuses[row.status] || row.status} · ${row.createdAt} · ${row.requestId}`,
          ),
          text("p", `Доставка: ${row.delivery}`),
        );
        if (row.result !== undefined)
          block.append(
            text(
              "p",
              `${row.source === "authenticated-chatgpt-connector" ? "Удостоверен ChatGPT конектор" : "Удостоверена браузър сесия"} · ${row.completedAt}. Конкретният Dot не е удостоверен.`,
            ),
            text("p", row.result),
          );
        if (row.status === "waiting") {
          const cancel = text("button", "Откажи заявката");
          cancel.type = "button";
          cancel.addEventListener("click", async () => {
            try {
              activeThread(row.threadId);
              await api(`/requests/${encoded(row.requestId)}/cancel`, {
                threadId: id,
              });
              if (id === threadId) void refresh();
            } catch (e) {
              if (id === threadId) status.textContent = e.message;
            }
          });
          block.append(cancel);
        }
        const forget = text("button", "Изтрий съдържанието на заявката");
        forget.type = "button";
        forget.addEventListener("click", async () => {
          try {
            activeThread(row.threadId);
            if (
              !confirm(
                "Да изтрия ли текста и отговора? Остава само идентификаторът и статусът.",
              )
            )
              return;
            await api(`/requests/${encoded(row.requestId)}/forget`, {
              threadId: id,
            });
            if (id === threadId) void refresh();
          } catch (e) {
            if (id === threadId) status.textContent = e.message;
          }
        });
        block.append(forget);
        requests.append(block);
      }
      if (enabled) void registerTools();
    } catch (e) {
      if (id === threadId) {
        enabled = false;
        status.textContent = e.message;
        form.hidden = true;
      }
    }
  }
  $("dotBridgePreparePair").addEventListener("click", async () => {
    const id = threadId;
    try {
      activeThread(id);
      const data = await api("/pair", { threadId: id });
      if (id !== threadId) return;
      $("dotBridgePairCode").textContent =
        `В твоя личен Dot поискай абонамент за dot.requested с thread_id ${data.threadId}, pairing_code ${data.pairingCode}, target ${data.target}. Маркерът изтича ${data.expiresAt}. Това все още не е потвърдена връзка.`;
    } catch (error) {
      if (id === threadId) status.textContent = error.message;
    }
  });
  panel.addEventListener("toggle", () => {
    if (panel.open) void refresh();
  });
  $("dotBridgeRefresh").addEventListener("click", () => void refresh());
  $("dotBridgeRevoke").addEventListener("click", async () => {
    const id = threadId;
    try {
      activeThread(id);
      if (!confirm("Да прекратя ли подписката за този разговор?")) return;
      await api(`/subscriptions/${encoded(subscriptions.value)}/revoke`, {
        threadId: id,
      });
      if (id === threadId) void refresh();
    } catch (e) {
      if (id === threadId) status.textContent = e.message;
    }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = threadId;
    send.disabled = true;
    try {
      activeThread(id);
      if (!consent.checked) return;
      const signature = JSON.stringify([id, subscriptions.value, input.value]);
      if (nonceText !== signature) {
        nonce = crypto.randomUUID();
        nonceText = signature;
      }
      await api("/requests", {
        threadId: id,
        subscriptionId: subscriptions.value,
        nonce,
        text: input.value,
        consent: true,
      });
      if (id === threadId) {
        input.value = "";
        consent.checked = false;
        nonce = null;
        nonceText = null;
        await refresh();
      }
    } catch (error) {
      if (id === threadId) status.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  });
  globalThis.NovariumDotBridge = {
    setThread(id, isOwner) {
      threadId = isOwner ? id : null;
      enabled = false;
      panel.hidden = !isOwner;
      input.value = "";
      consent.checked = false;
      nonce = null;
      nonceText = null;
      form.hidden = true;
      requests.replaceChildren();
      $("dotBridgePairCode").textContent = "";
      $("dotBridgePreparePair").hidden = true;
      $("dotBridgeThread").textContent = threadId
        ? `Разговор: ${threadId}`
        : "";
      status.textContent = "Провери връзката с този разговор.";
      if (isOwner && panel.open) void refresh();
    },
  };
})();
