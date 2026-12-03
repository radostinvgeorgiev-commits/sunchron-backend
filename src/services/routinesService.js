import { createHash, randomBytes } from "node:crypto";

import { resolveAssistantPreset } from "./assistantPresets.js";
import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

// "Моите рутини" (Avatar Routines): reusable work & personal automation
// routines per user. The avatar prepares drafts, plans, and summaries on 1 click
// so the person spends less time on repetitive work and more on life & hobbies.

export const ROUTINES_COLLECTION = "synchron-routines-v1";
export const ROUTINE_LIMITS = Object.freeze({
  items: 15,
  titleMax: 100,
  promptMax: 800,
});

export const ROUTINE_SCHEDULES = Object.freeze([
  { id: "daily", label: "Всеки ден" },
  { id: "weekdays", label: "В делнични дни" },
  { id: "weekly", label: "Веднъж седмично" },
  { id: "manual", label: "По заявка" },
]);

export const STARTER_ROUTINES = Object.freeze([
  {
    id: "starter-morning",
    title: "Сутрешен план за деня",
    schedule: "daily",
    specialist: "",
    prompt: "Подготви ми кратък план за днес: 3 най-важни задачи, какво да приключа до обяд и кога да си оставя време за почивка и хоби.",
  },
  {
    id: "starter-marketing",
    title: "Седмичен пост и реклама",
    schedule: "weekly",
    specialist: "marketing",
    prompt: "Предложи 3 кратки варианта за седмичен пост в социалните мрежи с ясно заглавие и идея за картинка.",
  },
  {
    id: "starter-business",
    title: "Преглед на задачите и приоритетите",
    schedule: "weekdays",
    specialist: "business",
    prompt: "Прегледай работните ми приоритети за днес и предложи кое мога да автоматизирам или опростя, за да спестя време.",
  },
  {
    id: "starter-evening",
    title: "Вечерно обобщение и време за хоби",
    schedule: "daily",
    specialist: "coach",
    prompt: "Направи кратко вечерно обобщение: какво свърших днес, какво остава за утре и 1 малка идея за почивка или хоби тази вечер.",
  },
]);

export class RoutinesError extends Error {
  constructor(message, status = 400, code = "ROUTINES_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const clean = (value, max) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim().slice(0, max)
    : "";

const docId = (ownerId) => {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    throw new RoutinesError("Липсва профил.", 401, "ROUTINES_AUTH_REQUIRED");
  }
  return createHash("sha256").update(`routines:${ownerId}`).digest("hex").slice(0, 48);
};

const validSchedule = (value) => {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return ROUTINE_SCHEDULES.some((s) => s.id === id) ? id : "daily";
};

const validSpecialist = (value) => {
  if (typeof value !== "string" || !value.trim()) return "";
  return resolveAssistantPreset(value.trim()) ? value.trim() : "";
};

export function createRoutinesService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  async function readItems(ownerId) {
    const row = await db().get(ROUTINES_COLLECTION, docId(ownerId));
    return Array.isArray(row?.data?.items) ? row.data.items : [];
  }

  async function writeItems(ownerId, items) {
    await db().commitOperations([
      {
        type: "set",
        collection: ROUTINES_COLLECTION,
        id: docId(ownerId),
        data: { items, updatedAt: now() },
      },
    ]);
    return items;
  }

  async function list(ownerId) {
    return readItems(ownerId);
  }

  async function create(ownerId, { title, prompt, schedule, specialist } = {}) {
    const cleanTitle = clean(title, ROUTINE_LIMITS.titleMax);
    const cleanPrompt = clean(prompt, ROUTINE_LIMITS.promptMax);
    if (cleanTitle.length < 3) {
      throw new RoutinesError("Напиши име на рутината (поне 3 знака).", 400, "ROUTINE_TITLE_SHORT");
    }
    if (cleanPrompt.length < 5) {
      throw new RoutinesError("Напиши какво да подготвя аватарът.", 400, "ROUTINE_PROMPT_SHORT");
    }
    const items = await readItems(ownerId);
    if (items.length >= ROUTINE_LIMITS.items) {
      throw new RoutinesError(`Можеш да имаш до ${ROUTINE_LIMITS.items} рутини.`, 400, "ROUTINES_LIMIT");
    }
    const next = [
      ...items,
      {
        id: randomBytes(8).toString("hex"),
        title: cleanTitle,
        prompt: cleanPrompt,
        schedule: validSchedule(schedule),
        specialist: validSpecialist(specialist),
        enabled: true,
        createdAt: now(),
        lastRunAt: null,
      },
    ];
    return writeItems(ownerId, next);
  }

  async function toggle(ownerId, routineId, enabled) {
    const items = await readItems(ownerId);
    const found = items.find((item) => item.id === routineId);
    if (!found) throw new RoutinesError("Рутината не е намерена.", 404, "ROUTINE_NOT_FOUND");
    found.enabled = Boolean(enabled);
    return writeItems(ownerId, items);
  }

  async function run(ownerId, routineId) {
    const items = await readItems(ownerId);
    const found = items.find((item) => item.id === routineId);
    if (!found) throw new RoutinesError("Рутината не е намерена.", 404, "ROUTINE_NOT_FOUND");
    found.lastRunAt = now();
    await writeItems(ownerId, items);
    return { routine: found, items };
  }

  async function remove(ownerId, routineId) {
    const items = await readItems(ownerId);
    if (!items.some((item) => item.id === routineId)) {
      throw new RoutinesError("Рутината не е намерена.", 404, "ROUTINE_NOT_FOUND");
    }
    return writeItems(
      ownerId,
      items.filter((item) => item.id !== routineId),
    );
  }

  // Account deletion: every routine of the person goes. The download uses
  // `list`, which returns every routine with all its fields.
  async function clear(ownerId) {
    await db().commitOperations([
      { type: "delete", collection: ROUTINES_COLLECTION, id: docId(ownerId) },
    ]);
    return true;
  }

  return { list, create, toggle, run, remove, clear };
}

let defaultService;
export function getRoutinesService() {
  return (defaultService ||= createRoutinesService());
}
