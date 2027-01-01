// Standalone local browser acceptance using real app UI and personal skill
// routes/services with isolated synthetic tenants, in-process document store
// and zero provider/network calls. Not a real Cloud Scheduler/Firestore test.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { voiceRequestBinding } from "../../src/utils/voiceBinding.js";
import express from "express";
import request from "supertest";
import { createLocalDocumentStore } from "../../src/services/localDocumentStore.js";
import { createPersonalSkillService } from "../../src/services/personalSkillService.js";
import {
  createPersonalSkillsRouter,
  createPersonalSkillWorkerRouter,
} from "../../src/routes/personalSkillsRouter.js";
import { startStubServer } from "./stub-server.mjs";
import {
  BROWSER_FIXTURE_URL,
  visibleBrowserEntry,
} from "./browser-entry-flow.mjs";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE || "playwright"
);
const stub = await startStubServer();
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : {}),
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
let clock = Date.parse("2026-12-27T06:00:00Z");
const secret = "synthetic-only-worker-secret-1234567890";
const store = createLocalDocumentStore();
const newService = () =>
  createPersonalSkillService({
    store,
    now: () => clock,
    env: { REMINDER_CRON_SECRET: secret },
  });
let service = newService();
let interruptAck = false;
let completedBeforeLostAck = null;
const accounts = {
  owner: { role: "owner", memoryOwnerId: "fixture-durable-owner" },
  member: { role: "member", memoryOwnerId: "fixture-durable-member" },
};
const api = express().set("trust proxy", 1).use(express.json());
api.use("/api/personal-skills", (req, res, next) => {
  req.owner = accounts[req.get("X-Test-Role")];
  return createPersonalSkillsRouter({ service })(req, res, next);
});
api.use("/api/internal/personal-skills", (req, res, next) =>
  createPersonalSkillWorkerRouter({
    cronSecret: secret,
    service: {
      async runDue(options) {
        const receipt = await service.runDue(options);
        if (interruptAck) {
          interruptAck = false;
          completedBeforeLostAck = receipt;
          // The result is already committed, but the caller has no successful
          // acknowledgement. This models an interruption at the HTTP ack
          // boundary; it is not a real Cloud Run process kill.
          throw new Error("Synthetic worker interrupted before acknowledgment");
        }
        return receipt;
      },
    },
  })(req, res, next),
);
const requests = request(api);
const localApi = (role, method, path, body) => {
  const operation = requests[method.toLowerCase()](path)
    .set("X-Test-Role", role)
    .set("Host", "novarium.test")
    .set("X-Forwarded-Proto", "https")
    .set("Origin", "https://novarium.test")
    .set("Sec-Fetch-Site", "same-origin");
  return body === undefined ? operation : operation.send(body);
};
const tick = () =>
  requests
    .post("/api/internal/personal-skills/run-due")
    .set("X-Reminder-Cron-Secret", secret);
const scheduled = {
  skillId: "marketing/campaign-file",
  input: {
    product: "Synthetic only",
    audience: "Test",
    benefit: "Local template",
    goal: "Fixture",
    callToAction: "Read",
  },
  permissions: [],
  budgetUnits: 0,
  schedule: "daily",
  timezone: "Europe/Sofia",
  localTime: "09:00",
};
const calls = [];
const modelCalls = [];
async function open(role, viewport) {
  const page = await browser.newPage({ viewport, locale: "bg-BG" });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === stub.origin) return route.continue();
    if (
      url.href === BROWSER_FIXTURE_URL &&
      route.request().isNavigationRequest()
    ) {
      return route.fulfill({
        contentType: "text/html",
        body: "<h1>Synthetic browser address fixture</h1>",
      });
    }
    return route.abort();
  });
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({
      json: {
        configured: true,
        registrationEnabled: true,
        authProvider: "identity-platform",
        authenticated: true,
        user: {
          id: accounts[role].memoryOwnerId,
          email: role + "@example.test",
          displayName: "Fixture",
          role,
          voiceBinding: voiceRequestBinding({...accounts[role], role, authProvider: "identity-platform"}),
        },
      },
    }),
  );
  await page.route("**/api/personal-skills**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const method = req.method();
    calls.push({ role, method, path });
    const body = method === "GET" ? undefined : req.postDataJSON();
    const result = await localApi(role, method, path, body);
    return route.fulfill({
      status: result.status,
      headers: {
        "content-type": result.headers["content-type"] || "application/json",
      },
      body: result.text || JSON.stringify(result.body),
    });
  });
  await page.route("**/chat/chat", (route) => {
    modelCalls.push("unexpected model request");
    return route.abort();
  });
  await page.goto(stub.origin + "/?lang=bg", { waitUntil: "domcontentloaded" });
  await page.locator("#chatInput").waitFor({ state: "visible" });
  await page.waitForFunction(
    (role) => document.body.dataset.userRole === role,
    role,
  );
  return page;
}
const desktop = { width: 1280, height: 800 };
const mobile = { width: 390, height: 844 };
const day = async (page) => {
  await page.locator("#nvRailProjects").click();
  await page.locator("[data-v2-day-runs]").waitFor({ state: "visible" });
};
try {
  // Both roles on both layouts, pressing only the publicly visible More entry.
  for (const role of ["owner", "member"]) {
    for (const viewport of [desktop, mobile]) {
      const page = await open(role, viewport);
      try {
        await visibleBrowserEntry(page, { role, fixture: true });
        console.log("PASS visible More browser entry", role, viewport.width);
      } finally {
        await page.close();
      }
    }
  }

  // Schedule a harmless template task, observe it in the tab, then close
  // the tab BEFORE server-side worker action. No browser timer is involved.
  const ownerJob = (
    await localApi("owner", "POST", "/api/personal-skills", {
      ...scheduled,
      idempotencyKey: "fixture-durable-owner-0001",
      title: "Owner recovery fixture",
    }).expect(201)
  ).body.job;
  let page = await open("owner", desktop);
  await day(page);
  await page
    .locator('[data-v2-day-run="' + ownerJob.id + '"]')
    .getByText("Насрочена", { exact: true })
    .waitFor();
  await page.close();
  clock = Date.parse(ownerJob.nextRunAt);
  interruptAck = true;
  await tick().expect(503);
  assert.equal(completedBeforeLostAck.completed, 1);
  // Recreate service on the SAME fixture document store. Replaying a lost
  // ack cannot write a duplicate occurrence. No production DB was used.
  service = newService();
  assert.equal((await tick().expect(200)).body.claimed, 0);
  const own = (
    await localApi("owner", "GET", "/api/personal-skills").expect(200)
  ).body.jobs;
  assert.equal(own.length, 1);
  const recovered = own[0];
  assert.equal(recovered.id, ownerJob.id);
  assert.equal(recovered.history.length, 1);
  assert.equal(
    recovered.history[0].occurrenceId,
    recovered.result.occurrenceId,
  );
  assert.equal(recovered.result.executionPath, "due_worker");
  assert.equal(recovered.result.artifacts.length, 1);
  const artifact = recovered.result.artifacts[0];
  assert.equal(recovered.history[0].artifacts[0].sha256, artifact.sha256);
  const download = await localApi(
    "owner",
    "GET",
    "/api/personal-skills/" + ownerJob.id + "/artifacts/" + artifact.id,
  ).expect(200);
  assert.equal(
    createHash("sha256").update(download.text).digest("hex"),
    artifact.sha256,
  );
  assert.equal(download.headers["x-artifact-sha256"], artifact.sha256);
  await localApi(
    "member",
    "GET",
    "/api/personal-skills/" + ownerJob.id + "/artifacts/" + artifact.id,
  ).expect(404);
  page = await open("owner", desktop);
  await day(page);
  const recoveredCard = page.locator('[data-v2-day-run="' + ownerJob.id + '"]');
  await recoveredCard
    .getByText("Последно успешно изпълнение: фонов работник", { exact: false })
    .waitFor();
  assert.ok((await recoveredCard.innerText()).includes(artifact.sha256));
  assert.equal(
    await recoveredCard.locator("a[download]").count(),
    recovered.result.artifacts.length,
  );
  await page.close();
  console.log(
    "PASS close tab → completed before lost ack → recover same ID/checksum/one occurrence",
    ownerJob.id,
    artifact.sha256,
  );

  // Another tenant presses the actual Stop button BEFORE the due time.
  const memberJob = (
    await localApi("member", "POST", "/api/personal-skills", {
      ...scheduled,
      localTime: "10:00",
      idempotencyKey: "fixture-durable-member-0001",
      title: "Member stop fixture",
    }).expect(201)
  ).body.job;
  page = await open("member", mobile);
  await day(page);
  const stoppedCard = page.locator('[data-v2-day-run="' + memberJob.id + '"]');
  await stoppedCard.getByText("Насрочена", { exact: true }).waitFor();
  assert.equal(
    await page.locator('[data-v2-day-run="' + ownerJob.id + '"]').count(),
    0,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await stoppedCard.getByRole("button", { name: "Спри", exact: true }).click();
  await stoppedCard.getByText("Спряна", { exact: true }).waitFor();
  await page.close();
  // Member due at 10:00 today, before owner's next-day recurrence.
  // The cancelled job must not be claimable, even after reopening.
  clock = Date.parse(memberJob.nextRunAt);
  service = newService();
  assert.equal((await tick().expect(200)).body.claimed, 0);
  page = await open("member", mobile);
  await day(page);
  await page
    .locator('[data-v2-day-run="' + memberJob.id + '"]')
    .getByText("Спряна", { exact: true })
    .waitFor();
  const stopped = (
    await localApi("member", "GET", "/api/personal-skills").expect(200)
  ).body.jobs;
  assert.equal(stopped.length, 1);
  assert.equal(stopped[0].id, memberJob.id);
  assert.equal(stopped[0].status, "cancelled");
  assert.equal(stopped[0].result, null);
  assert.equal(stopped[0].history.length, 0);
  assert.ok(
    calls.some((x) => x.role === "member" && x.path.endsWith("/cancel")),
  );
  await page.close();
  console.log(
    "PASS Stop before due → close tab → new service/tick → reopen with no output",
  );
  assert.deepEqual(modelCalls, []);
} finally {
  await browser.close();
  await new Promise((resolve) => stub.server.close(resolve));
}
