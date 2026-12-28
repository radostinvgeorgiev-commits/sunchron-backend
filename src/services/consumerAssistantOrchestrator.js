import { createHash } from "node:crypto";
import { validateSchedule } from "./personalSkillSchedule.js";
import {
  personalSkillDefinition,
  validatePersonalSkillInput,
  PersonalSkillError,
} from "./personalSkillRegistry.js";

// Model-independent consumer boundary. A role, an instruction from a custom
// assistant, a model/tool name or chat text never confers execution authority.
// The only executable choices are existing closed, account-scoped workflows.
// Mapping is not a second catalog: only these reviewed executors are
// approved for this new entry point; new registry entries require review.
const consumerWorkflows = new Set([
  "secretary/calendar-plan",
  "secretary/draft-file",
  "accountant/reconcile-csv",
  "marketing/campaign-file",
  "business/unit-economics-report",
  "business/meeting-action-register",
]);
const allowedFields = new Set([
  "workflow",
  "input",
  "permissions",
  "idempotencyKey",
  "timezone",
  "confirmed",
  "previewDigest",
]);
const previewFields = new Set(["workflow", "input", "permissions", "idempotencyKey", "timezone"]);
const denied = () =>
  new PersonalSkillError(
    "Аватарът може да подготвя само разрешени лични задачи.",
    400,
    "CONSUMER_ASSISTANT_INVALID",
  );

function validatedConsumerWorkflow(request, { preview = false } = {}) {
  const fields = preview ? previewFields : allowedFields;
  if (
    !request ||
    typeof request !== "object" ||
    Array.isArray(request) ||
    Object.keys(request).some((key) => !fields.has(key)) ||
    !consumerWorkflows.has(request.workflow) ||
    (!preview && request.confirmed !== true)
  ) throw denied();

  const skill = personalSkillDefinition(request.workflow);
  if (
    (preview && skill.avatarIntake !== "verified-preview") ||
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
  const proposal = {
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
  return { skill, proposal };
}

export function consumerAssistantProposal(request) {
  return validatedConsumerWorkflow(request).proposal;
}

// A deterministic consistency digest, not a credential or permission.
// Authenticated prepare still revalidates the registry, input, scope, user
// consent and existing idempotency/tenant binding in personalSkillService.
function previewDigest(ownerId, skill, proposal) {
  if (typeof ownerId !== "string" || !ownerId ||
      typeof proposal.idempotencyKey !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/u.test(proposal.idempotencyKey))
    throw denied();
  const schedule = validateSchedule(proposal, skill);
  return createHash("sha256").update(JSON.stringify([
    "novarium-avatar-skill-preview-v1", ownerId, skill.id, skill.version,
    proposal.input, proposal.permissions, skill.costUnits, skill.maximumUnits,
    schedule, proposal.idempotencyKey,
  ])).digest("hex");
}

export function previewConsumerAssistantTask(ownerId, request) {
  const { skill, proposal } = validatedConsumerWorkflow(request, { preview: true });
  return {
    workflow: skill.id,
    version: skill.version,
    title: skill.title,
    description: skill.description,
    permissions: [...skill.capabilities],
    costUnits: skill.costUnits,
    maximumUnits: skill.maximumUnits,
    scope: skill.scope,
    mode: skill.mode,
    status: "awaiting-confirmation",
    schedule: "manual",
    requiresConfirmation: true,
    artifactType: skill.artifactType,
    previewDigest: previewDigest(ownerId, skill, proposal),
  };
}

export async function prepareConsumerAssistantTask(service, ownerId, request) {
  const { skill, proposal } = validatedConsumerWorkflow(request);
  if (Object.hasOwn(request, "previewDigest") && (
    skill.avatarIntake !== "verified-preview" ||
    request.previewDigest !== previewDigest(ownerId, skill, proposal)
  )) throw new PersonalSkillError("Предложението е променено. Прегледай го отново.", 400, "CONSUMER_ASSISTANT_PREVIEW_MISMATCH");
  return service.create(ownerId, proposal);
}
