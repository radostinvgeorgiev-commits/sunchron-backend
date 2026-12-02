const ENABLED_VALUES = new Set(["1", "on", "true", "yes"]);
const MICROSOFT_AI_PROVIDERS = new Set([
  "azure",
  "copilot",
  "foundry",
  "microsoft",
]);

export class MicrosoftOnlyPolicyError extends Error {
  constructor(
    message = "Тази услуга е забранена в Microsoft-only режима.",
    code = "MICROSOFT_ONLY_POLICY_BLOCKED",
  ) {
    super(message);
    this.name = "MicrosoftOnlyPolicyError";
    this.status = 503;
    this.code = code;
  }
}

export function isMicrosoftOnlyRuntime(env = process.env) {
  return ENABLED_VALUES.has(
    String(env.MICROSOFT_ONLY_RUNTIME || "").trim().toLowerCase(),
  );
}

export function isMicrosoftOwnedAiProvider(provider) {
  return MICROSOFT_AI_PROVIDERS.has(
    String(provider || "").trim().toLowerCase(),
  );
}

export function assertMicrosoftOwnedAiProvider(
  provider,
  env = process.env,
) {
  if (isMicrosoftOnlyRuntime(env) && !isMicrosoftOwnedAiProvider(provider)) {
    throw new MicrosoftOnlyPolicyError(
      "AI доставчик извън Microsoft екосистемата е забранен.",
      "MICROSOFT_ONLY_AI_PROVIDER_BLOCKED",
    );
  }
}

export function assertMicrosoftOnlyIntegration(
  owner,
  env = process.env,
) {
  const normalized = String(owner || "").trim().toLowerCase();
  if (
    isMicrosoftOnlyRuntime(env) &&
    !["azure", "github", "microsoft"].includes(normalized)
  ) {
    throw new MicrosoftOnlyPolicyError(
      "Интеграция извън Microsoft/GitHub екосистемата е забранена.",
      "MICROSOFT_ONLY_INTEGRATION_BLOCKED",
    );
  }
}
