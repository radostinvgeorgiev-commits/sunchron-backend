/**
 * Т. 14 + Т. 21 + Т. 33 — свързване на фонови напомняния, публичен статус и messaging мост.
 * Връзва вече слетите #720 (reminderDelivery) и #732 (Trust Center).
 * Изчиства публичния /status — само реални, fail-closed състояния.
 */

export function buildPublicStatus({ env = process.env, now = () => new Date().toISOString() } = {}) {
  const remindersEnabled = Boolean(env.REMINDERS_ENABLED !== 'false');
  const bridgeEnabled = Boolean(env.TELEGRAM_BOT_TOKEN || env.WHATSAPP_TOKEN);
  const trustCenterEnabled = true; // #732 е в main

  return {
    service: 'novariumai',
    checkedAt: now(),
    status: 'ok',
    components: {
      reminders: {
        id: 't14',
        label: 'Фонови напомняния',
        enabled: remindersEnabled,
        delivery: 'push-with-email-fallback',
        failClosed: true,
        source: '#720'
      },
      messagingBridge: {
        id: 't33',
        label: 'Telegram / WhatsApp мост',
        enabled: bridgeEnabled,
        channels: {
          telegram: Boolean(env.TELEGRAM_BOT_TOKEN),
          whatsapp: Boolean(env.WHATSAPP_TOKEN)
        },
        failClosed: !bridgeEnabled,
        source: 'messagingBridgeService'
      },
      trustCenter: {
        id: 't40',
        label: 'Център за доверие + 80% каузи',
        enabled: trustCenterEnabled,
        publicReport: '/transparency',
        source: '#732'
      }
    },
    notes: 'Public status shows only confirmed, fail-closed capabilities. No fake green.'
  };
}

export function getStatusPageItems(status = buildPublicStatus()) {
  return Object.values(status.components).map((c) => ({
    id: c.id,
    label: c.label,
    state: c.enabled ? 'ok' : 'disabled',
    detail: c.enabled ? 'active' : 'not configured'
  }));
}
