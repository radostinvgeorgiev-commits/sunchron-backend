import { createHash } from "node:crypto";

// Opaque comparison marker, NOT a credential or permission. The actual
// authenticated account, provider and role are checked again on submission.
export function voiceRequestBinding(identity) {
  if (
    typeof identity?.memoryOwnerId !== "string" ||
    !identity.memoryOwnerId ||
    typeof identity.authProvider !== "string" ||
    !identity.authProvider ||
    !["owner", "member"].includes(identity.role)
  ) return null;
  return createHash("sha256").update(JSON.stringify([
    "novarium-voice-binding-v1", identity.memoryOwnerId, identity.authProvider, identity.role,
  ])).digest("hex");
}
