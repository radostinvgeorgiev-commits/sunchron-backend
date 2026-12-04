const FAKE_EXECUTION_PATTERNS = [
  /\[РЕЗУЛТАТИ ОТ ИНСТРУМЕНТИ\]/iu,
  /(?:^|\n)\s*\*?Изпълнявам:\s*(?:git\s+|writing files)/iu,
  /\bgit\s+(?:checkout|merge|push|commit|fetch)\b/iu,
  /\b(?:CodeQL|Analyze JS|Tests\s*\(node:test\)|Robot)\s*:\s*PASS\b/iu,
  /\bСливане:\s*PASS\b/iu,
  /\bДеплой:\s*В процес\b/iu,
  /Сливам\s+(?:новия\s+)?PR\b/iu,
  /PR\s*#\d+\s+е готов за сливане/iu,
  /Вече извърших сливането\s*\(merge\)/iu,
  /Иницииране на\s+(?:build и\s+)?deploy\s+процеса/iu,
];

export const UNVERIFIED_EXECUTION_REPLY_BG =
  "В този ход не беше изпълнено реално GitHub или Cloud Run действие. Не е създаван клон, не е отварян или слят PR и не е пускан деплой. За реална промяна използвай бутона „Потвърди“ с точния код за потвърждение или провери връзката с GitHub в „Свързани услуги“.";

export const UNVERIFIED_EXECUTION_REPLY_EN =
  "No real GitHub or Cloud Run action was executed in this turn. No branch was created, no PR was opened or merged, and no deployment was triggered. For a real change, use the explicit confirmation code or check your GitHub connection in Connections.";

export function hasRealWriteOrDeployExecution(capabilityResults = []) {
  if (!Array.isArray(capabilityResults)) return false;
  return capabilityResults.some((entry) => {
    const cap = String(entry?.request?.capability || entry?.capability || "").toLowerCase();
    const ok = entry?.result?.ok === true || entry?.ok === true;
    if (!ok) return false;
    return (
      cap.includes("github.write") ||
      cap.includes("github_write") ||
      cap.includes("github.merge") ||
      cap.includes("deploy") ||
      cap.includes("cloudrun") ||
      cap.includes("cloud_build")
    );
  });
}

export function detectUnverifiedExecutionClaim(replyText) {
  if (typeof replyText !== "string" || !replyText.trim()) return false;
  return FAKE_EXECUTION_PATTERNS.some((pattern) => pattern.test(replyText));
}

export function guardUnverifiedExecutionClaims(
  replyText,
  {
    executedWriteTool = false,
    executedDeployTool = false,
    language = "bg",
  } = {},
) {
  if (typeof replyText !== "string") return "";
  if (executedWriteTool || executedDeployTool) return replyText;
  if (!detectUnverifiedExecutionClaim(replyText)) return replyText;
  return String(language || "").toLowerCase().startsWith("en")
    ? UNVERIFIED_EXECUTION_REPLY_EN
    : UNVERIFIED_EXECUTION_REPLY_BG;
}
