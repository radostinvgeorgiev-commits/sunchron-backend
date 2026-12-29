import { voiceRequestBinding } from "../utils/voiceBinding.js";

// Comparison only: the existing authenticated req.owner always controls
// tenant access. A legacy caller without the panel header is unaffected.
export function requirePanelReadBinding(req, res, next) {
  const supplied = req.get("X-Novarium-Panel-Binding");
  if (supplied === undefined) return next();
  res.set("Cache-Control", "no-store");
  const expected = voiceRequestBinding(req.owner);
  if (!expected || supplied !== expected) {
    return res.status(409).json({ code: "PANEL_IDENTITY_CHANGED", error: "Профилът е променен. Отвори панела отново." });
  }
  return next();
}
