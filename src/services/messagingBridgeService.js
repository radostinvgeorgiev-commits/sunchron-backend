/**
 * Т. 33 — Telegram / WhatsApp мост
 * Достъп до същия личен аватар и памет в движение.
 * Fail-closed без конфигурация. Изпращането изисква потвърждение.
 */

const CHANNELS = Object.freeze(['telegram', 'whatsapp']);

export function getBridgeConfig(env = process.env) {
  const telegramToken = env.TELEGRAM_BOT_TOKEN;
  const whatsappToken = env.WHATSAPP_TOKEN;
  const webhookSecret = env.MESSAGING_WEBHOOK_SECRET;

  return {
    enabled: Boolean(telegramToken || whatsappToken),
    telegram: {
      enabled: Boolean(telegramToken),
      hasToken: Boolean(telegramToken)
    },
    whatsapp: {
      enabled: Boolean(whatsappToken),
      hasToken: Boolean(whatsappToken)
    },
    webhookSecretPresent: Boolean(webhookSecret),
    failClosed: !telegramToken && !whatsappToken
  };
}

export function linkChannel(ownerId, { channel, externalId, verified = false } = {}) {
  if (!ownerId || typeof ownerId !== 'string') {
    throw new Error('ownerId is required');
  }
  if (!CHANNELS.includes(channel)) {
    throw new Error('Unsupported channel');
  }
  if (!externalId || typeof externalId !== 'string') {
    throw new Error('externalId is required');
  }

  return {
    ownerId,
    channel,
    externalId,
    verified: Boolean(verified),
    linkedAt: new Date().toISOString(),
    status: verified ? 'active' : 'pending-verification'
  };
}

export function evaluateOutboundAction(link, actionKind) {
  if (!link || !link.verified) return 'block';

  const readActions = ['read-memory', 'list-tasks', 'status'];
  const writeActions = ['send-message', 'create-task', 'update-memory'];

  if (readActions.includes(actionKind)) return 'allow';
  if (writeActions.includes(actionKind)) return 'confirm';
  return 'confirm'; // fail-closed
}

export function buildInboundContext({ ownerId, channel, text, linked }) {
  if (!ownerId) throw new Error('ownerId is required');
  if (!CHANNELS.includes(channel)) throw new Error('Unsupported channel');
  if (!linked || !linked.verified) {
    return { allowed: false, reason: 'channel-not-verified' };
  }

  return {
    allowed: true,
    ownerId,
    channel,
    text: String(text || '').slice(0, 4000),
    contextHint: 'shared-memory-via-cloud-run',
    receivedAt: new Date().toISOString()
  };
}
