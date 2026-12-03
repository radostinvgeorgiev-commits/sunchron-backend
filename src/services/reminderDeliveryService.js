import { getProspectiveReminderService } from "./prospectiveReminderService.js";

function cleanString(value, maxLength = 240) {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, maxLength)
    : "";
}

function buildReminderNotificationPayload(reminder) {
  return Object.freeze({
    id: reminder.id,
    title: "Напомняне от NovariumAI",
    body: reminder.title,
    dueAt: reminder.dueAt,
    url: "/",
  });
}

export function createReminderDeliveryService({
  reminderService = getProspectiveReminderService(),
  sendPush = null,
  sendEmail = null,
  now = () => new Date().toISOString(),
} = {}) {
  const currentIso = () => {
    const value = now();
    return typeof value === "string" ? value : new Date(value).toISOString();
  };

  async function deliverDueReminders(
    ownerId,
    {
      recipientEmail = "",
      pushSubscription = null,
      dryRun = false,
      maxBatch = 25,
    } = {},
  ) {
    const nowIso = currentIso();
    const nowMs = Date.parse(nowIso);
    const limit = Math.max(1, Math.min(100, Number(maxBatch) || 25));
    const scheduled = await reminderService.list(ownerId, {
      includeCompleted: false,
    });
    const dueItems = scheduled
      .filter((item) => Date.parse(item.dueAt) <= nowMs)
      .slice(0, limit);

    const cleanEmail = cleanString(recipientEmail, 254);
    const hasPush = Boolean(pushSubscription && typeof sendPush === "function");
    const hasEmail = Boolean(cleanEmail && typeof sendEmail === "function");

    const results = [];
    let delivered = 0;
    let failed = 0;
    let skipped = 0;

    for (const reminder of dueItems) {
      const payload = buildReminderNotificationPayload(reminder);
      if (dryRun) {
        skipped += 1;
        results.push(
          Object.freeze({
            id: reminder.id,
            status: "dry_run",
            channel: hasPush ? "push" : hasEmail ? "email" : "none",
          }),
        );
        continue;
      }

      if (!hasPush && !hasEmail) {
        skipped += 1;
        results.push(
          Object.freeze({
            id: reminder.id,
            status: "no_channel",
            channel: "none",
          }),
        );
        continue;
      }

      let deliveredChannel = "";
      let lastError = "";

      if (hasPush) {
        try {
          await sendPush(pushSubscription, payload);
          deliveredChannel = "push";
        } catch (error) {
          lastError = cleanString(error?.message || "PUSH_FAILED", 160);
        }
      }

      if (!deliveredChannel && hasEmail) {
        try {
          await sendEmail({
            to: cleanEmail,
            subject: `${payload.title}: ${reminder.title}`,
            text: `Напомняне (${reminder.dueAt}): ${reminder.title}\n\nОтвори NovariumAI: https://novariumai.com/`,
          });
          deliveredChannel = "email";
        } catch (error) {
          lastError = cleanString(error?.message || "EMAIL_FAILED", 160);
        }
      }

      if (!deliveredChannel) {
        failed += 1;
        results.push(
          Object.freeze({
            id: reminder.id,
            status: "failed",
            channel: "none",
            error: lastError || "DELIVERY_FAILED",
          }),
        );
        continue;
      }

      const updated = await reminderService.markDelivered(ownerId, reminder.id);
      delivered += 1;
      results.push(
        Object.freeze({
          id: updated.id,
          status: "delivered",
          channel: deliveredChannel,
          deliveredAt: updated.deliveredAt,
        }),
      );
    }

    return Object.freeze({
      checkedAt: nowIso,
      checked: scheduled.length,
      due: dueItems.length,
      delivered,
      failed,
      skipped,
      results: Object.freeze(results),
    });
  }

  return Object.freeze({ deliverDueReminders });
}
