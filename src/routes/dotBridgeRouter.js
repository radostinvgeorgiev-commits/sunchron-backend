import express from "express";
import { requirePrimaryOwner } from "../middleware/ownerAuth.js";
import {
  DotBridgeError,
  getDotBridgeService,
} from "../services/dotBridgeService.js";

// Browser writes require the authenticated owner cookie AND a same-origin
// JSON request. No cross-origin form can dispatch a request or revoke consent.
function browserWrite(req, res, next) {
  let origin;
  try {
    origin = new URL(req.get("origin"));
  } catch {
    return res.status(403).json({ error: "Same-origin JSON required." });
  }
  if (
    !req.is("application/json") ||
    origin.host !== req.get("host") ||
    origin.protocol !== "https:" ||
    req.get("sec-fetch-site") === "cross-site"
  )
    return res.status(403).json({ error: "Same-origin JSON required." });
  return next();
}
export function createDotBridgeRouter({
  service = getDotBridgeService(),
} = {}) {
  const router = express.Router();
  router.use(requirePrimaryOwner, (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const handle = (run) => async (req, res) => {
    try {
      return res.json(await run(req));
    } catch (error) {
      if (error instanceof DotBridgeError)
        return res.status(error.status).json({ error: error.message });
      return res
        .status(503)
        .json({ error: "Dot bridge temporarily unavailable." });
    }
  };
  router.get(
    "/",
    handle((req) => service.status(req.owner, req.query.threadId)),
  );
  router.get(
    "/requests/:id",
    handle((req) =>
      service.browserRead(req.owner, req.params.id, req.query.threadId),
    ),
  );
  router.post(
    "/pair",
    browserWrite,
    handle((req) => service.preparePair(req.owner, req.body?.threadId)),
  );
  router.post(
    "/requests",
    browserWrite,
    handle((req) => service.create(req.owner, req.body)),
  );
  router.post(
    "/requests/:id/cancel",
    browserWrite,
    handle((req) =>
      service.cancel(req.owner, req.params.id, req.body?.threadId),
    ),
  );
  router.post(
    "/subscriptions/:id/revoke",
    browserWrite,
    handle((req) =>
      service.revoke(req.owner, req.params.id, req.body?.threadId),
    ),
  );
  router.post(
    "/requests/:id/forget",
    browserWrite,
    handle((req) =>
      service.forget(req.owner, req.params.id, req.body?.threadId),
    ),
  );
  router.post(
    "/requests/:id/browser-reply",
    browserWrite,
    handle((req) =>
      service.browserReply(
        req.owner,
        req.params.id,
        req.body?.threadId,
        req.body?.result,
      ),
    ),
  );
  return router;
}
