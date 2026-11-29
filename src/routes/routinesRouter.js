import express from "express";

import {
  ROUTINE_LIMITS,
  ROUTINE_SCHEDULES,
  RoutinesError,
  STARTER_ROUTINES,
} from "../services/routinesService.js";

export function createRoutinesRouter({ service }) {
  const router = express.Router();
  const send = (res, items, extra = {}) =>
    res.json({
      items,
      schedules: ROUTINE_SCHEDULES,
      starters: STARTER_ROUTINES,
      limits: ROUTINE_LIMITS,
      ...extra,
    });
  const handle = (res, work) =>
    Promise.resolve()
      .then(work)
      .catch((error) =>
        error instanceof RoutinesError
          ? res.status(error.status).json({ error: error.message, code: error.code })
          : res.status(503).json({ error: "Рутините временно не са достъпни.", code: "ROUTINES_UNAVAILABLE" }),
      );

  router.get("/", (req, res) =>
    handle(res, async () => send(res, await service.list(req.owner?.memoryOwnerId))),
  );
  router.post("/", (req, res) =>
    handle(res, async () =>
      send(res, await service.create(req.owner?.memoryOwnerId, req.body || {})),
    ),
  );
  router.patch("/:id", (req, res) =>
    handle(res, async () =>
      send(res, await service.toggle(req.owner?.memoryOwnerId, req.params.id, req.body?.enabled)),
    ),
  );
  router.post("/:id/run", (req, res) =>
    handle(res, async () => {
      const { routine, items } = await service.run(req.owner?.memoryOwnerId, req.params.id);
      send(res, items, { run: routine });
    }),
  );
  router.delete("/:id", (req, res) =>
    handle(res, async () =>
      send(res, await service.remove(req.owner?.memoryOwnerId, req.params.id)),
    ),
  );

  return router;
}
