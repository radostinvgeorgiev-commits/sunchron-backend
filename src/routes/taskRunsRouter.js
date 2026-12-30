import express from "express";
import { requirePanelReadBinding } from "../middleware/panelReadBinding.js";

import { followAgentRun } from "../services/agentRunDelivery.js";
import { watchClaudeAgentRun } from "../services/claudeAgentSessionService.js";
import {
  cancelTaskRun,
  createTaskRun,
  getTaskRun,
  listTaskRuns,
  pauseTaskRun,
  recordTaskRunCheckpoint,
  resumeTaskRun,
  TaskRunError,
} from "../services/taskRunService.js";
import { logSafeError } from "../utils/safeLogging.js";

function ownerId(req) {
  return req.owner?.memoryOwnerId || "";
}

// Evidence supplied by the account is a report, not a tool receipt. The
// internal finalizer is the only writer of runtime verification authority.
function reportedEvidence(value) {
  if (!Array.isArray(value)) return value;
  return value.slice(0, 50).map((item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? { source: item.source, facts: item.facts, verified: false }
      : item,
  );
}

function sendError(res, error) {
  if (error instanceof TaskRunError) {
    return res.status(error.status).json({
      error: error.message,
      code: error.code,
    });
  }
  logSafeError("[Task runs] Unexpected failure", error);
  return res.status(503).json({
    error: "Устойчивото изпълнение временно не е достъпно.",
    code: "TASK_RUNS_UNAVAILABLE",
  });
}

export function createTaskRunsRouter({
  list = listTaskRuns,
  get = getTaskRun,
  create = createTaskRun,
  checkpoint = recordTaskRunCheckpoint,
  pause = pauseTaskRun,
  resume = resumeTaskRun,
  cancel = cancelTaskRun,
  watchAgentRun = watchClaudeAgentRun,
} = {}) {
  const router = express.Router();

  router.get("/", requirePanelReadBinding, async (req, res) => {
    try {
      const items = await list({
        ownerId: ownerId(req),
        status: req.query.status,
        projectId: req.query.projectId,
        limit: req.query.limit,
      });
      return res.json({ items });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/", async (req, res) => {
    try {
      const item = await create({
        ownerId: ownerId(req),
        sessionId: req.body?.sessionId,
        projectId: req.body?.projectId,
        title: req.body?.title,
        mode: req.body?.mode,
        steps: req.body?.steps,
        dueAt: req.body?.dueAt,
        nextAction: req.body?.nextAction,
      });
      return res.status(201).json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.get("/:runId", async (req, res) => {
    try {
      const item = await get({
        ownerId: ownerId(req),
        runId: req.params.runId,
      });
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  // Server-sent events for one open conversation waiting for its agent. Says
  // only that the result is saved and in which message; it starts nothing.
  router.get("/:runId/events", async (req, res) => {
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const write = (text) => {
      if (!res.writableEnded && !res.destroyed) res.write(text);
    };
    const { runId } = req.params;
    const key = { ownerId: ownerId(req), sessionId: req.query.sessionId, runId };
    try {
      const followed = await followAgentRun({
        watch: (onState, onError) => watchAgentRun(key, onState, onError),
        signal: gone.signal,
        open: () => {
          res.status(200).set({
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-transform",
            "X-Accel-Buffering": "no",
          });
          res.flushHeaders();
          write("retry: 3000\n\n");
        },
        send: (event, { state, messageId }) =>
          write(`event: ${event}\ndata: ${JSON.stringify({ state, ...(messageId ? { messageId } : {}) })}\n\n`),
        beat: () => write(": \n\n"),
      });
      if (!followed) {
        return res.status(404).json({ error: "Няма такова изпълнение в този разговор.", code: "TASK_RUN_NOT_FOUND" });
      }
      return res.end();
    } catch (error) {
      if (!res.headersSent) return sendError(res, error);
      logSafeError("[Task runs] Watch failure", error);
      return res.end();
    }
  });

  router.post("/:runId/checkpoints", async (req, res) => {
    try {
      const item = await checkpoint({
        ownerId: ownerId(req),
        runId: req.params.runId,
        status: req.body?.status,
        stepIndex: req.body?.stepIndex,
        message: req.body?.message,
        source: "user",
        waitingConfirmation: req.body?.waitingConfirmation,
        sessionId: req.body?.sessionId,
        missingInputs: req.body?.missingInputs,
        dueAt: req.body?.dueAt,
        nextAction: req.body?.nextAction,
        verificationEvidence: reportedEvidence(req.body?.verificationEvidence),
        stepKey: req.body?.stepKey,
        stepCompleted: req.body?.stepCompleted,
        verified: false,
      });
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/:runId/pause", async (req, res) => {
    try {
      const item = await pause({
        ownerId: ownerId(req),
        runId: req.params.runId,
        reason: req.body?.reason,
      });
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/:runId/resume", async (req, res) => {
    try {
      const item = await resume({
        ownerId: ownerId(req),
        runId: req.params.runId,
        sessionId: req.body?.sessionId,
        missingInputs: req.body?.missingInputs,
        verificationEvidence: reportedEvidence(req.body?.verificationEvidence),
      });
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post("/:runId/cancel", async (req, res) => {
    try {
      const item = await cancel({
        ownerId: ownerId(req),
        runId: req.params.runId,
      });
      return res.json({ item });
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}

export default createTaskRunsRouter();
