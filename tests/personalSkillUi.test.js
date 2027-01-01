import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  artifactLink,
  personalRequest,
  personalDelete,
  validPersonalResult,
  readPersonalSkills,
  renderSkillForm,
  skillExecutable,
  skillReadiness,
} from "../public/v2/personal-skills.mjs";
import { taskCard, taskStatus } from "../public/v2/day.mjs";

const skill = {
  id: "secretary/calendar-plan",
  specialist: "secretary",
  title: "План",
  mode: "executable",
  recurring: true,
  costUnits: 0,
  maximumUnits: 0,
  capabilities: ["calendar.read"],
  inputSchema: {
    type: "object",
    required: [],
    properties: { note: { type: "string", title: "Бележка", maxLength: 500 } },
  },
};
const ok = (body) => ({ ok: true, json: async () => body });

const JOB_ID = "b".repeat(64);
const completed = "2026-12-27T13:00:01.000Z";
const occurrence = "2026-12-27T13:00:00.000Z";
const artifact = {
  id: "plan",
  filename: "plan.txt",
  bytes: 42,
  contentType: "text/plain",
  sha256: "a".repeat(64),
};
const proof = {
  occurrenceId: "c".repeat(64),
  occurrenceAt: occurrence,
  completedAt: completed,
  costUnits: 0,
  artifacts: [artifact],
};
const completeJob = () => ({
  id: JOB_ID,
  skillId: skill.id,
  schedule: "manual",
  title: "План",
  status: "completed",
  lastRunAt: completed,
  history: [structuredClone(proof)],
  result: {
    ...structuredClone(proof),
    aiProviderCalled: false,
    evidence: [{ tool: "calendar", timestamp: occurrence, facts: ["1 event"] }],
  },
});
const createdJob = (
  schedule = "manual",
  status = "ready",
  nextRunAt = null,
) => ({ id: JOB_ID, skillId: skill.id, schedule, status, nextRunAt });

test("personal catalog reads the own authenticated API, not an external provider, and fails closed", async () => {
  const seen = [];
  const fetch = async (...args) => {
    seen.push(args);
    return ok({
      skills: [skill, { mode: "advice" }],
      jobs: [],
      workerConfigured: false,
    });
  };
  assert.deepEqual(await readPersonalSkills(fetch), {
    skills: [skill],
    jobs: [],
    workerConfigured: false,
  });
  assert.equal(seen[0][0], "/api/personal-skills");
  assert.deepEqual(seen[0][1], {
    cache: "no-store",
    credentials: "same-origin",
  });
  assert.equal(
    await readPersonalSkills(async () => ({ ok: false, status: 404 })),
    null,
  );
  assert.equal(
    await readPersonalSkills(async () => ok({ skills: [skill] })),
    null,
  );
  assert.equal(
    await readPersonalSkills(async () => {
      throw Error("offline");
    }),
    null,
  );
  assert.equal(skillExecutable(skill), true);
  assert.match(skillReadiness(skill), /разрешение/u);
  assert.equal(skillExecutable({ ...skill, costUnits: 1 }), false);
  assert.equal(skillExecutable({ ...skill, maximumUnits: undefined }), false);
  assert.equal(
    skillExecutable({
      ...skill,
      inputSchema: {
        type: "object",
        properties: { unknown: { type: "array" } },
      },
    }),
    false,
  );
});

test("day status never asserts a successful outcome without source/manifest and evidence", () => {
  assert.match(
    taskStatus({
      status: "completed",
      verificationEvidence: [{ source: "x", verified: false, facts: ["x"] }],
    }),
    /без проверено/u,
  );
  assert.equal(
    taskStatus({
      status: "completed",
      verificationEvidence: [{ source: "x", verified: true, facts: ["x"] }],
    }),
    "Завършена",
  );
  assert.match(
    taskStatus(
      {
        status: "completed",
        result: { evidence: [{ tool: "draft" }], artifacts: [] },
      },
      true,
    ),
    /без проверено/u,
  );
  assert.equal(taskStatus(completeJob(), true), "Завършена");
  for (const change of [
    (job) => (job.result.evidence = [{ tool: "calendar" }]),
    (job) => (job.result.evidence[0].facts = [" "]),
    (job) => (job.result.evidence[0].timestamp = "2026-12-27T12:59:59.000Z"),
    (job) => (job.result.occurrenceId = "missing"),
    (job) => (job.result.completedAt = occurrence),
    (job) => (job.history[0].artifacts[0].sha256 = "d".repeat(64)),
    (job) => job.result.artifacts.push({ id: "bad" }),
  ]) {
    const job = completeJob();
    change(job);
    assert.equal(validPersonalResult(job), false);
    assert.match(taskStatus(job, true), /без проверено/u);
  }
  assert.equal(
    taskStatus(
      {
        status: "queued",
        schedule: "daily",
        nextRunAt: "2027-01-01T10:00:00Z",
      },
      true,
    ),
    "Насрочена",
  );
  assert.equal(taskStatus({ status: "running" }, true), "Работи");
  assert.equal(
    taskStatus({ status: "waiting_permission" }, true),
    "Чака връзка или разрешение",
  );
});

test("only a verified artifact manifest becomes a same-origin download link", () => {
  const old = globalThis.document;
  const dom = new JSDOM("", { url: "https://novariumai.test/" });
  globalThis.document = dom.window.document;
  try {
    assert.equal(
      artifactLink(
        { id: "job" },
        { id: "artifact", filename: "x.txt", bytes: 10, sha256: "bad" },
      ),
      null,
    );
    assert.equal(
      artifactLink(
        { id: "job/abc" },
        {
          id: "../asset",
          filename: "safe.txt",
          bytes: 10,
          sha256: "a".repeat(64),
        },
      ),
      null,
    );
    const manifest = { id: "asset", filename: "safe.txt", bytes: 10, sha256: "a".repeat(64) };
    assert.equal(artifactLink({ id: "b".repeat(64) }, manifest), null);
    const link = artifactLink(
      { id: "b".repeat(64), result: { occurrenceId: "c".repeat(64) } },
      manifest,
    );
    assert.equal(
      link.getAttribute("href"),
      `/api/personal-skills/${"b".repeat(64)}/artifacts/asset?occurrenceId=${"c".repeat(64)}&sha256=${"a".repeat(64)}`,
    );
    assert.equal(link.referrerPolicy, "no-referrer");
    assert.equal(link.download, "safe.txt");
    assert.equal(link.origin, "https://novariumai.test");
    const job = completeJob();
    const card = taskCard(job, true, () => {});
    const actualLink = card.querySelector("a[download]");
    assert.equal(actualLink.getAttribute("href"),
      `/api/personal-skills/${job.id}/artifacts/${artifact.id}?occurrenceId=${job.result.occurrenceId}&sha256=${artifact.sha256}`);
    assert.match(card.textContent, new RegExp(artifact.sha256));
  } finally {
    globalThis.document = old;
    dom.window.close();
  }
});

test("manual task asks for explicit capability, creates once, runs once, and preserves result status", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push({
      path,
      data: JSON.parse(opts.body),
      credentials: opts.credentials,
    });
    return path.endsWith("/run")
      ? ok({ job: completeJob() })
      : ok({ job: createdJob() });
  };
  try {
    const target = document.getElementById("target");
    renderSkillForm(skill, target, {
      workerConfigured: false,
      openSheet: () => {},
    });
    const form = target.querySelector("form");
    assert.ok(form.querySelector('input[type="checkbox"]').required);
    assert.equal(
      form.checkValidity(),
      false,
      "calendar read permission has to be chosen",
    );
    form.querySelector('input[type="checkbox"]').checked = true;
    form.querySelector('[name="note"]').value = "Приоритет";
    assert.equal(form.checkValidity(), true);
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    ); // duplicate click while busy
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      calls.map((item) => item.path),
      ["/api/personal-skills", `/api/personal-skills/${"b".repeat(64)}/run`],
    );
    assert.equal(calls[0].credentials, "same-origin");
    assert.equal(calls[0].data.schedule, "manual");
    assert.deepEqual(calls[0].data.permissions, ["calendar.read"]);
    assert.equal(calls[0].data.budgetUnits, 0);
    assert.equal(calls[0].data.input.note, "Приоритет");
    assert.match(
      form.querySelector('[role="status"]').textContent,
      /Услугата върна резултат/u,
    );
    assert.equal(form.querySelector('button[type="submit"]').disabled, true);
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    dom.window.close();
  }
});

test("request failure stays failure; never invent completion", async () => {
  await assert.rejects(
    personalRequest("/job/run", {}, async () => ({
      ok: false,
      json: async () => ({ error: "Няма разрешение" }),
    })),
    /Няма разрешение/u,
  );
});

test("recurring workflow saves a local schedule but does not claim or start it immediately", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push({ path, data: JSON.parse(opts.body) });
    return ok({
      job: createdJob("weekly", "queued", "2027-01-03T08:00:00.000Z"),
    });
  };
  try {
    const target = document.getElementById("target");
    renderSkillForm(skill, target, {
      workerConfigured: true,
      openSheet: () => {},
    });
    const form = target.querySelector("form");
    form.querySelector('input[type="checkbox"]').checked = true;
    form.querySelector("select").value = "weekly";
    form.querySelector("select").dispatchEvent(new dom.window.Event("change"));
    form.querySelector('input[type="time"]').value = "09:30";
    form.querySelectorAll("select")[1].value = "3";
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, "/api/personal-skills");
    assert.equal(calls[0].data.schedule, "weekly");
    assert.equal(calls[0].data.localTime, "09:30");
    assert.equal(calls[0].data.weekday, 3);
    assert.match(
      form.querySelector('[role="status"]').textContent,
      /Изпълнението още не е доказано/u,
    );
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    dom.window.close();
  }
});

test("an idempotent create returning an already started job does not issue another run", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  const calls = [];
  globalThis.fetch = async (path) => {
    calls.push(path);
    return ok({ job: createdJob("manual", "running") });
  };
  try {
    const target = document.getElementById("target");
    renderSkillForm(skill, target, {
      workerConfigured: false,
      openSheet: () => {},
    });
    const form = target.querySelector("form");
    form.querySelector('input[type="checkbox"]').checked = true;
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls, ["/api/personal-skills"]);
    assert.match(
      form.querySelector('[role="status"]').textContent,
      /вече е записана/u,
    );
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    dom.window.close();
  }
});

test("a pending manual submit freezes inputs and schedule, and a reopened card cannot duplicate it", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push({ path, data: JSON.parse(opts.body) });
    return path.endsWith("/run") ? ok({ job: completeJob() }) : pending;
  };
  try {
    const target = document.getElementById("target"),
      context = { workerConfigured: true, openSheet: () => {} };
    renderSkillForm(skill, target, context);
    const form = target.querySelector("form");
    form.querySelector('input[type="checkbox"]').checked = true;
    form.querySelector('[name="note"]').value = "original";
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    assert.equal(form.querySelector("select").disabled, true);
    assert.equal(form.querySelector('[name="note"]').disabled, true);
    form.querySelector("select").value = "daily";
    form.querySelector("select").dispatchEvent(new dom.window.Event("change"));
    form.querySelector('[name="note"]').value = "changed";
    renderSkillForm(skill, target, context);
    const nextForm = target.querySelector("form");
    assert.equal(
      nextForm.querySelector('button[type="submit"]').disabled,
      true,
    );
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    nextForm.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    assert.equal(calls.length, 1);
    release(ok({ job: createdJob() }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].data.schedule, "manual");
    assert.equal(calls[0].data.input.note, "original");
    assert.match(calls[1].path, /\/run$/);
    assert.match(
      nextForm.querySelector('[role="status"]').textContent,
      /Услугата върна резултат/u,
    );
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    dom.window.close();
  }
});

test("an ambiguous create is retained across reopen and retries the exact same key and values only", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch,
    oldConfirm = globalThis.confirm;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  globalThis.confirm = () => true;
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push({ path, data: JSON.parse(opts.body) });
    if (calls.length === 1) throw Error("lost response");
    return ok({ job: createdJob("manual", "running") });
  };
  try {
    const target = document.getElementById("target"),
      context = { workerConfigured: true, openSheet: () => {} };
    renderSkillForm(skill, target, context);
    const form = target.querySelector("form");
    form.querySelector('input[type="checkbox"]').checked = true;
    form.querySelector('[name="note"]').value = "original";
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1));
    renderSkillForm(skill, target, context);
    const nextForm = target.querySelector("form");
    const retry = [...nextForm.querySelectorAll("button")].find((button) =>
      /Повтори същата заявка/u.test(button.textContent),
    );
    assert.equal(
      nextForm.querySelector('button[type="submit"]').disabled,
      true,
    );
    assert.equal(retry.hidden, false);
    retry.click();
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
    assert.match(
      nextForm.querySelector('[role="status"]').textContent,
      /вече е записана/u,
    );
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    globalThis.confirm = oldConfirm;
    dom.window.close();
  }
});

test("personal deletion requires confirmation, exact DELETE JSON and 204; missing job does not claim success", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch,
    oldConfirm = globalThis.confirm;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  let approved = false,
    refreshed = 0,
    status = 204;
  const calls = [];
  globalThis.confirm = () => approved;
  globalThis.fetch = async (path, opts) => {
    calls.push({ path, opts });
    return {
      ok: status === 204,
      status,
      json: async () => ({ error: "Not found" }),
    };
  };
  try {
    const target = document.getElementById("target");
    const card = taskCard(completeJob(), true, () => {
      refreshed++;
    });
    target.append(card);
    const del = [...card.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Изтрий",
    );
    assert.ok(del);
    del.click();
    assert.equal(calls.length, 0);
    approved = true;
    status = 404;
    del.click();
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(refreshed, 0);
    assert.match(
      card.querySelector('[role="status"]').textContent,
      /не е намерена.*не е потвърдено/u,
    );
    status = 204;
    del.click();
    await new Promise((resolve) => setTimeout(resolve, 1));
    assert.equal(refreshed, 1);
    assert.deepEqual(calls[1], {
      path: `/api/personal-skills/${JOB_ID}`,
      opts: {
        cache: "no-store",
        credentials: "same-origin",
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
    });
    for (const state of ["cancelled", "failed", "running"]) {
      const other = taskCard(
        { ...completeJob(), status: state },
        true,
        () => {},
      );
      assert.equal(
        [...other.querySelectorAll("button")].some(
          (button) => button.textContent.trim() === "Изтрий",
        ),
        state !== "running",
      );
    }
    await assert.rejects(
      personalDelete(JOB_ID, async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      })),
      /не е потвърдено/u,
    );
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    globalThis.confirm = oldConfirm;
    dom.window.close();
  }
});

test("account sign-in invalidates a pending create and prevents a delayed run in a new session", async () => {
  const oldDoc = globalThis.document,
    oldFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novariumai.test/",
  });
  globalThis.document = dom.window.document;
  let release;
  const pending = new Promise((resolve) => (release = resolve));
  const calls = [];
  globalThis.fetch = async (path) => {
    calls.push(path);
    return pending;
  };
  try {
    const target = document.getElementById("target");
    const context = { workerConfigured: false, openSheet: () => {} };
    renderSkillForm(skill, target, context);
    const form = target.querySelector("form");
    form.querySelector('input[type="checkbox"]').checked = true;
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    document.dispatchEvent(new dom.window.Event("novarium:signed-in"));
    release(ok({ job: createdJob() }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls, ["/api/personal-skills"]);
    renderSkillForm(skill, target, context);
    assert.equal(target.querySelector('button[type="submit"]').disabled, false);
  } finally {
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
    dom.window.close();
  }
});

test("scheduled card distinguishes last occurrence evidence from next scheduled execution", () => {
  const oldDoc = globalThis.document;
  const dom = new JSDOM("", { url: "https://novariumai.test/" });
  globalThis.document = dom.window.document;
  try {
    const job = {
      ...completeJob(),
      schedule: "daily",
      status: "queued",
      nextRunAt: "2027-01-03T08:00:00.000Z",
    };
    const card = taskCard(job, true, () => {});
    assert.match(card.textContent, /Насрочена/u);
    assert.ok(
      card.textContent.includes(
        `Следващо изпълнение: ${new Date(job.nextRunAt).toLocaleString()}`,
      ),
    );
    assert.ok(
      card.textContent.includes(
        `Последен отчетен резултат: ${new Date(job.result.completedAt).toLocaleString()}`,
      ),
    );
    assert.match(
      card.textContent,
      /последно записано изпълнение с доказателства/u,
    );
  } finally {
    globalThis.document = oldDoc;
    dom.window.close();
  }
});

test("avatar task form prepares once and leaves execution to My Day", async () => {
  const priorDoc = globalThis.document,
    priorFetch = globalThis.fetch;
  const dom = new JSDOM("<div id='target'></div>", {
    url: "https://novarium.test/",
  });
  globalThis.document = dom.window.document;
  const calls = [];
  globalThis.fetch = async (path, opts) => {
    calls.push({ path, data: JSON.parse(opts.body) });
    return ok({ job: createdJob() });
  };
  try {
    let opened = null;
    const target = document.getElementById("target");
    renderSkillForm(skill, target, {
      avatarTaskMode: true,
      workerConfigured: true,
      openSheet: (name) => {
        opened = name;
      },
    });
    const form = target.querySelector("form");
    assert.equal(form.querySelector("select"), null);
    assert.equal(form.querySelector('input[type="checkbox"]').required, true);
    assert.equal(form.checkValidity(), false);
    form.querySelector('input[type="checkbox"]').checked = true;
    form.querySelector('[name="note"]').value = "fixture";
    form.dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(
      calls.map((x) => x.path),
      ["/api/personal-skills/assistant/prepare"],
    );
    assert.equal(calls[0].data.workflow, skill.id);
    assert.equal(calls[0].data.confirmed, true);
    assert.equal(calls[0].data.schedule, undefined);
    assert.deepEqual(calls[0].data.permissions, ["calendar.read"]);
    assert.match(
      form.querySelector('[role="status"]').textContent,
      /Проекти/u,
    );
    Array.from(form.querySelectorAll("button"))
      .find((x) => x.textContent === "Виж задачите ми")
      .click();
    assert.equal(opened, "projects");
  } finally {
    globalThis.document = priorDoc;
    globalThis.fetch = priorFetch;
    dom.window.close();
  }
});

for (const originalAvatarMode of [false, true]) {
  test(`ambiguous ${originalAvatarMode ? "avatar prepare" : "direct run"} cannot be retried from opposite mode; original key and action preserved`, async () => {
    const oldDoc = globalThis.document,
      oldFetch = globalThis.fetch,
      oldConfirm = globalThis.confirm;
    const dom = new JSDOM("<div id='target'></div>", {
      url: "https://novarium.test/",
    });
    globalThis.document = dom.window.document;
    let confirmations = 0;
    globalThis.confirm = () => {
      confirmations++;
      return true;
    };
    const calls = [];
    globalThis.fetch = async (path, opts) => {
      calls.push({ path, data: JSON.parse(opts.body) });
      if (calls.length === 1) throw Error("synthetic response timeout");
      return path.endsWith("/run")
        ? ok({ job: completeJob() })
        : ok({ job: createdJob() });
    };
    const target = document.getElementById("target");
    const context = (avatarTaskMode) => ({
      workerConfigured: false,
      avatarTaskMode,
      openSheet() {},
    });
    const retryButton = (form) =>
      [...form.querySelectorAll("button")].find(
        (x) => x.textContent === "Повтори същата заявка",
      );
    const submit = (form) =>
      form.dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );
    const wait = () => new Promise((resolve) => setTimeout(resolve, 10));
    try {
      renderSkillForm(skill, target, context(originalAvatarMode));
      let form = target.querySelector("form");
      form.querySelector('input[type="checkbox"]').checked = true;
      form.querySelector('[name="note"]').value = "immutable fixture";
      submit(form);
      await wait();
      assert.equal(retryButton(form).hidden, false);
      renderSkillForm(skill, target, context(!originalAvatarMode));
      form = target.querySelector("form");
      assert.equal(form.querySelector('button[type="submit"]').disabled, true);
      assert.equal(retryButton(form).hidden, true);
      assert.equal(retryButton(form).disabled, true);
      assert.match(
        form.querySelector('[role="status"]').textContent,
        originalAvatarMode ? /Възложи задача/u : /Аватар → Асистенти/u,
      );
      // Even synthetic attempts to engage a disabled retry or submit are inert.
      retryButton(form).dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true }),
      );
      submit(form);
      await wait();
      assert.equal(calls.length, 1);
      assert.equal(confirmations, 0);
      renderSkillForm(skill, target, context(originalAvatarMode));
      form = target.querySelector("form");
      assert.equal(retryButton(form).hidden, false);
      retryButton(form).click();
      await wait();
      const path = originalAvatarMode
        ? "/api/personal-skills/assistant/prepare"
        : "/api/personal-skills";
      assert.deepEqual(
        calls.map((x) => x.path),
        originalAvatarMode
          ? [path, path]
          : [path, path, `/api/personal-skills/${JOB_ID}/run`],
      );
      assert.deepEqual(calls[0].data, calls[1].data);
      assert.equal(calls[1].data.input.note, "immutable fixture");
      assert.equal(confirmations, 1);
    } finally {
      globalThis.document = oldDoc;
      globalThis.fetch = oldFetch;
      globalThis.confirm = oldConfirm;
      dom.window.close();
    }
  });

  test(`account switch fences ${originalAvatarMode ? "avatar" : "direct"} timeout and clears opposite-mode block without reusing key`, async () => {
    const oldDoc = globalThis.document,
      oldFetch = globalThis.fetch,
      oldConfirm = globalThis.confirm;
    const dom = new JSDOM("<div id='target'></div>", {
      url: "https://novarium.test/",
    });
    globalThis.document = dom.window.document;
    globalThis.confirm = () => true;
    const calls = [];
    let fail;
    const pending = new Promise((_, reject) => (fail = reject));
    globalThis.fetch = async (path, opts) => {
      calls.push({ path, data: JSON.parse(opts.body) });
      if (calls.length === 1) return pending;
      return path.endsWith("/run")
        ? ok({ job: completeJob() })
        : ok({ job: createdJob() });
    };
    const target = document.getElementById("target");
    const context = (avatarTaskMode) => ({
      workerConfigured: false,
      avatarTaskMode,
      openSheet() {},
    });
    const submit = (form) =>
      form.dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );
    const wait = () => new Promise((resolve) => setTimeout(resolve, 10));
    try {
      renderSkillForm(skill, target, context(originalAvatarMode));
      let form = target.querySelector("form");
      form.querySelector('input[type="checkbox"]').checked = true;
      form.querySelector('[name="note"]').value = "first account";
      submit(form);
      renderSkillForm(skill, target, context(!originalAvatarMode));
      form = target.querySelector("form");
      assert.equal(form.querySelector('button[type="submit"]').disabled, true);
      document.dispatchEvent(new dom.window.Event("novarium:signed-in"));
      fail(Error("old account timeout"));
      await wait();
      assert.equal(calls.length, 1);
      renderSkillForm(skill, target, context(!originalAvatarMode));
      form = target.querySelector("form");
      assert.equal(form.querySelector('button[type="submit"]').disabled, false);
      form.querySelector('input[type="checkbox"]').checked = true;
      form.querySelector('[name="note"]').value = "second account";
      submit(form);
      await wait();
      assert.notEqual(
        calls[0].data.idempotencyKey,
        calls[1].data.idempotencyKey,
      );
      assert.equal(calls[1].data.input.note, "second account");
      assert.equal(
        calls[1].path,
        originalAvatarMode
          ? "/api/personal-skills"
          : "/api/personal-skills/assistant/prepare",
      );
      assert.equal(calls.length, originalAvatarMode ? 3 : 2);
    } finally {
      globalThis.document = oldDoc;
      globalThis.fetch = oldFetch;
      globalThis.confirm = oldConfirm;
      dom.window.close();
    }
  });
}

const draftSkill = {
  id: "secretary/draft-file", specialist: "secretary", title: "Чернова на имейл",
  version:"1", artifactType:"text/plain", avatarIntake:"verified-preview", mode:"executable", recurring:false, capabilities:[], costUnits:0, maximumUnits:0,
  inputSchema:{type:"object",required:["recipient","subject","purpose"],properties:{
    recipient:{type:"string",title:"До",format:"email",maxLength:254},
    subject:{type:"string",title:"Тема",maxLength:160},
    purpose:{type:"string",title:"Съдържание",format:"textarea",maxLength:2000},
  }},
};
const previewFixture = {
  workflow:draftSkill.id,version:"1",title:draftSkill.title,description:"Създава текст; не изпраща.",
  permissions:[],costUnits:0,maximumUnits:0,scope:"account",mode:"executable",
  status:"awaiting-confirmation",schedule:"manual",requiresConfirmation:true,artifactType:"text/plain",
  previewDigest:"e".repeat(64),
};
const draftJob={...createdJob(),skillId:draftSkill.id};
const waitUI=()=>new Promise(resolve=>setTimeout(resolve,10));
function fillDraft(form,subject="Fixture subject"){
  form.querySelector('[name="recipient"]').value="synthetic@example.invalid";
  form.querySelector('[name="subject"]').value=subject;
  form.querySelector('[name="purpose"]').value="Fixture body";
}
function submitDraft(form,dom){form.dispatchEvent(new dom.window.Event("submit",{bubbles:true,cancelable:true}))}
const confirmDraft=form=>[...form.querySelectorAll("button")].find(x=>x.textContent.startsWith("Потвърди и подготви"));
test("avatar draft form first previews, reopens with exact frozen inputs, explicit confirm prepares only; no auto-run",async()=>{
  const priorDoc=globalThis.document,priorFetch=globalThis.fetch;
  const dom=new JSDOM("<div id='target'></div>",{url:"https://novarium.test/"});globalThis.document=dom.window.document;
  const calls=[];
  globalThis.fetch=async(path,opts)=>{calls.push({path,body:JSON.parse(opts.body)});return ok(path.endsWith("/preview")?{proposal:previewFixture}:{job:draftJob})};
  try{
    const target=document.getElementById("target"),ctx={avatarTaskMode:true,openSheet:()=>{}};
    renderSkillForm(draftSkill,target,ctx);let form=target.querySelector("form");
    fillDraft(form);submitDraft(form,dom);submitDraft(form,dom);await waitUI();
    assert.deepEqual(calls.map(x=>x.path),["/api/personal-skills/assistant/preview"]);
    assert.equal(calls[0].body.confirmed,undefined);
    assert.deepEqual(calls[0].body.permissions,[]);
    assert.match(form.querySelector('[role="status"]').textContent,/няма външни права.*Няма създадена задача/u);
    assert.ok(!confirmDraft(form).hidden);
    renderSkillForm(draftSkill,target,ctx);form=target.querySelector("form");
    assert.equal(form.querySelector('[name="subject"]').value,"Fixture subject");
    assert.equal(form.querySelector('[name="purpose"]').disabled,true);
    assert.deepEqual(calls.map(x=>x.path),["/api/personal-skills/assistant/preview"]);
    confirmDraft(form).click();confirmDraft(form).click();await waitUI();
    assert.deepEqual(calls.map(x=>x.path),["/api/personal-skills/assistant/preview","/api/personal-skills/assistant/prepare"]);
    assert.equal(calls[1].body.confirmed,true);
    assert.equal(calls[1].body.previewDigest,previewFixture.previewDigest);
    assert.deepEqual(calls[1].body.input,calls[0].body.input);
    assert.equal(calls[1].body.idempotencyKey,calls[0].body.idempotencyKey);
    assert.match(form.querySelector('[role="status"]').textContent,/Проекти/u);
  }finally{globalThis.document=priorDoc;globalThis.fetch=priorFetch;dom.window.close()}
});
test("invalid proposal or account change never permits preparing; preview-only edit creates no durable job",async()=>{
  const priorDoc=globalThis.document,priorFetch=globalThis.fetch;
  const dom=new JSDOM("<div id='target'></div>",{url:"https://novarium.test/"});globalThis.document=dom.window.document;
  const calls=[];let respond=()=>ok({proposal:{...previewFixture,costUnits:1}});
  globalThis.fetch=async(path,opts)=>{calls.push({path,body:JSON.parse(opts.body)});return respond()};
  try{
    const target=document.getElementById("target"),ctx={avatarTaskMode:true,openSheet:()=>{}};
    renderSkillForm(draftSkill,target,ctx);let form=target.querySelector("form");fillDraft(form);
    submitDraft(form,dom);await waitUI();assert.ok(confirmDraft(form).hidden);
    assert.match(form.querySelector('[role="status"]').textContent,/Предложението не е потвърдено/u);
    respond=()=>ok({proposal:{...previewFixture,artifactType:"text/csv"}});submitDraft(form,dom);await waitUI();
    assert.ok(confirmDraft(form).hidden);
    assert.match(form.querySelector('[role="status"]').textContent,/Предложението не е потвърдено/u);
    respond=()=>ok({proposal:previewFixture});submitDraft(form,dom);await waitUI();assert.ok(!confirmDraft(form).hidden);
    [...form.querySelectorAll("button")].find(x=>x.textContent==="Редактирай предложението").click();
    assert.equal(form.querySelector('[name="subject"]').disabled,false);fillDraft(form,"New subject");
    let release;respond=()=>new Promise(resolve=>{release=resolve});
    submitDraft(form,dom);await waitUI();
    document.dispatchEvent(new dom.window.Event("novarium:signed-in"));
    release(ok({proposal:previewFixture}));await waitUI();
    confirmDraft(form).click();await waitUI();
    assert.ok(calls.every(x=>x.path.endsWith("/preview")));
    assert.equal(calls.length,4);
  }finally{globalThis.document=priorDoc;globalThis.fetch=priorFetch;dom.window.close()}
});

test("execution-path provenance distinguishes worker evidence from an automatic schedule or legacy record", () => {
  const priorDoc = globalThis.document;
  const dom = new JSDOM("");
  globalThis.document = dom.window.document;
  try {
    const job = completeJob();
    const cardText = () => taskCard(job, true, () => {}).textContent;
    assert.equal(validPersonalResult(job), true);
    assert.match(cardText(), /стария резултат не е записан/u);
    job.result.executionPath = "due_worker";
    assert.equal(validPersonalResult(job), false);
    assert.doesNotMatch(cardText(), /фонов работник/u);
    job.history[0].executionPath = "due_worker";
    assert.equal(validPersonalResult(job), true);
    assert.match(
      cardText(),
      /фонов работник \(не доказва автоматичен график\)/u,
    );
    job.result.executionPath = job.history[0].executionPath = "interactive";
    assert.match(cardText(), /ръчно стартиране/u);
    job.result.executionPath = job.history[0].executionPath = "scheduler";
    assert.equal(validPersonalResult(job), false);
  } finally {
    globalThis.document = priorDoc;
    dom.window.close();
  }
});
