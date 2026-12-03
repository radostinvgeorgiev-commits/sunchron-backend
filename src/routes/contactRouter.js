import { randomBytes } from "node:crypto";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { createFirestoreDocumentStore } from "../services/firestoreDocumentStore.js";
import { logSafeError } from "../utils/safeLogging.js";

// The contact form on /help: the only way people reach us (manifesto §5, no
// phone). Messages are kept for the owner for up to one year.
export const CONTACT_COLLECTION = "synchron-contact-v1";
export const CONTACT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const noticeVersion = "contact-v1";
// One cleanup run deletes up to 20 rounds of 50; the rest goes next time.
const CLEANUP_BATCH_SIZE = 50;
const CLEANUP_MAX_BATCHES = 20;
// A person's messages are read and deleted one page at a time (a commit
// takes up to 500 writes).
const PERSON_PAGE_SIZE = 500;
const emailPattern = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u;
export const CONTACT_TOPICS = Object.freeze({
  question: "Въпрос",
  problem: "Проблем",
  idea: "Идея",
  data: "Моите данни",
  other: "Друго",
});

const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;
const clean = (value) =>
  typeof value === "string"
    ? value.replace(/\r\n?/gu, "\n").replace(controlCharacters, "").trim()
    : "";

// The email exactly as the form stores it.
const contactEmail = (value) => clean(value).toLowerCase();

export function readContactMessage(body = {}) {
  const name = clean(body.name).replace(/\s+/gu, " ");
  const email = contactEmail(body.email);
  const message = clean(body.message);
  if (
    name.length > 100 ||
    email.length > 254 ||
    !emailPattern.test(email) ||
    message.length < 10 ||
    message.length > 4000
  ) {
    return null;
  }
  const topic = Object.hasOwn(CONTACT_TOPICS, body.topic) ? body.topic : "other";
  return { name, email, topic, message };
}

// Up to `limit` messages received before `cutoff` (an ISO time). One range
// filter and no ordering: the automatic single-field index serves it.
function findExpired(store, cutoff, limit) {
  return store.query(CONTACT_COLLECTION, {
    filters: [{ field: "submittedAt", op: "LESS_THAN", value: cutoff }],
    limit,
  });
}

async function removeExpired(store, now) {
  const cutoff = new Date(now() - CONTACT_RETENTION_MS).toISOString();
  const expired = await findExpired(store, cutoff, CLEANUP_BATCH_SIZE);
  await Promise.all(expired.map(({ id }) => store.delete(CONTACT_COLLECTION, id)));
  return expired.length;
}

async function removeExpiredQuietly(store, now) {
  try {
    await removeExpired(store, now);
  } catch {
    console.warn("[Contact] old messages could not be removed this time.");
  }
}

let sharedStore = null;
const defaultStore = () => (sharedStore ||= createFirestoreDocumentStore());

// `now` is a time in ms or a Date; a function that returns one works too.
function timeOf(now) {
  const value = Number(typeof now === "function" ? now() : now);
  if (!Number.isFinite(value)) throw new RangeError("Invalid cleanup time.");
  return value;
}

const deletesOf = (rows) =>
  rows.map(({ id }) => ({ type: "delete", collection: CONTACT_COLLECTION, id }));

// One page of the messages sent with exactly this address, in id order. One
// equality filter ordered by document name: the single-field index serves it.
function personPage(store, address, startAfterId) {
  return store.query(CONTACT_COLLECTION, {
    filters: [{ field: "email", op: "EQUAL", value: address }],
    orderBy: { field: "__name__", direction: "ASCENDING" },
    startAfterId,
    limit: PERSON_PAGE_SIZE,
  });
}

// Calls `onPage` with every page of the address's messages; only rows whose
// stored email is exactly the address are passed on.
async function eachPersonPage(store, address, onPage) {
  let startAfterId;
  for (;;) {
    const page = await personPage(store, address, startAfterId);
    await onPage(page.filter(({ data }) => data?.email === address));
    if (page.length < PERSON_PAGE_SIZE) return;
    const nextCursor = page.at(-1)?.id;
    if (!nextCursor || nextCursor === startAfterId) {
      throw new Error("Contact message pagination did not advance.");
    }
    startAfterId = nextCursor;
  }
}

// One message in the person's data copy: what they wrote us and when.
function exportedMessage(id, data = {}) {
  return {
    ticket: data.ticket ?? id,
    submittedAt: data.submittedAt ?? null,
    topic: data.topic ?? null,
    name: data.name ?? null,
    email: data.email ?? null,
    message: data.message ?? null,
    lang: data.lang ?? null,
    status: data.status ?? null,
  };
}

// The person's data copy: every message sent with their address, oldest
// first. The address is matched as the form stores it, never in part.
export async function listContactMessagesFor(email, { store } = {}) {
  const address = contactEmail(email);
  if (!address) return [];
  const messages = [];
  await eachPersonPage(store || defaultStore(), address, (rows) => {
    messages.push(...rows.map(({ id, data }) => exportedMessage(id, data)));
  });
  return messages.sort((left, right) =>
    String(left.submittedAt || "").localeCompare(String(right.submittedAt || "")),
  );
}

// Account deletion: every message sent with the person's address goes, one
// page per commit. Returns how many went.
export async function deleteContactMessagesFor(email, { store } = {}) {
  const address = contactEmail(email);
  if (!address) return 0;
  const db = store || defaultStore();
  let deleted = 0;
  await eachPersonPage(db, address, async (rows) => {
    if (!rows.length) return;
    await db.commitOperations(deletesOf(rows));
    deleted += rows.length;
  });
  return deleted;
}

// For the server's cleanup timer, also with no arguments: deletes messages
// received more than a year before `now`, up to 20 rounds of 50 per run, and
// returns how many went. Never throws: a failure is logged and the rest goes
// at the next run.
export async function removeExpiredContactMessages({
  now = Date.now(),
  store,
} = {}) {
  let removed = 0;
  try {
    const cutoff = new Date(timeOf(now) - CONTACT_RETENTION_MS).toISOString();
    const db = store || defaultStore();
    for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch += 1) {
      const expired = await findExpired(db, cutoff, CLEANUP_BATCH_SIZE);
      if (expired.length) await db.commitOperations(deletesOf(expired));
      removed += expired.length;
      if (expired.length < CLEANUP_BATCH_SIZE) break;
    }
  } catch (error) {
    logSafeError("[Contact] Expired cleanup failure", error);
  }
  return removed;
}

export function createContactRouter({
  getStore = () => createFirestoreDocumentStore(),
  now = () => Date.now(),
  newTicket = () => randomBytes(4).toString("hex").toUpperCase(),
  limit = 5,
  windowMs = 60 * 60 * 1000,
} = {}) {
  const router = express.Router();
  let store;
  const redirect = (req, res, status, ticket) => {
    const { lang } = req.query;
    res.redirect(
      303,
      `/help?${new URLSearchParams({
        contact: status,
        ...(ticket ? { ticket } : {}),
        ...(typeof lang === "string" && /^[a-z]{2,3}$/u.test(lang) ? { lang } : {}),
      })}#contact`,
    );
  };
  router.post(
    "/",
    rateLimit({
      windowMs,
      limit,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (req, res) => redirect(req, res, "limited"),
    }),
    express.urlencoded({ extended: false, limit: "40kb", parameterLimit: 8 }),
    async (req, res) => {
      const ticket = newTicket();
      // A field people never see: when it is filled, a bot sent the form.
      if (clean(req.body?.website)) {
        console.warn("[Contact] a bot filled the hidden field; nothing saved.");
        return redirect(req, res, "received", ticket);
      }
      const contact = readContactMessage(req.body);
      if (!contact) return redirect(req, res, "invalid");
      const { lang } = req.query;
      try {
        store ||= getStore();
        await store.set(
          CONTACT_COLLECTION,
          ticket,
          {
            ...contact,
            ticket,
            lang: typeof lang === "string" && /^[a-z]{2,3}$/u.test(lang) ? lang : "bg",
            submittedAt: new Date(now()).toISOString(),
            status: "new",
            noticeVersion,
          },
          { createOnly: true },
        );
      } catch {
        console.warn("[Contact] message storage unavailable.");
        return redirect(req, res, "unavailable");
      }
      console.log(`[Contact] new message, topic ${contact.topic}.`);
      await removeExpiredQuietly(store, now);
      return redirect(req, res, "received", ticket);
    },
  );
  return router;
}

const htmlEscapes = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/gu, (char) => htmlEscapes[char]);
}

// The owner reads the list in Bulgarian time, not UTC.
function sofiaTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("bg-BG", {
    timeZone: "Europe/Sofia",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function createContactAdminRouter({
  getStore = () => createFirestoreDocumentStore(),
  now = () => Date.now(),
} = {}) {
  const router = express.Router();
  let store;
  router.get("/", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      store ||= getStore();
      await removeExpiredQuietly(store, now);
      const messages = await store.query(CONTACT_COLLECTION, {
        filters: [{ field: "submittedAt", op: "GREATER_THAN", value: "" }],
        orderBy: { field: "submittedAt", direction: "DESCENDING" },
        limit: 100,
      });
      const rows = messages
        .map(({ data }) => {
          const when = escapeHtml(sofiaTime(data.submittedAt));
          const topic = escapeHtml(CONTACT_TOPICS[data.topic] || CONTACT_TOPICS.other);
          const subject = encodeURIComponent(`NovariumAI · ${data.ticket || ""}`);
          const name = data.name ? `${escapeHtml(data.name)}<br>` : "";
          return `<tr><td>${when}</td><td>${escapeHtml(data.ticket)}</td><td>${topic}</td><td>${name}<a href="mailto:${escapeHtml(data.email)}?subject=${subject}">${escapeHtml(data.email)}</a></td><td class="contact-message">${escapeHtml(data.message)}</td></tr>`;
        })
        .join("");
      return res.type("html").send(`<!doctype html>
<html lang="bg">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Съобщения от сайта · NovariumAI</title><link rel="stylesheet" href="/plans.css"></head>
<body><main class="plans-shell">
<a href="/">Към NovariumAI</a>
<h1>Съобщения от сайта</h1>
${
  rows
    ? `<p>Последните до 100 съобщения от формуляра за връзка, най-новите първи (българско време). Пазят се до 1 година.</p><div class="requests-table"><table>
<caption>Получени съобщения</caption><thead><tr><th scope="col">Дата</th><th scope="col">Номер</th><th scope="col">Тема</th><th scope="col">От</th><th scope="col">Съобщение</th></tr></thead>
<tbody>${rows}</tbody></table></div>`
    : "<p>Все още няма съобщения.</p>"
}
</main></body></html>`);
    } catch {
      return res.status(503).send("Съобщенията временно не са достъпни.");
    }
  });
  return router;
}
