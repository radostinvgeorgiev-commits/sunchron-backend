import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";

import {
  agentChatMessage,
  agentResultOperations,
  agentRunIdFor,
  AGENT_SECRET_PATTERN,
  CODEX_RUN_KIND,
  mayStartAgain,
  openAgentStores,
  readAssignableTask,
  recordAgentStart,
  reserveAgentRun,
  withAgentCheckpoint,
} from "./agentRunCore.js";
import { codexAgentTaskIntent } from "./claudeAgentIntent.js";
import { isFirestoreWriteConflict } from "./firestoreMcpOAuthStore.js";
import { executeAuditedWriteAction, isAuditSafetyError } from "./permissionService.js";
import { logSafeError } from "../utils/safeLogging.js";

// Hands one existing NovariumAI task to a Codex Cloud thread through the
// official Codex CLI, `codex exec --cloud --env <id> --json`, on the owner's
// own ChatGPT sign-in. Only the thin client runs here; the agent works in the
// saved cloud environment. No API key, no model call, no copied sign-in file.
// See docs/CODEX_CLOUD_AGENT.md for what is proven and what is not.
export const CODEX_CLOUD_CAPABILITY = "code.codex-agent-task";
export const CODEX_CLOUD_ACTION = "codex.agent.assignment";
export const CODEX_CLOUD_CLI_VERSION = "codex-cli 0.180.0";
export const CODEX_CLOUD_REPOSITORY = "radostinvgeorgiev-commits/sunchron-backend";

const SOURCE = CODEX_RUN_KIND.mode;
const CODEX_URL = "https://chatgpt.com/codex";
const START_MS = 60_000;
const RUN_MS = 30 * 60_000;
const PREFLIGHT_MS = 20_000;
const MAX_RESULT_LENGTH = 4_000;
const MAX_LINE = 1_000_000;
const MAX_ATTEMPTS = 3;
const ENVIRONMENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,79}$/u;
const THREAD_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const SIGN_IN_REQUIRED = /Sign in with ChatGPT and reopen Codex to use Cloud/u;
// The client gets nothing else from the server's environment.
const PASSED_ENVIRONMENT = [
  "PATH",
  "LANG",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
];

export class CodexCloudError extends Error {
  constructor(message, status = 502, code = "CODEX_CLOUD_ERROR") {
    super(message);
    this.name = "CodexCloudError";
    this.status = status;
    this.code = code;
  }
}

const KIND = Object.freeze({
  ...CODEX_RUN_KIND,
  error: (message, status, suffix) =>
    new CodexCloudError(message, status, `CODEX_CLOUD_${suffix}`),
});

const blocker = (code, message, status = 503) =>
  new CodexCloudError(message, status, `CODEX_CLOUD_${code}`);

function configuration(env) {
  // Cloud Run keeps no files between instances and holds the site's secrets.
  // There is no supported way to keep the CLI sign-in there.
  if (String(env.K_SERVICE || "").trim()) {
    throw blocker(
      "AUTH_NOT_DURABLE",
      "Codex не е пускан: на сървъра на сайта (Cloud Run) входът в ChatGPT не може да се пази трайно по официално поддържан начин, а там са и тайните на сайта. Нужен е отделно одобрен доверен изпълнител.",
    );
  }
  const cli = String(env.CODEX_CLOUD_CLI || "").trim();
  const home = String(env.CODEX_CLOUD_HOME || "").trim();
  const [environmentId = "", repository = "", ...rest] = String(env.CODEX_CLOUD_ENVIRONMENT || "")
    .trim()
    .split("@");
  const temporary = resolve(tmpdir());
  const wrong = [
    [isAbsolute(cli), "пътят до официалния Codex CLI (CODEX_CLOUD_CLI)"],
    [
      isAbsolute(home) && resolve(home) !== temporary && !resolve(home).startsWith(temporary + sep),
      "трайната папка с входа (CODEX_CLOUD_HOME)",
    ],
    [
      !rest.length && ENVIRONMENT_ID.test(environmentId) && repository === CODEX_CLOUD_REPOSITORY,
      `потвърдената облачна среда във вида <номер>@${CODEX_CLOUD_REPOSITORY} (CODEX_CLOUD_ENVIRONMENT)`,
    ],
  ]
    .filter(([right]) => !right)
    .map(([, name]) => name);
  if (wrong.length) {
    throw blocker(
      "NOT_CONFIGURED",
      `Codex не е пускан. В настройките на сървъра липсва или не е в правилния вид: ${wrong.join(", ")}.`,
    );
  }
  return { cli, home: resolve(home), environmentId };
}

// What is missing, in words that are safe to show, or "" when all is set.
export function codexCloudConfigurationProblem(env = process.env) {
  try {
    configuration(env);
    return "";
  } catch (error) {
    return error.message;
  }
}

export const isCodexCloudConfigured = (env = process.env) => !codexCloudConfigurationProblem(env);

function childEnvironment(env, home) {
  return {
    ...Object.fromEntries(PASSED_ENVIRONMENT.filter((name) => env[name]).map((name) => [name, env[name]])),
    HOME: home,
    CODEX_HOME: home,
  };
}

// A short local command of the CLI: it starts no thread and uses no model.
function ask(spawnImpl, cli, args, env) {
  return new Promise((done) => {
    let output = "";
    let child;
    try {
      child = spawnImpl(cli, args, { env, stdio: ["ignore", "pipe", "pipe"], timeout: PREFLIGHT_MS });
    } catch {
      return done({ code: null, output });
    }
    const collect = (chunk) => {
      output = (output + chunk).slice(-4_000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", () => done({ code: null, output }));
    child.once("close", (code) => done({ code, output }));
  });
}

async function preflight(spawnImpl, config, env) {
  const clean = childEnvironment(env, config.home);
  const version = await ask(spawnImpl, config.cli, ["--version"], clean);
  if (version.code !== 0) {
    throw blocker("CLI_UNAVAILABLE", "Codex не е пускан: официалният Codex CLI не тръгва на този сървър.");
  }
  if (!version.output.split("\n").includes(CODEX_CLOUD_CLI_VERSION)) {
    throw blocker(
      "CLI_UNSUPPORTED",
      `Codex не е пускан: облачната връзка е проверена само с ${CODEX_CLOUD_CLI_VERSION}.`,
    );
  }
  const login = await ask(spawnImpl, config.cli, ["login", "status"], clean);
  if (login.code !== 0 || !login.output.split(/\r?\n/u).includes("Logged in using ChatGPT")) {
    throw blocker(
      "NOT_SIGNED_IN",
      "Codex не е пускан: няма действащ официален вход с ChatGPT (codex login --device-auth) в трайната папка.",
    );
  }
}

const uncertainStart = (status = 502) =>
  blocker(
    "START_UNCERTAIN",
    `Не е сигурно дали Codex нишката е започнала. Не пускам втора. Провери в ${CODEX_URL} , после натисни „Освободи“ при това изпълнение, преди да възложиш пак.`,
    status,
  );

function promptFor(assignment) {
  return [
    "Задачата е възложена от аватара на NovariumAI по изрична команда на собственика.",
    "Само четене на хранилището: без промяна на код, commit, branch, PR, issue, коментар, merge, пускане, права, ключове и Google Cloud.",
    "Отговори на български, до 1500 знака, без ключове и лични данни.",
    "",
    assignment,
  ].join("\n");
}

// Runs the one `exec --cloud` process. `started` settles with the thread id;
// `ended` with what the event stream said, never with a guess.
function openThread(spawnImpl, config, env, { prompt, cwd, startMs, runMs }) {
  let resolveStarted;
  let rejectStarted;
  const started = new Promise((done, fail) => {
    resolveStarted = done;
    rejectStarted = fail;
  });
  const ended = new Promise((done) => {
    let threadId = "";
    let turnStarted = false;
    let answer = "";
    let buffer = "";
    let errors = "";
    let settled = false;
    let child;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(startTimer);
      clearTimeout(runTimer);
      if (!turnStarted) rejectStarted(outcome.refusal || uncertainStart());
      done({ ...outcome, threadId });
    };
    // A silent start is unknown; the client is left to finish it.
    const startTimer = setTimeout(() => rejectStarted(uncertainStart(504)), startMs);
    const runTimer = setTimeout(() => {
      child?.kill();
      finish({ kind: "lost" });
    }, runMs);
    const read = (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event?.type === "thread.started") {
        if (threadId || typeof event.thread_id !== "string" || !THREAD_ID.test(event.thread_id)) {
          return finish({ kind: "lost" });
        }
        // CLI 0.180 prints the thread ID before submitting TurnStart.
        threadId = event.thread_id;
      } else if (threadId && event?.type === "turn.started") {
        if (turnStarted) return finish({ kind: "lost" });
        turnStarted = true;
        clearTimeout(startTimer);
        resolveStarted(threadId);
      } else if (turnStarted && event?.type === "item.completed" && event.item?.type === "agent_message") {
        if (event.item.phase != null && event.item.phase !== "final_answer") return;
        answer = typeof event.item.text === "string" ? event.item.text : "";
      } else if (turnStarted && event?.type === "turn.completed") {
        finish(answer.trim() ? { kind: "answer", answer } : { kind: "failed" });
      } else if (turnStarted && event?.type === "turn.failed") {
        finish({ kind: "failed" });
      }
    };
    const nothingStarted = () =>
      blocker("CLI_UNAVAILABLE", "Codex не е пускан: официалният Codex CLI не тръгва на този сървър.");
    try {
      child = spawnImpl(
        config.cli,
        ["exec", "--cloud", "--env", config.environmentId, "--json", "--skip-git-repo-check", "-"],
        { cwd, env: childEnvironment(env, config.home), stdio: ["pipe", "pipe", "pipe"] },
      );
    } catch {
      return finish({ kind: "lost", refusal: nothingStarted() });
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const lines = (buffer + chunk).split("\n");
      buffer = lines.pop().slice(-MAX_LINE);
      lines.forEach(read);
    });
    child.stderr.on("data", (chunk) => {
      errors = (errors + chunk).slice(-4_000);
    });
    child.once("error", (error) =>
      // Only a process that was never made proves that nothing was sent.
      finish({ kind: "lost", ...(error?.code === "ENOENT" || error?.code === "EACCES" ? { refusal: nothingStarted() } : {}) }),
    );
    child.once("close", () => {
      if (buffer) read(buffer);
      finish({
        kind: "lost",
        ...(!threadId && SIGN_IN_REQUIRED.test(errors)
          ? { refusal: blocker("NOT_SIGNED_IN", "Codex не започна работа: входът с ChatGPT вече не е действащ.") }
          : {}),
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
  return { started, ended };
}

const threadLine = (threadId) => `Нишка в Codex: ${threadId} (${CODEX_URL})`;

// The answer, the failure or the lost connection: saved once in the run, the
// task and the conversation that gave it. A released run stays untouched.
async function deliver(stores, { ownerId, taskId, attemptId, now }, outcome) {
  const clean = String(outcome.answer || "")
    .replace(/\r\n?/gu, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/gu, " ")
    .trim();
  const secret = AGENT_SECRET_PATTERN.test(clean);
  const state = outcome.kind === "answer" && !secret ? "completed" : outcome.kind === "lost" ? "lost" : "failed";
  const result =
    state !== "completed"
      ? ""
      : clean.length > MAX_RESULT_LENGTH
        ? `${clean.slice(0, MAX_RESULT_LENGTH)}\n[отговорът е съкратен]`
        : clean;
  const report = {
    completed: result,
    failed: secret
      ? "Отговорът приличаше на съдържание с тайна или ключ и не е записан."
      : "Codex приключи без отговор. Задачата може да се възложи пак с нова команда.",
    lost: `Връзката с Codex прекъсна, преди да дойде отговор. Работата там може да продължава. Провери в ${CODEX_URL} , после натисни „Освободи“, преди да възложиш пак.`,
  }[state];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const run = await stores.run(ownerId, taskId);
      const agent = run?.data.codexAgent;
      if (agent?.attemptId !== attemptId || run.data.status === "cancelled" || agent.delivered) return;
      const task = await stores.task(ownerId, taskId);
      const at = new Date(now()).toISOString();
      const data = withAgentCheckpoint(KIND, run.data, {
        at,
        status: { completed: "completed", failed: "failed", lost: "running" }[state],
        message: report,
        source: SOURCE,
        nextAction: state === "completed" ? null : `Провери в ${CODEX_URL}`,
        agent: {
          state,
          delivered: true,
          ...(outcome.threadId ? { threadId: outcome.threadId } : {}),
          ...(result ? { result, completedAt: at } : {}),
        },
        ...(state === "completed"
          ? {
              verificationEvidence: [
                {
                  source: CODEX_URL,
                  facts: [`Отговорът дойде от Codex CLI за нишка ${outcome.threadId}.`],
                  verified: false,
                },
              ],
            }
          : {}),
      });
      const title = run.data.steps[0].title;
      await stores.commit(
        agentResultOperations(stores, {
          run,
          runData: data,
          taskId,
          task,
          note: `${state === "completed" ? "Резултат от Codex агент" : "Codex агент без резултат"}: ${report.replace(/\s*\n\s*/gu, " ")}`,
          message: agentChatMessage(KIND, {
            ownerId,
            run,
            attemptId,
            at,
            content: [
              state === "completed"
                ? `Codex агентът върна резултат по „${title}“:`
                : `Codex агентът не върна резултат по „${title}“.`,
              "",
              report,
              "",
              `Задача: ${taskId}`,
              `Изпълнение: ${run.id}`,
              ...(outcome.threadId ? [threadLine(outcome.threadId)] : []),
              ...(state === "completed"
                ? ["Това е отговорът на агента. NovariumAI не е проверил съдържанието му."]
                : []),
            ].join("\n"),
          }),
          at,
        }),
      );
      return;
    } catch (error) {
      if (!isFirestoreWriteConflict(error) || attempt === MAX_ATTEMPTS) {
        logSafeError("[Codex cloud] Result not saved", error);
        return;
      }
    }
  }
}

function receiptFor(row, extra = {}) {
  const { taskId, state, threadId, result } = row.data.codexAgent;
  return Object.freeze({
    taskId,
    taskTitle: row.data.steps[0].title,
    runId: row.id,
    state,
    ...(threadId ? { threadId } : {}),
    ...(result ? { result } : {}),
    ...extra,
  });
}

export async function dispatchCodexCloudTask(
  { ownerId, role, sessionId, message } = {},
  {
    env = process.env,
    spawnImpl = spawn,
    now = Date.now,
    documentStore,
    executeWrite = executeAuditedWriteAction,
    startMs = START_MS,
    runMs = RUN_MS,
    onBackground = () => {},
  } = {},
) {
  if (role !== "owner" || typeof ownerId !== "string" || !ownerId.trim()) {
    throw blocker(
      "OWNER_REQUIRED",
      "Връзката към Codex агента е през личния акаунт на собственика и е достъпна само за него.",
      403,
    );
  }
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw blocker("SESSION_REQUIRED", "Липсва разговор за връщане на резултата. Codex не е пускан.", 400);
  }
  const intent = codexAgentTaskIntent(message);
  if (intent?.kind !== "existing") {
    throw blocker(
      "TASK_AMBIGUOUS",
      "Посочи точно една съществуваща задача, например „Възложи задача task-… на Codex агента“.",
      400,
    );
  }
  const { taskId } = intent;
  const stores = openAgentStores(KIND, { env, documentStore });
  await stores.task(ownerId, taskId);
  const existing = await stores.run(ownerId, taskId);
  // A saved run is shown even when a new start is no longer possible.
  if (existing && !mayStartAgain(KIND, existing)) return receiptFor(existing, { repeated: true });
  const config = configuration(env);
  await preflight(spawnImpl, config, env);
  const ready = () => readAssignableTask(stores, KIND, { ownerId, taskId });
  await ready();
  return executeWrite({
    action: CODEX_CLOUD_ACTION,
    capability: CODEX_CLOUD_CAPABILITY,
    actor: "novarium-codex-agent",
    ownerId,
    sessionId,
    resource: taskId,
    details: `codex-agent-assignment:${taskId}`,
    auditDecision: "allowed",
    execute: async () => {
      // An empty folder: the client has no local code to read or change.
      const cwd = await mkdtemp(join(tmpdir(), "novarium-codex-cloud-"));
      const removeFolder = () => rm(cwd, { recursive: true, force: true }).catch(() => {});
      let thread;
      try {
        const runId = agentRunIdFor(KIND, ownerId, taskId);
        const { row, assignment, won } = await reserveAgentRun(stores, KIND, {
          ownerId,
          taskId,
          sessionId,
          runId,
          now,
          ready,
        });
        if (!won) return receiptFor(row, { repeated: true });
        const own = { ownerId, taskId, attemptId: row.data.codexAgent.attemptId, now };
        thread = openThread(spawnImpl, config, env, {
          prompt: promptFor(assignment),
          cwd,
          startMs,
          runMs,
        });
        let threadId;
        let failure;
        try {
          threadId = await thread.started;
        } catch (error) {
          failure = error;
        }
        const uncertain = failure?.code === "CODEX_CLOUD_START_UNCERTAIN";
        const saved = await recordAgentStart(stores, KIND, own, {
          ...(failure
            ? {
                status: uncertain ? "running" : "failed",
                message: failure.message,
                source: "orchestrator",
                agent: { state: uncertain ? "uncertain" : "refused" },
              }
            : {
                status: "running",
                message: `Codex Cloud започна работа: ${threadId}`,
                source: SOURCE,
                agent: { state: "started", threadId },
              }),
        });
        // Also after an unclear start: a late answer is still delivered.
        onBackground(
          thread.ended
            .then((outcome) =>
              // A refusal is already saved and nothing ran.
              outcome.refusal ? undefined : deliver(stores, own, outcome),
            )
            .catch((error) => logSafeError("[Codex cloud] Result not handled", error))
            .finally(removeFolder),
        );
        if (failure) {
          if (uncertain) failure.runId = runId;
          throw failure;
        }
        return saved
          ? receiptFor(saved)
          : receiptFor(row, { state: "started", threadId, notSaved: true });
      } finally {
        if (!thread) await removeFolder();
      }
    },
  });
}

export function formatCodexCloudDispatch(receipt) {
  const task = `Задача: ${receipt.taskId}`;
  const thread = receipt.threadId ? [threadLine(receipt.threadId)] : [];
  if (receipt.repeated && receipt.state === "completed") {
    return [
      `Codex вече върна резултат по „${receipt.taskTitle}“. Не пускам втора нишка.`,
      receipt.result,
      task,
      ...thread,
    ].join("\n");
  }
  if (receipt.repeated) {
    return [
      `Има запазено изпълнение на Codex по „${receipt.taskTitle}“ без резултат. Не пускам втора нишка.`,
      task,
      ...thread,
      `Внимание: „Освободи“ освобождава задачата само тук и не спира работата в Codex. Първо провери в ${CODEX_URL} .`,
    ].join("\n");
  }
  return [
    `Възложих задачата на Codex Cloud: „${receipt.taskTitle}“.`,
    task,
    ...thread,
    receipt.notSaved
      ? "Внимание: нишката е започнала, но номерът ѝ не можа да се запише при задачата. Не пускай втора."
      : "Работата е започнала, но още няма резултат. Той ще се появи в този разговор и ще се запише в същата задача.",
  ].join("\n");
}

// Why an assignment did not go through, never the raw error.
export function codexCloudFailureText(error, english = false) {
  const code = error?.code === "CAPABILITY_NOT_CONFIGURED" ? "CODEX_CLOUD_NOT_CONFIGURED" : error?.code;
  if (error instanceof CodexCloudError || code === "CODEX_CLOUD_NOT_CONFIGURED") {
    if (!english) return error.message;
    return code === "CODEX_CLOUD_START_UNCERTAIN"
      ? `It is not certain whether the Codex thread started. No second one is started. Check ${CODEX_URL} , then press “Освободи” (release) on this run. (${code})`
      : `Codex was not started. (${code})`;
  }
  if (isAuditSafetyError(error) && error.code !== "AUDIT_UNAVAILABLE") {
    return english
      ? `Codex may have started, but the action could not be logged. Check ${CODEX_URL} before assigning again.`
      : `Codex може да е започнал, но действието не можа да се запише в журнала. Провери в ${CODEX_URL} , преди да възложиш пак.`;
  }
  return english
    ? "The task could not be read or saved, so Codex was not started."
    : "Задачата не можа да се прочете или запази, затова Codex не е пускан. Възложи я пак след малко.";
}
