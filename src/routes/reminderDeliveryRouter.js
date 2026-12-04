/**
 * Т. 14 — защитен маршрут за фонова доставка на напомняния.
 * Достъпен за логнатия собственик ИЛИ чрез валиден X-Reminder-Cron-Secret.
 */
import { Router } from 'express';
import { createReminderDeliveryService } from '../services/reminderDeliveryService.js';

export function createReminderDeliveryRouter({
  deliveryService = createReminderDeliveryService(),
  cronSecret = process.env.REMINDER_CRON_SECRET || '',
  requireOwner = true,
} = {}) {
  const router = Router();

  function isAuthorized(req) {
    if (cronSecret && req.get('X-Reminder-Cron-Secret') === cronSecret) {
      return true;
    }
    if (requireOwner && req.owner && req.owner.memoryOwnerId) {
      return true;
    }
    return false;
  }

  router.post('/deliver-due', async (req, res) => {
    if (!isAuthorized(req)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const ownerId = req.body?.ownerId || req.owner?.memoryOwnerId;
    if (!ownerId) {
      return res.status(400).json({ error: 'ownerId is required' });
    }

    const dryRun = Boolean(req.body?.dryRun);
    const recipientEmail = req.body?.recipientEmail || '';
    const pushSubscription = req.body?.pushSubscription || null;

    try {
      const result = await deliveryService.deliverDueReminders(ownerId, {
        recipientEmail,
        pushSubscription,
        dryRun,
        maxBatch: req.body?.maxBatch,
      });
      res.json(result);
    } catch (error) {
      res.status(500).json({ error: 'Delivery failed' });
    }
  });

  return router;
}

export default createReminderDeliveryRouter;
