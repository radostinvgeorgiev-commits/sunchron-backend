// Only a clear, standalone command that names one existing NovariumAI task
// starts a real agent session. Every other mention of the agent together with
// a task id is ambiguous: it must be clarified, not guessed.
const TASK_ID = "(task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})";
const ACTION = "(?:възложи|предай|назначи|дай|assign|delegate|hand\\s+off)";
const TASK = "(?:(?:задач(?:а|ата)|task)\\s+)?";
const PREFIX = "(?:(?:моля|please)[,\\s]+)?";
const TO = "(?:на|към|to)";
const mentionsTask = new RegExp(TASK_ID, "iu");

function taskIntentFor(agent, mention) {
  const patterns = [
    new RegExp(`^${PREFIX}${ACTION}\\s+${TASK}${TASK_ID}\\s+${TO}\\s+${agent}[.!\\s]*$`, "iu"),
    new RegExp(`^${PREFIX}${ACTION}\\s+(?:${TO}\\s+)?${agent}\\s+${TASK}${TASK_ID}[.!\\s]*$`, "iu"),
  ];
  const mentionsAgent = new RegExp(`(?<!\\p{L})(?:${mention})(?!\\p{L})`, "iu");
  return (message) => {
    const text = typeof message === "string" ? message.trim() : "";
    if (!mentionsAgent.test(text) || !mentionsTask.test(text)) return null;
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match) {
        return Object.freeze({ kind: "existing", taskId: match[1].toLowerCase() });
      }
    }
    return Object.freeze({ kind: "ambiguous" });
  };
}

export const claudeAgentTaskIntent = taskIntentFor(
  "(?:(?:claude|клод)(?:\\s+code)?(?:\\s+(?:агент(?:а|ът)?|agent))?)",
  "claude|клод",
);
export const codexAgentTaskIntent = taskIntentFor(
  "(?:(?:codex|кодекс)(?:\\s+cloud)?(?:\\s+(?:агент(?:а|ът)?|agent))?)",
  "codex|кодекс",
);
