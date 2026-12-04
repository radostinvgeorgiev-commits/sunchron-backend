import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";

import { createStorageReportHandler } from "../src/routes/health.js";
import { inspectStorageBackups } from "../src/services/storageHealthService.js";

const workflowUrl = new URL(
  "../.github/workflows/production-smoke.yml",
  import.meta.url,
);

test("production smoke targets the canonical Google Cloud production site", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  assert.match(workflow, /PRODUCTION_ORIGIN: https:\/\/novariumai\.com/u);
  // The old name's pages move there for good; its open MCP handshake stays.
  assert.match(workflow, /OLD_ORIGIN: https:\/\/cloudaicore\.com/u);
  assert.match(workflow, /Check the old name moves to novariumai\.com/u);
  assert.match(workflow, /test "\$\{moved\}" = "301 \$\{PRODUCTION_ORIGIN\}\/plans\?smoke=\$\{GITHUB_RUN_ID\}"/u);
  assert.match(workflow, /-H 'Accept: text\/html' "\$\{OLD_ORIGIN\}\/plans\?smoke=\$\{GITHUB_RUN_ID\}"/u);
  // A page opened through the site's service worker moves as well.
  assert.match(workflow, /-H 'Sec-Fetch-Mode: navigate' -H 'Sec-Fetch-Dest: empty' "\$\{OLD_ORIGIN\}\/plans\?worker=\$\{GITHUB_RUN_ID\}"/u);
  assert.match(workflow, /test "\$\{worker\}" = "301 \$\{PRODUCTION_ORIGIN\}\/plans\?worker=\$\{GITHUB_RUN_ID\}"/u);
  // /health is asked for like a page, so the check fails if it ever moves.
  assert.match(workflow, /-H 'Accept: text\/html' "\$\{OLD_ORIGIN\}\/health"\)"\n\s+echo "old name health: \$\{kept\}"\n\s+test "\$\{kept\}" = "200"/u);
  assert.match(workflow, /"\$\{OLD_ORIGIN\}\/mcp\?catalog-check=\$\{attempt\}"/u);
  assert.match(workflow, /Wait for exact Google Cloud production commit/u);
  assert.match(workflow, /required_matches=5/u);
  assert.match(workflow, /deployment-check=\$\{GITHUB_RUN_ID\}-\$\{attempt\}/u);
  assert.match(workflow, /Cache-Control: no-cache/u);
  assert.match(workflow, /curl --ipv4/u);
  assert.match(workflow, /health request failed \(curl/u);
  assert.doesNotMatch(
    workflow,
    /synchron\.foundation|DigitalOcean|Cloudflare|OpenSearch|Supabase|Copilot/iu,
  );
});

test("production smoke verifies Firestore, Identity Platform and honest backups", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  assert.match(workflow, /Check Firestore and Identity Platform dependencies/u);
  assert.match(workflow, /checks\.firestore\?\.status !== "healthy"/u);
  assert.match(workflow, /checks\.identityPlatform\?\.status !== "healthy"/u);
  assert.match(workflow, /provider !== "identity-platform"/u);
  assert.match(workflow, /status\.registrationEnabled !== true/u);
  assert.match(workflow, /Check honest Firestore backup boundary/u);
  assert.match(workflow, /firestore\?\.restoreTested !== false/u);
});

// The backup step's own script, run on the storage report the server builds
// for each real backup state: a ready backup and a schedule still waiting for
// its first backup pass; every state the server counts as a problem fails.
test("the backup step passes the states the server reports as healthy and fails the rest", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  const step = workflow.split("- name: Check honest Firestore backup boundary")[1];
  const script = /node -e '([^']*)'/u.exec(step)?.[1];
  assert.ok(script, "the backup step runs a node script");

  const database = "projects/novarium-test-1/databases/(default)";
  const now = new Date("2026-12-05T08:00:00.000Z");
  const daily = (createTime) => [{ name: `${database}/backupSchedules/a`, dailyRecurrence: {}, retention: "604800s", createTime }];
  const ready = (snapshotTime) => [{ database, state: "READY", snapshotTime }];
  const backupsOf = ({ schedules = [], backups = [], status = 200 }) =>
    inspectStorageBackups({
      env: { GOOGLE_CLOUD_PROJECT: "novarium-test-1", FIRESTORE_DATABASE_ID: "(default)" },
      loadAuthorization: async () => "Bearer test-token",
      now: () => now,
      fetchImpl: async (url) => ({
        ok: status >= 200 && status < 300,
        status,
        json: async () =>
          url.includes("/backupSchedules")
            ? { backupSchedules: schedules }
            : url.includes("/backups")
              ? { backups }
              : { name: database },
      }),
    });
  const storageReport = async (backups) => {
    const answer = {};
    const res = { setHeader() {}, status: () => res, json: (body) => { answer.body = body; } };
    await createStorageReportHandler({
      loadDependencies: async () => ({ status: "healthy", checks: {} }),
      loadBackups: async () => backups,
      now: () => now,
    })({}, res);
    return answer.body;
  };

  const cases = [
    ["verified", { schedules: daily("2026-11-01T10:00:00Z"), backups: ready("2026-12-05T02:00:00Z") }, 0],
    ["scheduled", { schedules: daily("2026-12-05T06:00:00Z") }, 0],
    ["no schedule", {}, 1],
    ["first backup missing", { schedules: daily("2026-12-01T06:00:00Z") }, 1],
    ["stale backup", { schedules: daily("2026-11-01T10:00:00Z"), backups: ready("2026-12-03T02:00:00Z") }, 1],
    ["no permission", { status: 403 }, 1],
  ];
  for (const [name, api, exitCode] of cases) {
    const report = await storageReport(await backupsOf(api));
    const run = spawnSync(process.execPath, ["-e", script], { input: JSON.stringify(report), encoding: "utf8" });
    assert.equal(run.status, exitCode, `${name}: ${JSON.stringify(report.backups)} ${run.stdout}${run.stderr}`);
  }
  // A report that claims a tested restore, or a write, fails even when ready.
  const verified = await storageReport(await backupsOf(cases[0][1]));
  for (const change of [{ restoreTested: true }, { readOnlyCheck: false }]) {
    const report = structuredClone(verified);
    Object.assign(report.backups.checks.firestore, change);
    const run = spawnSync(process.execPath, ["-e", script], { input: JSON.stringify(report), encoding: "utf8" });
    assert.equal(run.status, 1, JSON.stringify(change));
  }
});

test("production smoke verifies the current MCP catalog and OAuth boundary", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  for (const toolName of [
    "get_google_cloud_runtime_status",
    "list_available_capabilities",
    "list_action_history",
    "list_tasks",
    "create_task_draft",
    "list_projects",
  ]) {
    assert.match(workflow, new RegExp(toolName, "u"));
  }
  assert.match(workflow, /new Set\(names\)\.size === names\.length/u);
  assert.match(workflow, /scheme\.type === "noauth"/u);
  assert.match(workflow, /get_personal_context/u);
  assert.match(workflow, /challenge_status/u);
  assert.match(workflow, /mcp\/www_authenticate/u);
  assert.match(workflow, /error=\\"invalid_token\\"/u);
  assert.match(workflow, /AUTH_REQUIRED/u);
});

test("production smoke publishes a readable commit status without custom secrets", async () => {
  const workflow = await readFile(workflowUrl, "utf8");
  assert.match(workflow, /statuses:\s*write/u);
  assert.match(workflow, /if:\s*always\(\)/u);
  assert.match(workflow, /GH_TOKEN:\s*\$\{\{ github\.token \}\}/u);
  assert.match(workflow, /synchron\/production-smoke/u);
  assert.match(workflow, /statuses\/\$\{GITHUB_SHA\}/u);
  assert.doesNotMatch(workflow, /secrets\./u);
});

test("GitHub workflows do not publish through a retired deployment channel", async () => {
  const directory = new URL("../.github/workflows/", import.meta.url);
  const workflows = await Promise.all(
    (await readdir(directory)).map((name) =>
      readFile(new URL(name, directory), "utf8"),
    ),
  );
  const combined = workflows.join("\n");
  assert.doesNotMatch(combined, /actions\/deploy-pages/u);
  assert.doesNotMatch(combined, /actions\/upload-pages-artifact/u);
  assert.doesNotMatch(combined, /^\s*pages:\s*write\s*$/mu);
});
