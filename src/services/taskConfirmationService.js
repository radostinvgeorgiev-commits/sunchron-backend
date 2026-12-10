import { useEnglishReplyFallback } from "../config/replyLanguage.js";
import {
  markDurableConfirmationUsed,
  validateTaskConfirmation,
} from "./confirmationService.js";

function confirmationError(message, code, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

// What a task whose steps did not all succeed says. A step whose result
// could not be written down after it ran (permissionService.js
// AUDIT_OUTCOME_UNCERTAIN) may have been done: it is counted neither as done
// nor as not done, and the person is told to check it before trying again.
function taskWriteError(total, failed, english = false) {
  const uncertain = failed.filter((item) =>
    ["AUDIT_OUTCOME_UNCERTAIN", "COPILOT_GITHUB_RESULT_UNCERTAIN"].includes(item.code),
  ).length;
  const done = total - failed.length;
  const notDone = failed.length - uncertain;
  const partly = english
    ? `The task finished in part: ${done} of ${total} steps succeeded.`
    : `Изпълнението завърши частично: ${done} от ${total} операции са успешни.`;
  if (!uncertain) {
    return notDone === total
      ? confirmationError(
          english ? "None of the prepared changes was carried out." : "Нито една подготвена промяна не беше изпълнена.",
          "TASK_WRITE_FAILED",
          502,
        )
      : confirmationError(partly, "TASK_WRITE_PARTIAL", 207);
  }
  let parts;
  if (uncertain === total) {
    parts = [
      total === 1
        ? english
          ? "The prepared change may have been carried out, but its result could not be recorded. Check it before you repeat it."
          : "Подготвената промяна може да е изпълнена, но резултатът ѝ не можа да се запише. Провери я, преди да я повториш."
        : english
          ? "The prepared changes may have been carried out, but their result could not be recorded. Check them before you repeat them."
          : "Подготвените промени може да са изпълнени, но резултатът им не можа да се запише. Провери ги, преди да ги повториш.",
    ];
  } else {
    const maybe = english
      ? uncertain === 1
        ? `1 of ${total} steps may have been carried out, but its result could not be recorded. Check it before you repeat it.`
        : `${uncertain} of ${total} steps may have been carried out, but their result could not be recorded. Check them before you repeat them.`
      : uncertain === 1
        ? `1 от ${total} операции може да е изпълнена, но резултатът ѝ не можа да се запише. Провери я, преди да я повториш.`
        : `${uncertain} от ${total} операции може да са изпълнени, но резултатът им не можа да се запише. Провери ги, преди да ги повториш.`;
    const not = english
      ? notDone === 1
        ? `1 of ${total} steps was not carried out.`
        : `${notDone} of ${total} steps were not carried out.`
      : notDone === 1
        ? `1 от ${total} операции не е изпълнена.`
        : `${notDone} от ${total} операции не са изпълнени.`;
    parts = [done ? partly : "", maybe, notDone ? not : ""];
  }
  return confirmationError(parts.filter(Boolean).join(" "), "TASK_WRITE_UNCERTAIN", 207);
}

/**
 * Executes the exact prepared operations grouped by one task confirmation.
 * The group is consumed before the first write, so a retry cannot duplicate
 * the task. Each underlying confirmation still validates its own owner,
 * session, resource and expiry constraints.
 */
export async function confirmTaskWrite({
  ownerId,
  sessionId,
  taskConfirmationId,
  taskId,
  githubSessionId,
  googleSessionId,
  language,
  // A member may confirm only steps on their own Google; the whole task is
  // refused, before anything runs, when one step is not allowed.
  allowItem,
  // What the person turned off with „Разкачи“ in „Инструменти“
  // (toolSwitchService.js capabilitiesOff): a step on such a tool refuses
  // the whole task before anything runs, and the confirmation stays, so it
  // can be confirmed again once the tool is on.
  capabilitiesOff = null,
  // The connector prepares each step under the owner while the task belongs
  // to the conversation, so a step is checked with the session it was
  // prepared in. The site uses one session for both.
  itemSessionId,
  env = process.env,
  executeCapability,
  confirmCodeTask,
  resolveGitHubSession,
} = {}) {
  if (typeof executeCapability !== "function") {
    ({ executeCapability } = await import("../tools/capabilityEngine.js"));
  }
  if (typeof confirmCodeTask !== "function") {
    ({ confirmCodeTask } = await import("./codeTaskService.js"));
  }

  const confirmation = await validateTaskConfirmation(taskConfirmationId, {
    ownerId,
    sessionId,
    taskId,
  });
  const items = Array.isArray(confirmation.resource?.items)
    ? confirmation.resource.items
    : [];
  if (!items.length) {
    throw confirmationError(
      "В потвърждението няма подготвени операции.",
      "TASK_CONFIRMATION_ITEMS_MISSING",
    );
  }

  if (items.some((item) => capabilitiesOff?.has?.(item.capability))) {
    const english = useEnglishReplyFallback(language);
    throw confirmationError(
      capabilitiesOff.unavailable
        ? english
          ? "The switches in “Tools” could not be read, so nothing was done. Confirm again in a moment."
          : "Превключвателите в „Инструменти“ не се прочетоха, затова нищо не е изпълнено. Потвърди пак след малко."
        : english
          ? "This task uses a tool turned off in “Tools”, so nothing was done. Turn it on with “Connect” there and confirm again."
          : "Тази задача ползва инструмент, разкачен в „Инструменти“, затова нищо не е изпълнено. Пусни го със „Свържи“ там и потвърди пак.",
      "TOOL_SWITCHED_OFF",
      409,
    );
  }

  if (typeof allowItem === "function" && !items.every((item) => allowItem(item))) {
    throw confirmationError(
      "Тази задача съдържа действие, достъпно само за собственика.",
      "OWNER_ONLY",
      403,
    );
  }

  // Consume the group before executing to make the approval one-time.
  await markDurableConfirmationUsed(taskConfirmationId);

  const stepSessionId = itemSessionId || sessionId;
  const results = [];
  for (const item of items) {
    try {
      if (
        item.toolId === "github-write" ||
        item.confirmationType === "code-task"
      ) {
        const result = await confirmCodeTask({
          ownerId,
          sessionId: stepSessionId,
          githubSessionId,
          confirmationId: item.confirmationId,
          ...(resolveGitHubSession ? { resolveGitHubSession } : {}),
        });
        results.push({ capability: item.capability, result });
        continue;
      }

      const result = await executeCapability(
        item.capability,
        {
          ownerId,
          sessionId: stepSessionId,
          githubSessionId,
          googleSessionId,
          confirmationId: item.confirmationId,
          ...(language ? { language } : {}),
        },
        { confirmed: true, env },
      );
      results.push({ capability: item.capability, result });
    } catch (error) {
      results.push({
        capability: item.capability,
        error,
        code: error?.code || "TASK_WRITE_FAILED",
      });
    }
  }

  const failed = results.filter((item) => item.error);
  if (failed.length) {
    const error = taskWriteError(results.length, failed, useEnglishReplyFallback(language));
    error.results = results;
    throw error;
  }

  return Object.freeze({
    taskId: confirmation.resource.taskId,
    results: Object.freeze(results.map((item) => Object.freeze(item))),
  });
}

// The owner confirms a prepared task by sending this exact command, in
// Bulgarian or in English.
export function extractTaskConfirmationId(message) {
  if (typeof message !== "string") return null;
  const match = message
    .trim()
    .match(
      /^(?:Потвърждавам NovariumAI задача|Confirm NovariumAI task):\s*([0-9a-f]{8}-[0-9a-f-]{27,})$/iu,
    );
  return match?.[1] || null;
}

// `summaries` say what each prepared step will do ("Send an email to …"),
// so the person knows exactly what they confirm. Blank lines and "- " keep
// each part on its own line in the chat.
export function formatTaskConfirmation(confirmation, english = false, summaries = []) {
  const count = Array.isArray(confirmation?.items)
    ? confirmation.items.length
    : 0;
  const steps = (Array.isArray(summaries) ? summaries : [])
    .filter((summary) => typeof summary === "string" && summary.trim())
    .map((summary) => `- ${summary.trim()}`);
  const expires = new Date(confirmation.expiresAt).toISOString();
  if (english) {
    return [
      steps.length
        ? "Ready, but nothing has been done yet:"
        : `Prepared ${count} write operations. Nothing has been done yet.`,
      ...(steps.length ? [steps.join("\n")] : []),
      `Confirmation: ${confirmation.confirmationId}. Expires: ${expires}.`,
      `To proceed, press Confirm or send this exact command: Confirm NovariumAI task: ${confirmation.confirmationId}`,
    ].join("\n\n");
  }
  return [
    steps.length
      ? "Подготвих, но още нищо не е направено:"
      : `Подготвих ${count} точни записващи операции в една задача. Нищо не е записано още.`,
    ...(steps.length ? [steps.join("\n")] : []),
    `Потвърждение: ${confirmation.confirmationId}. Валидно до: ${expires}.`,
    `За изпълнение натисни „Потвърди“ или изпрати точно: Потвърждавам NovariumAI задача: ${confirmation.confirmationId}`,
  ].join("\n\n");
}

// The reply after a confirmed task: what each step did.
export function formatConfirmedTask(confirmed, english = false) {
  const results = Array.isArray(confirmed?.results) ? confirmed.results : [];
  const done = results
    .map((item) => item?.result?.output)
    .filter((output) => typeof output === "string" && output.trim())
    .map((output) => `- ${output.trim()}`);
  return [
    english
      ? `Done: the confirmed NovariumAI task ran ${results.length} operation${results.length === 1 ? "" : "s"}.`
      : `Потвърдената NovariumAI задача е изпълнена: ${results.length} операции.`,
    ...(done.length ? [done.join("\n")] : []),
  ].join("\n\n");
}
