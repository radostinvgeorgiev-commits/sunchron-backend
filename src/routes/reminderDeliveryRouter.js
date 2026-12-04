/**
 * Т. 14 — защитен маршрут за фонова доставка на напомняния.
 * Достъпен за логнатия собственик ИЛИ чрез валиден X-Reminder-Cron-Secret.
 * Fail-closed: ownerId се взема само от сесията за потребители; cron може да подава явен ownerId.
 */
import { Router } from 'express';
import { createReminderDeliveryService } from '../services/reminderDeliveryService.js';

export function createReminderDeliveryRouter({
  deliveryService = createReminderDeliveryService(),
  cronSecret = process.env.REMINDER_CRON_SECRET || '',
  rateLimiter = null,
} = {}) {
  const router = Router();

  if (typeof rateLimiter === 'function') {
    router.use(rateLimiter);
  }

  function isCron(req) {
    return Boolean(cronSecret && req.get('X-Reminder-Cron-Secret') === cronSecret);
  }

  function isOwner(req) {
    return Boolean(req.owner && req.owner.memoryOwnerId);
  }

  router.post('/deliver-due', async (req, res) => {
    const cron = isCron(req);
    const owner = isOwner(req);

    if (!cron && !owner) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // За потребителска сесия — само собственият ownerId. Cron може да подава явен.
    const ownerId = cron
      ? (req.body?.ownerId || null)
      : req.owner.memoryOwnerId;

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
    } catch {
      res.status(500).json({ error: 'Delivery failed' });
    }
  });

  return router;
}

export default createReminderDeliveryRouter;
