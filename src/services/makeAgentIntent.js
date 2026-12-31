// Only a standalone command that names one existing task runs the allowlisted
// Make scenario. Anything else is never guessed.
const COMMAND =
  /^(?:(?:моля|please)[,\s]+)?(?:пусни|изпълни|run)\s+(?:the\s+)?make\s+(?:сценари(?:я|й|ят)|scenario)\s+(?:(?:по|за|for|on)\s+)?(?:(?:задач(?:а|ата)|task)\s+)?(task-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})[.!\s]*$/iu;

export function makeScenarioTaskIntent(message) {
  const match = COMMAND.exec(typeof message === "string" ? message.trim() : "");
  return match ? Object.freeze({ taskId: match[1].toLowerCase() }) : null;
}
