import express from "express";

import {
  COMMUNITY_CATEGORIES,
  COMMUNITY_LIMITS,
  CommunityError,
} from "../services/communityFeedService.js";

export function createCommunityRouter({ service }) {
  const router = express.Router();
  const run = (res, work) =>
    Promise.resolve()
      .then(work)
      .then((posts) =>
        res.json({
          posts,
          categories: COMMUNITY_CATEGORIES,
          limits: COMMUNITY_LIMITS,
        }),
      )
      .catch((error) =>
        error instanceof CommunityError
          ? res.status(error.status).json({ error: error.message, code: error.code })
          : res.status(503).json({ error: "Общността временно не е достъпна.", code: "COMMUNITY_UNAVAILABLE" }),
      );

  router.get("/", (req, res) => run(res, () => service.list(req.owner)));
  router.post("/", (req, res) =>
    run(res, () =>
      service.create(req.owner, {
        category: req.body?.category,
        title: req.body?.title,
        body: req.body?.body,
        attachment: req.body?.attachment || null,
      }),
    ),
  );
  router.post("/:id/like", (req, res) => run(res, () => service.toggleLike(req.owner, req.params.id)));
  router.post("/:id/comments", (req, res) =>
    run(res, () => service.addComment(req.owner, req.params.id, req.body?.text)),
  );
  router.post("/:id/report", (req, res) => run(res, () => service.report(req.owner, req.params.id)));
  router.delete("/:id", (req, res) => run(res, () => service.remove(req.owner, req.params.id)));

  return router;
}
