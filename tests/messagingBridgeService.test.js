import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getBridgeConfig,
  linkChannel,
  evaluateOutboundAction,
  buildInboundContext
} from '../src/services/messagingBridgeService.js';

test('getBridgeConfig е fail-closed без токени', () => {
  const cfg = getBridgeConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.failClosed, true);
  assert.equal(cfg.telegram.enabled, false);
  assert.equal(cfg.whatsapp.enabled, false);
});

test('getBridgeConfig разпознава Telegram', () => {
  const cfg = getBridgeConfig({ TELEGRAM_BOT_TOKEN: 'bot123' });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.telegram.enabled, true);
  assert.equal(cfg.whatsapp.enabled, false);
});

test('linkChannel създава връзка', () => {
  const link = linkChannel('u1', {
    channel: 'telegram',
    externalId: '12345',
    verified: true
  });
  assert.equal(link.ownerId, 'u1');
  assert.equal(link.channel, 'telegram');
  assert.equal(link.status, 'active');
});

test('linkChannel отказва неподдържан канал', () => {
  assert.throws(
    () => linkChannel('u1', { channel: 'signal', externalId: 'x' }),
    /Unsupported channel/
  );
});

test('evaluateOutboundAction: четене = allow, запис = confirm, без verify = block', () => {
  const verified = { verified: true };
  assert.equal(evaluateOutboundAction(verified, 'read-memory'), 'allow');
  assert.equal(evaluateOutboundAction(verified, 'send-message'), 'confirm');
  assert.equal(evaluateOutboundAction({ verified: false }, 'read-memory'), 'block');
});

test('buildInboundContext изисква verified връзка', () => {
  const blocked = buildInboundContext({
    ownerId: 'u1',
    channel: 'whatsapp',
    text: 'здравей',
    linked: { verified: false }
  });
  assert.equal(blocked.allowed, false);

  const ok = buildInboundContext({
    ownerId: 'u1',
    channel: 'telegram',
    text: 'какво имам днес',
    linked: { verified: true }
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.ownerId, 'u1');
  assert.ok(ok.text.includes('какво'));
});
