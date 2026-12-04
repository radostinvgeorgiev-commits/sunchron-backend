import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { createReminderDeliveryRouter } from '../src/routes/reminderDeliveryRouter.js';

function makeApp({ cronSecret = 'secret123', owner = null } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (owner) req.owner = owner;
    next();
  });
  app.use('/api/reminders', createReminderDeliveryRouter({
    cronSecret,
    requireOwner: true,
    deliveryService: {
      async deliverDueReminders(ownerId, opts) {
        return { ownerId, ...opts, delivered: opts.dryRun ? 0 : 1 };
      }
    }
  }));
  return app;
}

test('POST /deliver-due отказва без авторизация', async () => {
  const app = makeApp();
  const res = await request(app)
    .post('/api/reminders/deliver-due')
    .send({ ownerId: 'u1' });
  assert.equal(res.status, 401);
});

test('POST /deliver-due приема валиден cron secret', async () => {
  const app = makeApp();
  const res = await request(app)
    .post('/api/reminders/deliver-due')
    .set('X-Reminder-Cron-Secret', 'secret123')
    .send({ ownerId: 'u1', dryRun: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.ownerId, 'u1');
  assert.equal(res.body.dryRun, true);
});

test('POST /deliver-due приема логнат собственик', async () => {
  const app = makeApp({ owner: { memoryOwnerId: 'owner-1' } });
  const res = await request(app)
    .post('/api/reminders/deliver-due')
    .send({ dryRun: false });
  assert.equal(res.status, 200);
  assert.equal(res.body.ownerId, 'owner-1');
});
