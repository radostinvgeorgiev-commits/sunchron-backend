import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { PersonalSkillError } from "../services/personalSkillRegistry.js";
import { getPersonalSkillService } from "../services/personalSkillService.js";
import { createPersonalSkillWorkerOidcVerifier } from "../services/personalSkillWorkerAuth.js";
import { prepareConsumerAssistantTask, previewConsumerAssistantTask } from "../services/consumerAssistantOrchestrator.js";

function sendError(res, error) {
  if (error instanceof PersonalSkillError)
    return res
      .status(error.status)
      .json({ error: error.message, code: error.code });
  // Error text can hold private input/provider details. No raw error output.
  return res.status(503).json({
    error: "Личните задачи временно не са достъпни.",
    code: "PERSONAL_SKILL_UNAVAILABLE",
  });
}
function safeBrowserMutation(req) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return true;
  // Cookie-authenticated writes are browser-only. Origin is mandatory,
  // including bodyless control actions; no simple cross-site form POSTs.
  // The actual production server trusts its one reverse proxy (`req.secure`).
  if (
    !req.secure ||
    ["cross-site", "same-site"].includes(req.get("Sec-Fetch-Site"))
  )
    return false;
  const origin = req.get("Origin");
  if (
    !origin ||
    !req.is("application/json") ||
    !req.body ||
    typeof req.body !== "object" ||
    Array.isArray(req.body)
  )
    return false;
  try {
    const parsed = new URL(origin);
    const expected = new URL(`https://${req.get("Host")}`).origin;
    return (
      parsed.protocol === "https:" &&
      parsed.origin === origin &&
      parsed.origin === expected
    );
  } catch {
    return false;
  }
}
export function createPersonalSkillsRouter({
  service = getPersonalSkillService(),
} = {}) {
  const router = Router();
  router.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.owner?.memoryOwnerId)
      return res
        .status(401)
        .json({ error: "Влез в профила си.", code: "AUTH_REQUIRED" });
    if (!safeBrowserMutation(req))
      return res.status(403).json({
        error: "Невалиден източник на заявка.",
        code: "PERSONAL_SKILL_ORIGIN_DENIED",
      });
    return next();
  });
  const handle = (work) => async (req, res) => {
    try {
      await work(req.owner.memoryOwnerId, req, res);
    } catch (error) {
      sendError(res, error);
    }
  };
  router.get(
    "/",
    handle(async (ownerId, _req, res) =>
      res.json({
        skills: service.catalog(),
        jobs: await service.list(ownerId),
        workerConfigured: service.workerConfigured,
        workerStatus: service.workerConfigured
          ? "trigger_not_verified"
          : "not_configured",
      }),
    ),
  );
  router.post(
    "/",
    handle(async (ownerId, req, res) =>
      res.status(201).json({ job: await service.create(ownerId, req.body) }),
    ),
  );
  // The avatar offers the same built-in workflows; this prepares a durable
  // manual job only. No planner/model invocation, foreign account, free-form
  // tool dispatch or scheduling is accepted. Run remains a separate action.
  // Explicit preview from the existing avatar task form: validates registry
  // inputs, returns scope/price/confirmation, creates no job and calls no AI.
  router.post(
    "/assistant/preview",
    handle(async (ownerId, req, res) =>
      res.json({ proposal: previewConsumerAssistantTask(ownerId, req.body) }),
    ),
  );
  router.post(
    "/assistant/prepare",
    handle(async (ownerId, req, res) =>
      res.status(201).json({
        job: await prepareConsumerAssistantTask(service, ownerId, req.body),
      }),
    ),
  );
  router.post(
    "/:id/run",
    handle(async (ownerId, req, res) =>
      res.json({ job: await service.run(ownerId, req.params.id) }),
    ),
  );
  for (const action of ["pause", "resume", "cancel"])
    router.post(
      `/:id/${action}`,
      handle(async (ownerId, req, res) =>
        res.json({ job: await service.action(ownerId, req.params.id, action) }),
      ),
    );
  router.delete(
    "/:id",
    handle(async (ownerId, req, res) => {
      await service.remove(ownerId, req.params.id);
      res.status(204).end();
    }),
  );
  router.get(
    "/:id/artifacts/:artifactId",
    handle(async (ownerId, req, res) => {
      const queryIndex = req.originalUrl.indexOf("?");
      const artifact = await service.artifact(
        ownerId,
        req.params.id,
        req.params.artifactId,
        queryIndex === -1 ? "" : req.originalUrl.slice(queryIndex),
      );
      res.setHeader("Content-Type", artifact.contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${artifact.filename}"`,
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Artifact-SHA256", artifact.sha256);
      res.send(artifact.bytes);
    }),
  );
  return router;
}

// A server-to-server trigger, separate from authenticated person routes. No
// connection is created here; a strong existing cron secret or explicitly
// configured Google OIDC service-account identity is required. Caller can trigger only due,
// explicitly opted-in jobs and receives aggregate counts, never user data.
export function createPersonalSkillWorkerRouter({
  service = getPersonalSkillService(),
  cronSecret = process.env.REMINDER_CRON_SECRET || "",
  oidc = {},
} = {}) {
  const router = Router();
  const verifyOidc = createPersonalSkillWorkerOidcVerifier(oidc);
  router.post("/run-due", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const sent = Buffer.from(req.get("X-Reminder-Cron-Secret") || "");
    const expected = Buffer.from(cronSecret);
    const secretValid = expected.length >= 32 &&
      sent.length === expected.length && timingSafeEqual(sent, expected);
    if (!secretValid && !(await verifyOidc(req.get("Authorization"))))
      return res.status(401).json({
        error: "Unauthorized",
        code: "PERSONAL_SKILL_WORKER_AUTH_REQUIRED",
      });
    try {
      const receipt = await service.runDue({ maxBatch: req.body?.maxBatch });
      if (receipt.workerErrors > 0) {
        // A partial receipt is not a successful scheduler tick. The usual
        // retry/lease path can recover failed rows without replaying commits.
        return res.status(503).json({
          ...receipt,
          code: "PERSONAL_SKILL_WORKER_PARTIAL_FAILURE",
        });
      }
      res.json(receipt);
    } catch (error) {
      sendError(res, error);
    }
  });
  return router;
}
