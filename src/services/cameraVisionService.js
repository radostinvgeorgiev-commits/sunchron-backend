/**
 * Т. 38 — AI зрение през камерата
 * Помощ за документи, сметки и предмети.
 * Особено полезно в Android приложението и Режима за възрастни.
 * Fail-closed без конфигурация. Изпращането на резултати изисква потвърждение.
 */

const VISION_MODES = Object.freeze(['document', 'receipt', 'object', 'text']);

export function getVisionConfig(env = process.env) {
  const enabled = Boolean(env.VISION_ENABLED === 'true' || env.CAMERA_VISION_ENABLED === 'true');
  const maxImageBytes = Number(env.VISION_MAX_IMAGE_BYTES) || 5_000_000; // 5 MB default

  return {
    enabled,
    maxImageBytes,
    supportedModes: VISION_MODES,
    failClosed: !enabled
  };
}

export function validateCapture({ ownerId, mode, imageMeta } = {}) {
  if (!ownerId || typeof ownerId !== 'string') {
    throw new Error('ownerId is required');
  }
  if (!VISION_MODES.includes(mode)) {
    throw new Error('Unsupported vision mode');
  }
  if (!imageMeta || typeof imageMeta.size !== 'number' || imageMeta.size <= 0) {
    throw new Error('Valid image metadata is required');
  }

  const cfg = getVisionConfig();
  if (imageMeta.size > cfg.maxImageBytes) {
    throw new Error('Image exceeds size limit');
  }

  return {
    ownerId,
    mode,
    accepted: true,
    size: imageMeta.size,
    mimeType: imageMeta.mimeType || 'image/jpeg',
    receivedAt: new Date().toISOString()
  };
}

export function buildVisionRequest({ ownerId, mode, imageMeta, hint } = {}) {
  const validated = validateCapture({ ownerId, mode, imageMeta });
  const cfg = getVisionConfig();

  if (cfg.failClosed) {
    return {
      ...validated,
      status: 'blocked',
      reason: 'vision-disabled'
    };
  }

  return {
    ...validated,
    status: 'ready',
    promptHint: String(hint || '').slice(0, 500),
    privacy: 'image-sent-only-for-this-request',
    confirmBeforeSave: true
  };
}

export function evaluateVisionAction(request, actionKind) {
  if (!request || request.status !== 'ready') return 'block';

  const readActions = ['describe', 'extract-text', 'summarize'];
  const writeActions = ['save-to-memory', 'create-task', 'export-result'];

  if (readActions.includes(actionKind)) return 'allow';
  if (writeActions.includes(actionKind)) return 'confirm';
  return 'confirm'; // fail-closed
}
