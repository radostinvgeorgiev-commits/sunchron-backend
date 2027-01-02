import express from "express";

import { primaryMemoryOwnerId } from "../middleware/ownerAuth.js";
import { reconcilePublication } from "../services/claudeAgentSessionService.js";
import { createGitHubSignalVerifier, githubSignalConfig } from "../services/githubActionsSignalAuth.js";
import { logSafeError } from "../utils/safeLogging.js";

// POST /published: the production smoke workflow says a merge to main passed.
// The answer carries no task data, because workflow logs are public.
export function createClaudeAgentSignalRouter({
  verifyToken = createGitHubSignalVerifier(),
  reconcile = reconcilePublication,
  env = process.env,
} = {}) {
  const router = express.Router();
  router.post("/published", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const config = githubSignalConfig(env);
    if (!config) return res.status(404).json({ code: "SIGNAL_NOT_CONFIGURED" });
    const signal = await verifyToken(req.get("Authorization"), config);
    if (!signal) return res.status(401).json({ code: "SIGNAL_REFUSED" });
    try {
      const { status } = await reconcile({ ownerId: primaryMemoryOwnerId(env), ...signal }, { env });
      // 503: send the same token again.
      const code = { processed: 200, replayed: 409, in_progress: 503, not_confirmed: 503 }[status];
      return res.status(code).json({ status });
    } catch (error) {
      logSafeError("[Claude agent signal] Reconciliation failed", error);
      return res.status(503).json({ status: "not_confirmed" });
    }
  });
  return router;
}
