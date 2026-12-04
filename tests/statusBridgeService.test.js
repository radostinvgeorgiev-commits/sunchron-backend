import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicStatus, getStatusPageItems } from '../src/services/statusBridgeService.js';

test('buildPublicStatus е fail-closed без конфигурация', () => {
  const status = buildPublicStatus({ env: {} });
  assert.equal(status.service, 'novariumai');
  assert.equal(status.components.messagingBridge.enabled, false);
  assert.equal(status.components.messagingBridge.failClosed, true);
  assert.equal(status.components.trustCenter.enabled, true);
  assert.equal(status.components.trustCenter.source, '#732');
});

test('buildPublicStatus разпознава моста', () => {
  const status = buildPublicStatus({
    env: { TELEGRAM_BOT_TOKEN: 'bot123' }
  });
  assert.equal(status.components.messagingBridge.enabled, true);
  assert.equal(status.components.messagingBridge.channels.telegram, true);
  assert.equal(status.components.messagingBridge.channels.whatsapp, false);
});

test('getStatusPageItems връща чист списък за /status', () => {
  const items = getStatusPageItems(buildPublicStatus({ env: {} }));
  assert.equal(items.length, 3);
  assert.equal(items[0].id, 't14');
  assert.equal(items[1].id, 't33');
  assert.equal(items[2].id, 't40');
  assert.ok(items.every((i) => i.state === 'ok' || i.state === 'disabled'));
});
