// Canonical product invariants: docs/AVATAR_CORE_CONTRACT.md.
// This contract describes the avatar's architecture, not granted permissions.
// The actual auth/scope/tool-switch/budget/confirmation services remain the
// enforcement authorities and must not be bypassed by a model or this record.
export const AVATAR_CORE_CONTRACT = Object.freeze({
  version: 1,
  identity: "one-personal-avatar",
  surfacePolicy: "same-personal-core-owner-and-public",
  modelPolicy: "models-and-council-subordinate-to-intent",
  evidencePolicy: "claim-only-verified-outcomes",
  directReadPolicy: Object.freeze({
    model: "none", budget: "none", confirmation: "not-required",
  }),
  executionLoop: Object.freeze([
    "intent", "permission", "plan", "approval-when-required", "execution", "verification", "account-scoped-memory",
  ]),
  privacyPolicy: "no-private-tool-results-to-council",
  ownerPolicy: "project-tools-owner-work-center-only",
});
