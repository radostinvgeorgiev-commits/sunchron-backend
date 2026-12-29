// An existing Issue must not fall through to createIssue. Only a clear,
// standalone command authorizes assigning the numbered item in the configured
// repository. Mixed, quoted, conditional, PR, URL and foreign-repo references
// require clarification; ordinary new-task prompts without a numbered target
// keep the existing planner / adapter route.
const COPILOT = "(?:copilot(?:\\s+cloud\\s+agent)?|копилот(?:а|ът)?)";
const DIRECT_AGENT = `(?:${COPILOT}|пилот(?:а|ът)?)`;
const ISSUE = "(?:(?:съществуващ(?:а|ата)\\s+)?задач(?:а|ата)|(?:existing\\s+)?issue|github\\s+issue)";
const NUMBER = "(?:#|№|номер\\s+)?\\s*([1-9]\\d{0,5})";
const ACTION = "(?:възложи|предай|назначи|дай|assign|delegate|hand\\s+off)";
const PREFIX = "(?:(?:моля|please)[,\\s]+)?";
const TO = "(?:на|към|to)";
const patterns = [
  new RegExp(`^${PREFIX}${ACTION}\\s+${ISSUE}\\s*${NUMBER}\\s+${TO}\\s+${DIRECT_AGENT}[.! \\t]*$`, "iu"),
  new RegExp(`^${PREFIX}${ACTION}\\s+(?:${TO}\\s+)?${DIRECT_AGENT}\\s+${ISSUE}\\s*${NUMBER}[.! \\t]*$`, "iu"),
];
const mentionsCopilot = new RegExp(COPILOT, "iu");
const numberedReference = /[#№]\s*\d|(?:issue|задач(?:а|ата)|pull\s*request|\bpr\b)\s*(?:#|№|номер(?:\s|$)|no\.?(?:\s|$)|\d)|github\.com\/[^\s]+\/(?:issues|pull)\/\d/iu;
const pilotMention = /(?<!\p{L})пилот(?:а|ът)?(?!\p{L})/iu;
const delegationWords = /(?:възлож|възлаг|преда[ймд]|дай|дам|дава|назнач|дад[ае]|assign|delegate|hand\s+off)/iu;
const explicitExistingTarget = /(?:съществуващ(?:а|ата)\s+задач|existing\s+issue)/iu;

export function copilotExistingIssueIntent(message) {
  const text = typeof message === "string" ? message.trim() : "";
  const copilotMention = mentionsCopilot.test(text);
  const delegatedPilot = pilotMention.test(text) && delegationWords.test(text);
  const referenced = numberedReference.test(text);
  if (!((copilotMention || delegatedPilot) && referenced) &&
      !(explicitExistingTarget.test(text) && (copilotMention || delegatedPilot || delegationWords.test(text)))) return null;
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return Object.freeze({ kind: "existing", number: Number(match[1]) });
  }
  return Object.freeze({ kind: "ambiguous" });
}
