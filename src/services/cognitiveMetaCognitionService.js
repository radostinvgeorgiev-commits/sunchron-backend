const EXTERNAL_REFERENCE_TYPES = new Set([
  "document",
  "drive",
  "email",
  "file",
  "task-outcome",
  "task-run",
  "web",
]);

export function classifyCognitiveMemoryConfidence(record) {
  const sourceRefs = Array.isArray(record?.sourceRefs)
    ? record.sourceRefs.filter(
        (reference) =>
          typeof reference?.type === "string" &&
          typeof reference?.id === "string" &&
          reference.type &&
          reference.id,
      )
    : [];
  const externalData = record?.externalData === true;
  const recovered =
    externalData ||
    sourceRefs.some((reference) =>
      EXTERNAL_REFERENCE_TYPES.has(reference.type.toLowerCase()),
    );

  if (
    !externalData &&
    record?.confidence === "user-confirmed" &&
    sourceRefs.length > 0
  ) {
    return Object.freeze({
      label: "помня (потвърдено)",
      confidence: "confirmed",
      verified: true,
    });
  }
  if (recovered) {
    return Object.freeze({
      label: "възстанових (от задача/документ; непотвърдено)",
      confidence: "recovered",
      verified: false,
    });
  }
  if (
    sourceRefs.length > 0 &&
    ["observed", "user-stated", "inferred"].includes(record?.confidence)
  ) {
    return Object.freeze({
      label: "предполагам (непотвърдено)",
      confidence: "unconfirmed",
      verified: false,
    });
  }
  return Object.freeze({
    label: "не знам",
    confidence: "unknown",
    verified: false,
  });
}

export function hasVerifiedOutcomeEvidence({
  status,
  verified,
  message,
  source,
  evidence = [],
} = {}) {
  const steps = Array.isArray(evidence)
    ? evidence.filter((step) =>
        ["completed", "failed"].includes(step?.status),
      )
    : [];
  const completed = steps.filter((step) => step.status === "completed").length;
  const failed = steps.filter((step) => step.status === "failed").length;
  const statusVerified =
    (status === "completed" && completed > 0 && failed === 0) ||
    (status === "failed" && failed > 0 && completed === 0) ||
    (status === "partial" && completed > 0 && failed > 0);
  return (
    ["completed", "failed", "partial"].includes(status) &&
    verified === true &&
    typeof message === "string" &&
    message.trim().length > 0 &&
    typeof source === "string" &&
    source.trim().length > 0 &&
    statusVerified
  );
}
