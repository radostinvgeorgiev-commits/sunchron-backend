// Authenticated user-specific #898 catalogue and jobs. If the API has not
// been deployed, the advice catalogue remains usable; nothing is faked.
const PATH = "/api/personal-skills";
const options = Object.freeze({
  cache: "no-store",
  credentials: "same-origin",
});

export async function readPersonalSkills(fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(PATH, options);
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data?.skills) || !Array.isArray(data?.jobs)) return null;
    return {
      skills: data.skills.filter((skill) => skill?.mode === "executable"),
      jobs: data.jobs,
      workerConfigured: data.workerConfigured === true,
    };
  } catch {
    return null;
  }
}

export function skillExecutable(skill) {
  const schema = skill?.inputSchema;
  return (
    skill?.mode === "executable" &&
    typeof skill?.id === "string" &&
    Number.isInteger(skill.maximumUnits) &&
    skill.maximumUnits === 0 &&
    Number.isInteger(skill.costUnits) &&
    skill.costUnits === 0 &&
    Array.isArray(skill.capabilities) &&
    schema?.type === "object" &&
    schema.properties &&
    Object.values(schema.properties).every((f) => f?.type === "string")
  );
}

export function skillReadiness(skill) {
  if (!skillExecutable(skill)) return "Непотвърдено изпълнение или цена";
  if (skill.capabilities.length)
    return "Нужна връзка и разрешение; проверява се при изпълнение";
  return "Налично за заявка; резултатът се потвърждава след изпълнение";
}

export async function personalRequest(
  path,
  body = {},
  fetchImpl = globalThis.fetch,
) {
  let response;
  try {
    response = await fetchImpl(`${PATH}${path}`, {
      ...options,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(
      "Връзката прекъсна. Провери в „Моят ден“ преди повторение.",
    );
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(
      typeof data?.error === "string"
        ? data.error
        : "Заявката не е потвърдена. Провери в „Моят ден“ преди повторение.",
    );
    error.status = response.status;
    throw error;
  }
  return data;
}

export function el(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value) node.textContent = value;
  return node;
}

const validJobId = (id) => typeof id === "string" && /^[a-f0-9]{64}$/u.test(id);
export function validArtifact(artifact) {
  return (
    typeof artifact?.id === "string" &&
    /^[a-z0-9][a-z0-9_-]{0,80}$/iu.test(artifact.id) &&
    typeof artifact.filename === "string" &&
    Boolean(artifact.filename.trim()) &&
    !/[\u0000-\u001f\\/]/u.test(artifact.filename) &&
    typeof artifact.sha256 === "string" &&
    /^[0-9a-f]{64}$/iu.test(artifact.sha256) &&
    Number.isInteger(artifact.bytes) &&
    artifact.bytes > 0
  );
}
export async function personalDelete(id, fetchImpl = globalThis.fetch) {
  if (!validJobId(id)) throw new Error("Невалидна задача.");
  let response;
  try {
    response = await fetchImpl(`${PATH}/${encodeURIComponent(id)}`, {
      ...options,
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    throw new Error("Връзката прекъсна. Изтриването не е потвърдено.");
  }
  if (response.ok && response.status === 204) return true;
  if (response.status === 404)
    throw new Error("Задачата не е намерена. Изтриването не е потвърдено.");
  const data = await response.json().catch(() => null);
  throw new Error(
    typeof data?.error === "string"
      ? data.error
      : "Изтриването не е потвърдено.",
  );
}

const stamp = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
export const validEvidence = (item, result) =>
  typeof item?.tool === "string" &&
  !!item.tool.trim() &&
  stamp(item.timestamp) &&
  stamp(result?.occurrenceAt) &&
  stamp(result?.completedAt) &&
  item.timestamp >= result.occurrenceAt &&
  item.timestamp <= result.completedAt &&
  Array.isArray(item.facts) &&
  item.facts.length > 0 &&
  item.facts.every((fact) => typeof fact === "string" && !!fact.trim());
export function validPersonalResult(job) {
  const result = job?.result;
  if (
    !validJobId(job?.id) ||
    !result ||
    !validJobId(result.occurrenceId) ||
    !stamp(result.occurrenceAt) ||
    !stamp(result.completedAt) ||
    result.completedAt < result.occurrenceAt ||
    job.lastRunAt !== result.completedAt ||
    result.costUnits !== 0 ||
    result.aiProviderCalled !== false
  )
    return false;
  if (
    !Array.isArray(result.evidence) ||
    !result.evidence.length ||
    !result.evidence.every((item) => validEvidence(item, result))
  )
    return false;
  if (
    !Array.isArray(result.artifacts) ||
    !result.artifacts.length ||
    !result.artifacts.every(
      (artifact) =>
        validArtifact(artifact) &&
        typeof artifact.contentType === "string" &&
        !!artifact.contentType.trim(),
    ) ||
    new Set(result.artifacts.map((artifact) => artifact.id)).size !==
      result.artifacts.length
  )
    return false;
  // Match the exact occurrence checkpoint and all returned artifact hashes to
  // the last completed occurrence advertised by the same service.
  const prior = Array.isArray(job.history) ? job.history.at(-1) : null;
  return (
    prior?.occurrenceId === result.occurrenceId &&
    prior.occurrenceAt === result.occurrenceAt &&
    prior.completedAt === result.completedAt &&
    prior.costUnits === result.costUnits &&
    Array.isArray(prior.artifacts) &&
    prior.artifacts.length === result.artifacts.length &&
    result.artifacts.every((artifact) =>
      prior.artifacts.some(
        (saved) =>
          saved.id === artifact.id &&
          saved.filename === artifact.filename &&
          saved.contentType === artifact.contentType &&
          saved.bytes === artifact.bytes &&
          saved.sha256 === artifact.sha256,
      ),
    )
  );
}

export function artifactLink(job, artifact) {
  if (!validJobId(job?.id) || !validArtifact(artifact)) return null;
  const anchor = el("a", `Изтегли ${artifact.filename} (${artifact.bytes} B)`);
  anchor.href = `${PATH}/${encodeURIComponent(job.id)}/artifacts/${encodeURIComponent(artifact.id)}`;
  anchor.download = artifact.filename;
  return anchor;
}

// Keep only in-memory exact submissions while their create outcome is
// ambiguous, scoped to this document's authenticated session. A re-opened
// sheet/card cannot create a fresh key until the previous outcome is known.
const scopes = new WeakMap();
function submissionScope(doc) {
  let scope = scopes.get(doc);
  if (!scope) {
    scope = { records: new Map() };
    scopes.set(doc, scope);
    const clear = () => scope.records.clear();
    doc.addEventListener("novarium:signed-in", clear);
    const shell = doc.getElementById("appShell");
    if (shell)
      new doc.defaultView.MutationObserver(() => {
        if (shell.hidden) clear();
      }).observe(shell, { attributes: true, attributeFilter: ["hidden"] });
  }
  return scope;
}

export function renderSkillForm(skill, container, context) {
  if (!skillExecutable(skill)) return;
  const avatarTaskMode = context.avatarTaskMode === true;
  const form = el("form", "", "v2-skill-card");
  const schema = skill.inputSchema;
  const fields = [];
  for (const [name, field] of Object.entries(schema.properties)) {
    const label = el("label", field.title || name);
    const input = el(field.format === "textarea" ? "textarea" : "input");
    if (input.localName === "input")
      input.type = field.format === "email" ? "email" : "text";
    else input.rows = 4;
    input.name = name;
    input.required = schema.required?.includes(name) === true;
    if (Number.isInteger(field.maxLength)) input.maxLength = field.maxLength;
    fields.push(input);
    label.append(input);
    form.append(label);
  }
  const permitted = [];
  for (const capability of skill.capabilities) {
    const label = el(
      "label",
      capability === "calendar.read"
        ? "Разрешавам четене на моя календар за тази задача"
        : `Разрешавам: ${capability}`,
    );
    const input = el("input");
    input.type = "checkbox";
    input.required = true;
    permitted.push({ capability, input });
    label.prepend(input);
    form.append(label);
  }
  const schedule = el("select");
  const localTime = el("input");
  localTime.type = "time";
  localTime.value = "08:00";
  const weekday = el("select");
  for (const [value, title] of [
    ["manual", "Сега"],
    ["daily", "Всеки ден"],
    ["weekdays", "Работни дни"],
    ["weekly", "Веднъж седмично"],
  ]) {
    const option = el("option", title);
    option.value = value;
    schedule.append(option);
  }
  for (let i = 0; i < 7; i++) {
    const option = el(
      "option",
      [
        "Понеделник",
        "Вторник",
        "Сряда",
        "Четвъртък",
        "Петък",
        "Събота",
        "Неделя",
      ][i],
    );
    option.value = String(i + 1);
    weekday.append(option);
  }
  const timeLabel = el("label", "Час по местно време");
  timeLabel.append(localTime);
  const weekLabel = el("label", "Ден от седмицата");
  weekLabel.append(weekday);
  if (skill.recurring && context.workerConfigured && !context.avatarTaskMode) {
    const scheduleLabel = el("label", "Кога да изпълнявам");
    scheduleLabel.append(schedule);
    form.append(
      scheduleLabel,
      timeLabel,
      weekLabel,
      el(
        "p",
        "Графикът се запазва; фоновото изпълнение се доказва от резултата в „Моят ден“.",
      ),
    );
  } else if (skill.recurring && !context.avatarTaskMode)
    form.append(
      el(
        "p",
        "Фоновият работник не е конфигуриран. Задачата може да се стартира ръчно.",
      ),
    );
  const submit = el(
    "button",
    "Започни сега · 0 единици",
    "v2-sheet-item v2-sheet-primary",
  );
  const syncSchedule = () => {
    if (submit.disabled) return;
    timeLabel.hidden = schedule.value === "manual";
    localTime.disabled = timeLabel.hidden;
    weekLabel.hidden = schedule.value !== "weekly";
    weekday.disabled = weekLabel.hidden;
    submit.textContent =
      schedule.value === "manual"
        ? context.avatarTaskMode
          ? "Подготви задача · 0 единици"
          : "Започни сега · 0 единици"
        : "Запази график · 0 единици";
  };
  schedule.addEventListener("change", syncSchedule);
  syncSchedule();
  submit.type = "submit";
  const status = el("p", "", "v2-skill-status");
  status.setAttribute("role", "status");
  const next = el("button", "Виж задачите ми", "v2-sheet-item");
  next.type = "button";
  next.hidden = true;
  next.addEventListener("click", () => {
    context.close?.();
    context.openSheet("day");
  });
  form.append(submit, status, next);
  const doc = container.ownerDocument;
  const scope = submissionScope(doc);
  const controls = [
    ...fields,
    ...permitted.map(({ input }) => input),
    schedule,
    localTime,
    weekday,
  ];
  const setFrozen = (frozen) => {
    controls.forEach((field) => (field.disabled = frozen));
    submit.disabled = frozen;
    if (!frozen) syncSchedule();
  };
  const retry = el("button", "Повтори същата заявка", "v2-sheet-item");
  retry.type = "button";
  retry.hidden = true;
  form.append(retry);
  let attached = null;
  const update = (record) => {
    if (attached !== record) return;
    status.textContent = record.message;
    next.hidden = record.phase === "creating" || record.phase === "running";
    retry.hidden = record.phase !== "unknown";
    retry.disabled = record.phase !== "unknown";
    if (record.phase === "rejected") {
      attached = null;
      setFrozen(false);
    } else setFrozen(true);
  };
  const publish = (record, phase, message) => {
    record.phase = phase;
    record.message = message;
    record.onUpdate?.(record);
  };
  const active = (record) => scope.records.get(skill.id) === record;
  const runSubmission = async (record) => {
    // A surviving attempt is tied to the entry point that captured the
    // person's consent. Never let a prepare-only form retry an auto-run.
    if (
      !active(record) ||
      record.inFlight ||
      record.avatarTaskMode !== avatarTaskMode
    )
      return;
    record.inFlight = true;
    publish(record, "creating", "Записвам точната заявка…");
    let saved = null;
    try {
      const created = record.avatarTaskMode
        ? await personalRequest("/assistant/prepare", {
            workflow: record.body.skillId,
            input: record.body.input,
            permissions: record.body.permissions,
            timezone: record.body.timezone,
            idempotencyKey: record.body.idempotencyKey,
            confirmed: true,
          })
        : await personalRequest("", record.body);
      if (!active(record)) return; // the account signed out or changed
      saved = created.job;
      if (
        !validJobId(saved?.id) ||
        saved.skillId !== record.body.skillId ||
        saved.schedule !== record.body.schedule
      ) {
        saved = null;
        throw new Error(
          "Създаването на точната задача не е потвърдено. Провери „Моят ден“.",
        );
      }
      if (record.avatarTaskMode) {
        publish(
          record,
          "done",
          saved.status === "ready"
            ? "Аватарът подготви задачата. Отвори „Моят ден“ и натисни „Изпълни“, когато си готов."
            : "Задачата е записана. Провери състоянието в „Моят ден“.",
        );
        scope.records.delete(skill.id);
        return;
      }
      if (record.body.schedule !== "manual") {
        const due = stamp(saved.nextRunAt)
          ? new Date(saved.nextRunAt).toLocaleString()
          : "";
        publish(
          record,
          "done",
          due && saved.status === "queued"
            ? `Графикът е записан · Следваща заявка: ${due}. Изпълнението още не е доказано.`
            : "Задачата е записана, но графикът не е потвърден. Провери „Моят ден“.",
        );
        scope.records.delete(skill.id);
        return;
      }
      if (saved.status !== "ready") {
        publish(
          record,
          "done",
          "Задачата вече е записана. Провери състоянието и резултата в „Моят ден“ преди повторно стартиране.",
        );
        scope.records.delete(skill.id);
        return;
      }
      publish(record, "running", "Задачата е записана. Заявявам изпълнение…");
      const ran = await personalRequest(`/${encodeURIComponent(saved.id)}/run`);
      if (!active(record)) return;
      publish(
        record,
        "done",
        ran.job?.id === saved.id &&
          ran.job.status === "completed" &&
          validPersonalResult(ran.job)
          ? "Услугата върна резултат. Виж артефакта и доказателствата в „Моят ден“."
          : "Изпълнението е заявено, но завършен резултат още не е потвърден. Виж статуса в „Моят ден“.",
      );
      scope.records.delete(skill.id);
    } catch (error) {
      if (!active(record)) return;
      const detail = error?.message || "Заявката не е потвърдена.";
      if (saved) {
        publish(
          record,
          "done",
          `Задачата е записана, но изпълнението не е потвърдено. ${detail}`,
        );
        scope.records.delete(skill.id); // no more automatic create/run
      } else if ([400, 401, 403, 404, 422].includes(error?.status)) {
        publish(record, "rejected", `Заявката е отказана. ${detail}`);
        scope.records.delete(skill.id); // definitive failure may be corrected
      } else {
        publish(
          record,
          "unknown",
          `Не е ясно дали задачата е създадена. ${detail} Повтори само същата заявка със същия ключ, след проверка в „Моят ден“.`,
        );
      }
    } finally {
      record.inFlight = false;
    }
  };
  retry.addEventListener("click", () => {
    if (
      !form.isConnected ||
      attached?.phase !== "unknown" ||
      attached.avatarTaskMode !== avatarTaskMode ||
      retry.disabled
    )
      return;
    if (
      !globalThis.confirm("Да повторя ли точно същата заявка, без нова задача?")
    )
      return;
    void runSubmission(attached);
  });
  // A re-opened form shows the previous in-flight/ambiguous attempt, never a
  // fresh editable one with a different idempotency key.
  const previous = scope.records.get(skill.id);
  if (previous && previous.avatarTaskMode !== avatarTaskMode) {
    // One pending record per skill/account prevents duplicate creation even
    // across modes. Keep the original key, but recover only in its original
    // UI; do not attach retry/update handlers to the opposite-mode form.
    setFrozen(true);
    retry.disabled = true;
    next.hidden = false;
    const original = previous.avatarTaskMode
      ? "Възложи задача"
      : "Аватар → Асистенти";
    status.textContent = `Има започната заявка от „${original}“. Провери „Моят ден“ и се върни в същото меню, за да възстановиш точно тази заявка. Тук не може да бъде повторена.`;
  } else if (previous) {
    attached = previous;
    previous.onUpdate = update;
    update(previous);
  } else if (!globalThis.crypto?.randomUUID) {
    setFrozen(true);
    status.textContent = "Сигурната сесия е нужна за започване на задача.";
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (
      !form.isConnected ||
      submit.disabled ||
      attached ||
      scope.records.has(skill.id) ||
      !form.checkValidity()
    )
      return;
    const key = globalThis.crypto?.randomUUID?.();
    if (!key) return;
    const body = Object.freeze({
      skillId: skill.id,
      title: skill.title,
      input: Object.freeze(
        Object.fromEntries(
          fields
            .filter((field) => field.required || field.value.trim())
            .map((field) => [field.name, field.value]),
        ),
      ),
      permissions: Object.freeze(
        permitted
          .filter(({ input }) => input.checked)
          .map(({ capability }) => capability),
      ),
      budgetUnits: 0,
      schedule: schedule.value,
      timezone:
        Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Sofia",
      localTime: localTime.value,
      weekday: Number(weekday.value),
      idempotencyKey: key,
    });
    attached = {
      body,
      avatarTaskMode,
      inFlight: false,
      onUpdate: update,
    };
    scope.records.set(skill.id, attached);
    void runSubmission(attached);
  });
  container.replaceChildren(form);
}
