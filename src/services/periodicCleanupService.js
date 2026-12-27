import { removeStaleConfirmations } from "./confirmationService.js";
import { removeExpiredMemorySuggestions } from "./memorySuggestionService.js";
import { getDotBridgeService } from "./dotBridgeService.js";
import { removeEndedMcpGrants } from "./mcpOAuthService.js";
import { removeExpiredAuditEntries } from "./permissionService.js";
import { removeExpiredContactMessages } from "../routes/contactRouter.js";
import { removeExpiredEarlyAccess } from "../routes/earlyAccessRouter.js";
import { removeOldActivityMarkers } from "./activityService.js";
import { retryPendingVideoFileDeletes } from "./mediaChannelsService.js";
import { retryPendingClaudeWorkDeletes } from "./claudeWorkService.js";
import { removeExpiredPeopleHolds } from "./directMessageService.js";
import { removeStaleCallRooms } from "../routes/directMessageRouter.js";
import { deleteExpiredGmailData } from "./memoryService.js";
import { getGmailExposureService } from "./gmailExposureService.js";
import { logSafeError } from "../utils/safeLogging.js";

// The site's cleanup, run by the server at start and every 10 minutes
// (server.js) while the server is active. Each step deletes what its own
// keeping time allows, as „Поверителност“ says: pending actions 15 minutes
// after they were made, memory suggestions after 30 days, connected
// assistants 30 days after they ended (and their expired one-time sign-in
// marks), the action log, contact messages and early-access requests after a
// year, daily activity marks after the next day, call rooms nobody hung up
// 24 hours after their last signal and ended rooms nobody read after 2
// minutes, chat replies made from Gmail after 30 days (the chat also sweeps
// those hourly), and the dates of mail shown to a connected assistant once
// they have passed (gmailExposureService.js). Failed video file deletions and „Работа с Claude“ files
// Anthropic did not confirm deleting are retried, and the short holds that
// keep a deleted person off the people list are dropped after 10 minutes.
//
// Every step runs, in order, even when one before it fails: a failure is
// logged in one line and the rest goes at the next run.
export const PERIODIC_CLEANUP_STEPS = Object.freeze([
  ["confirmations", () => removeStaleConfirmations()],
  ["memorySuggestions", () => removeExpiredMemorySuggestions()],
  ["mcpGrants", () => removeEndedMcpGrants()],
  ["auditEntries", () => removeExpiredAuditEntries()],
  ["contactMessages", () => removeExpiredContactMessages()],
  ["earlyAccess", () => removeExpiredEarlyAccess()],
  ["activityMarkers", () => removeOldActivityMarkers()],
  ["videoFiles", () => retryPendingVideoFileDeletes()],
  ["claudeWorkFiles", () => retryPendingClaudeWorkDeletes()],
  ["peopleHolds", () => removeExpiredPeopleHolds()],
  ["callRooms", () => removeStaleCallRooms()],
  ["gmailReplies", async () => (await deleteExpiredGmailData())?.deleted],
  ["gmailConnectorReads", () => getGmailExposureService().removeEnded()],
  ["dotBridge", () => getDotBridgeService().cleanupExpired()],
]);

let running = null;

// Returns { name: count } for the steps that ran. A run that starts while
// the last one is still going joins it instead of starting the steps twice.
export function runPeriodicCleanup({ steps = PERIODIC_CLEANUP_STEPS } = {}) {
  if (running) return running;
  running = (async () => {
    const counts = {};
    for (const [name, step] of steps) {
      try {
        const removed = await step();
        counts[name] = Number.isFinite(Number(removed)) ? Number(removed) : 0;
      } catch (error) {
        logSafeError(`[Cleanup] ${name} failure`, error);
        counts[name] = 0;
      }
    }
    return counts;
  })().finally(() => {
    running = null;
  });
  return running;
}
