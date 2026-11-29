import express from "express";
import { getDirectMessageService } from "../services/directMessageService.js";

export function createDirectMessageRouter({ service = getDirectMessageService() } = {}) {
  const router = express.Router();

  router.get("/people", async (req, res) => {
    try {
      const people = await service.listPeople(req.owner, { query: req.query?.q });
      res.json({ people });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.get("/", async (req, res) => {
    try {
      const threads = await service.listThreads(req.owner);
      res.json({ threads });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.get("/:peer", async (req, res) => {
    try {
      const messages = await service.listMessages(req.owner, req.params.peer);
      res.json({ messages });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно зареждане." });
    }
  });

  router.post("/", async (req, res) => {
    try {
      const message = await service.sendMessage(req.owner, {
        to: req.body?.to,
        body: req.body?.body,
        attachment: req.body?.attachment || null,
      });
      res.status(201).json({ message });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешно изпращане." });
    }
  });

  router.post("/:id/react", async (req, res) => {
    try {
      const message = await service.toggleReaction(req.owner, req.params.id, req.body?.emoji);
      res.json({ message });
    } catch (error) {
      res.status(error.status || 500).json({ error: error.message || "Неуспешна реакция." });
    }
  });

  return router;
}
