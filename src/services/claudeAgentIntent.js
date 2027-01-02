// Only a clear, standalone command that names one existing NovariumAI task
// starts a real Claude Code session. Every other mention of the agent
// together with a task id is ambiguous: it must be clarified, not guessed.
const TASK_ID = "(task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})";
const AGENT =
  "(?:(?:claude|клод)(?:\\s+code)?(?:\\s+(?:агент(?:а|ът)?|agent))?)";
const ACTION = "(?:възложи|предай|назначи|дай|assign|delegate|hand\\s+off)";
const TASK = "(?:(?:задач(?:а|ата)|task)\\s+)?";
const PREFIX = "(?:(?:моля|please)[,\\s]+)?";
const TO = "(?:на|към|to)";
const patterns = [
  new RegExp(`^${PREFIX}${ACTION}\\s+${TASK}${TASK_ID}\\s+${TO}\\s+${AGENT}[.!\\s]*$`, "iu"),
  new RegExp(`^${PREFIX}${ACTION}\\s+(?:${TO}\\s+)?${AGENT}\\s+${TASK}${TASK_ID}[.!\\s]*$`, "iu"),
];
// The owner's approved queue: what may start by itself later, what was
// accepted, and the stop. The same strictness: only these exact sentences.
const FOR_AGENT = `(?:за|на|към|по|for)\\s+${AGENT}`;
const TASKS = "(?:(?:задач(?:а|ата|и|ите)|tasks?)\\s+)?";
const LIST = `${TASK_ID}(?:(?:\\s*,\\s*|\\s+(?:и|and)\\s+)${TASK_ID}){0,4}`;
const queuePatterns = [
  [
    "approve",
    new RegExp(
      `^${PREFIX}(?:одобри|approve)\\s+${TASK}${TASK_ID}\\s+${FOR_AGENT}(?:\\s+(?:след|after)\\s+${TASKS}(?<after>${LIST}))?(?:\\s+(?:с\\s+приемане|with\\s+acceptance)\\s+(?<plan>[a-z0-9-]{3,40}?))?[.!\\s]*$`,
      "iu",
    ),
  ],
  [
    "accept",
    new RegExp(
      `^${PREFIX}(?:приемам|accept)\\s+(?:(?:резултата|the\\s+result)\\s+)?(?:(?:на|of)\\s+)?${TASK}${TASK_ID}\\s+${FOR_AGENT}(?:\\s+(?:(?<nocode>без\\s+код|without\\s+code)|(?:с|with)\\s+PR\\s*#?(?<pull>\\d{1,6})\\s+(?:на|at)\\s+(?<sha>[a-f0-9]{40})))?[.!\\s]*$`,
      "iu",
    ),
  ],
];
queuePatterns.push([
  "live",
  new RegExp(
    `^${PREFIX}(?:потвърждавам|confirm)\\s+(?:живата|жива|the\\s+live|live)\\s+(?:проба|test)\\s+(?:(?:на|of)\\s+)?${TASK}${TASK_ID}\\s+${FOR_AGENT}[.!\\s]*$`,
    "iu",
  ),
]);
queuePatterns.push([
  "release",
  new RegExp(
    `^${PREFIX}(?:потвърждавам\\s*,?\\s+че\\s+сесията\\s+(?:по|на)|confirm\\s+the\\s+session\\s+of)\\s+${TASK}${TASK_ID}\\s+${FOR_AGENT}\\s+(?:е\\s+спряна|is\\s+stopped)[.!\\s]*$`,
    "iu",
  ),
]);
const TASKLESS = [
  ["continue", new RegExp(`^${PREFIX}(?:продължи|continue)\\s+(?:одобрените\\s+задачи|the\\s+approved\\s+tasks)\\s+${FOR_AGENT}[.!\\s]*$`, "iu")],
  ["stop", new RegExp(`^${PREFIX}(?:спри|stop)\\s+(?:одобрените\\s+задачи|the\\s+approved\\s+tasks)\\s+${FOR_AGENT}[.!\\s]*$`, "iu")],
];

const mentionsAgent = /(?<!\p{L})(?:claude|клод)(?!\p{L})/iu;
const mentionsTask = new RegExp(TASK_ID, "iu");

export function claudeAgentTaskIntent(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!mentionsAgent.test(text)) return null;
  for (const [action, pattern] of TASKLESS) {
    if (pattern.test(text)) return Object.freeze({ kind: "existing", action });
  }
  if (!mentionsTask.test(text)) return null;
  for (const [action, pattern] of queuePatterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const { after, pull, sha, nocode, plan } = match.groups || {};
    const taskId = match[1].toLowerCase();
    return Object.freeze({
      kind: "existing",
      action,
      taskId,
      ...(action === "approve"
        ? { dependsOn: Object.freeze([...new Set((after || "").toLowerCase().match(new RegExp(TASK_ID, "gu")) || [])]) }
        : {}),
      ...(plan ? { plan: plan.toLowerCase() } : {}),
      ...(pull ? { pull: Number(pull), sha: sha.toLowerCase() } : {}),
      ...(nocode ? { noCode: true } : {}),
    });
  }
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) {
      return Object.freeze({ kind: "existing", taskId: match[1].toLowerCase() });
    }
  }
  return Object.freeze({ kind: "ambiguous" });
}
