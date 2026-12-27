import {
  personalSkillDefinition,
  validatePersonalSkillInput,
  PersonalSkillError,
} from "./personalSkillRegistry.js";

// Model-independent consumer boundary. A role, an instruction from a custom
// assistant, a model/tool name or chat text never confers execution authority.
// The only executable choices are existing closed, account-scoped workflows.
// Mapping is not a second catalog: only these four existing executors are
// approved for this new entry point; new registry entries require review.
const consumerWorkflows = new Set([
  "secretary/calendar-plan",
  "secretary/draft-file",
  "accountant/reconcile-csv",
  "marketing/campaign-file",
]);
const allowedFields = new Set([
  "workflow",
  "input",
  "permissions",
  "idempotencyKey",
  "timezone",
  "confirmed",
]);
const denied = () =>
  new PersonalSkillError(
    "Аватарът може да подготвя само разрешени лични задачи.",
    400,
    "CONSUMER_ASSISTANT_INVALID",
  );

export function consumerAssistantProposal(request) {
  if (
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    Object.keys(request).some((key) => !allowedFields.has(key)) ||
    !consumerWorkflows.has(request.workflow) ||
    request.confirmed !== true
  )
    throw denied();

  const skill = personalSkillDefinition(request.workflow);
  if (
    skill.scope !== "account" ||
    skill.mode !== "executable" ||
    skill.costUnits !== 0 ||
    skill.maximumUnits !== 0 ||
    !skill.capabilities.every((cap) => cap === "calendar.read") ||
    !Array.isArray(request.permissions) ||
    request.permissions.length !== skill.capabilities.length ||
    !skill.capabilities.every((cap) => request.permissions.includes(cap))
  )
    throw denied();

  const input = validatePersonalSkillInput(skill, request.input);
  return {
    // All authority-bearing values above and below are server-derived.
    // The usual personalSkillService validates input again, checks consent
    // and the account's live calendar binding, and creates a manual-only job.
    skillId: skill.id,
    title: skill.title,
    input,
    permissions: [...skill.capabilities],
    budgetUnits: 0,
    schedule: "manual",
    timezone: request.timezone,
    idempotencyKey: request.idempotencyKey,
  };
}

export async function prepareConsumerAssistantTask(service, ownerId, request) {
  const proposal = consumerAssistantProposal(request);
  return service.create(ownerId, proposal);
}
