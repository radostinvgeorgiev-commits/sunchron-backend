import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getVisionConfig,
  validateCapture,
  buildVisionRequest,
  evaluateVisionAction
} from '../src/services/cameraVisionService.js';

test('getVisionConfig е fail-closed без флаг', () => {
  const cfg = getVisionConfig({});
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.failClosed, true);
  assert.equal(cfg.maxImageBytes, 5_000_000);
  assert.ok(cfg.supportedModes.includes('document'));
});

test('getVisionConfig разпознава enabled', () => {
  const cfg = getVisionConfig({ VISION_ENABLED: 'true' });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.failClosed, false);
});

test('validateCapture приема валиден захват', () => {
  const result = validateCapture({
    ownerId: 'u1',
    mode: 'receipt',
    imageMeta: { size: 120000, mimeType: 'image/jpeg' }
  });
  assert.equal(result.ownerId, 'u1');
  assert.equal(result.mode, 'receipt');
  assert.equal(result.accepted, true);
});

test('validateCapture отказва голямо изображение', () => {
  assert.throws(
    () => validateCapture({
      ownerId: 'u1',
      mode: 'document',
      imageMeta: { size: 10_000_000 }
    }),
    /size limit/
  );
});

test('validateCapture отказва неподдържан режим', () => {
  assert.throws(
    () => validateCapture({
      ownerId: 'u1',
      mode: 'video',
      imageMeta: { size: 1000 }
    }),
    /Unsupported vision mode/
  );
});

test('buildVisionRequest е blocked когато е disabled', () => {
  const req = buildVisionRequest({
    ownerId: 'u1',
    mode: 'object',
    imageMeta: { size: 50000 }
  });
  assert.equal(req.status, 'blocked');
  assert.equal(req.reason, 'vision-disabled');
});

test('evaluateVisionAction: четене = allow, запис = confirm', () => {
  const ready = { status: 'ready' };
  assert.equal(evaluateVisionAction(ready, 'describe'), 'allow');
  assert.equal(evaluateVisionAction(ready, 'save-to-memory'), 'confirm');
  assert.equal(evaluateVisionAction({ status: 'blocked' }, 'describe'), 'block');
});
