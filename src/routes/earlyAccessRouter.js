import { createHash } from "node:crypto";
import express from "express";
import { createFirestoreDocumentStore } from "../services/firestoreDocumentStore.js";
import {
  logCampaignEvent,
  readCampaignAttribution,
} from "../services/campaignAttribution.js";
import { logSafeError } from "../utils/safeLogging.js";

const collection = "synchron-early-access-v1";
const noticeVersion = "early-access-v1";
const emailPattern = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u;

// A request from „Въпрос за услугата“ is kept up to one year, then the
// cleanup deletes it.
export const EARLY_ACCESS_RETENTION_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
// One cleanup run deletes up to 20 rounds of 50; the rest goes next time.
const CLEANUP_BATCH_SIZE = 50;
const CLEANUP_MAX_BATCHES = 20;

// The form keeps the email trimmed and in lower case, under the SHA-256 of
// exactly that text, so one address has one request.
function normalizeEmail(email) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function requestId(normalized) {
  return createHash("sha256").update(normalized).digest("hex");
}

let sharedStore = null;
const defaultStore = () => (sharedStore ||= createFirestoreDocumentStore());

export function createEarlyAccessRouter({
  getStore = () => createFirestoreDocumentStore(),
} = {}) {
  const router = express.Router();
  let store;
  router.post(
    "/",
    express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 5 }),
    async (req, res) => {
      const attribution = readCampaignAttribution(req.query);
      const { lang } = req.query;
      const redirect = (status) =>
        res.redirect(
          303,
          `/plans?${new URLSearchParams({
            request: status,
            ...attribution,
            ...(typeof lang === "string" && /^[a-z]{2,3}$/u.test(lang)
              ? { lang }
              : {}),
          })}#early-access`,
        );
      const { email, consent, source } = req.body || {};
      const normalized = normalizeEmail(email);
      if (
        normalized.length > 254 ||
        !emailPattern.test(normalized) ||
        consent !== "yes"
      ) {
        return redirect("invalid");
      }

      const id = requestId(normalized);
      try {
        store ||= getStore();
        await store.set(
          collection,
          id,
          {
            email: normalized,
            source: source === "chatgpt" ? "chatgpt" : "direct",
            submittedAt: new Date().toISOString(),
            noticeVersion,
          },
          { createOnly: true },
        );
        logCampaignEvent("campaign_early_access", attribution);
      } catch (error) {
        const duplicate = ["ALREADY_EXISTS", "FAILED_PRECONDITION"].includes(
          error.upstreamErrorStatus,
        );
        if (!duplicate) {
          console.warn("Early access request storage unavailable.");
          return redirect("unavailable");
        }
      }

      return redirect("received");
    },
  );

  return router;
}

// `now` is a time in ms or a Date; a function that returns one works too.
function timeOf(now) {
  const value = Number(typeof now === "function" ? now() : now);
  if (!Number.isFinite(value)) throw new RangeError("Invalid cleanup time.");
  return value;
}

// The person's request for their data copy: the address, where it was sent
// from and when. Null when there is none.
export async function exportEarlyAccessFor(email, { store } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const row = await (store || defaultStore()).get(
    collection,
    requestId(normalized),
  );
  if (!row?.data) return null;
  return {
    email: row.data.email ?? null,
    source: row.data.source ?? null,
    submittedAt: row.data.submittedAt ?? null,
    noticeVersion: row.data.noticeVersion ?? null,
  };
}

// Account deletion: the request sent with the person's address goes. Its id
// is the hash of that exact address, so no other request can match. Returns
// how many went (0 or 1).
export async function deleteEarlyAccessFor(email, { store } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return 0;
  const db = store || defaultStore();
  const id = requestId(normalized);
  const existing = await db.get(collection, id);
  // Deleted even when the read found nothing, so a request sent a moment
  // ago goes too.
  await db.delete(collection, id);
  return existing ? 1 : 0;
}

// For the server's cleanup timer, also with no arguments: deletes requests
// sent more than `maxAgeDays` days before `now`, up to 20 rounds of 50 per
// run, and returns how many went. Never throws: a failure is logged and the
// rest goes at the next run.
export async function removeExpiredEarlyAccess({
  now = Date.now(),
  maxAgeDays = EARLY_ACCESS_RETENTION_DAYS,
  store,
} = {}) {
  let removed = 0;
  try {
    const days = Number(maxAgeDays);
    if (!Number.isFinite(days) || days < 1) {
      throw new RangeError("Invalid early access retention.");
    }
    const cutoff = new Date(timeOf(now) - days * DAY_MS).toISOString();
    const db = store || defaultStore();
    for (let batch = 0; batch < CLEANUP_MAX_BATCHES; batch += 1) {
      const expired = await db.query(collection, {
        filters: [{ field: "submittedAt", op: "LESS_THAN", value: cutoff }],
        limit: CLEANUP_BATCH_SIZE,
      });
      if (expired.length) {
        await db.commitOperations(
          expired.map(({ id }) => ({ type: "delete", collection, id })),
        );
      }
      removed += expired.length;
      if (expired.length < CLEANUP_BATCH_SIZE) break;
    }
  } catch (error) {
    logSafeError("[Early access] Expired cleanup failure", error);
  }
  return removed;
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

export function createEarlyAccessAdminRouter({
  getStore = () => createFirestoreDocumentStore(),
} = {}) {
  const router = express.Router();
  let store;
  router.get("/", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      store ||= getStore();
      const requests = await store.query(collection, {
        filters: [{ field: "submittedAt", op: "GREATER_THAN", value: "" }],
        orderBy: { field: "submittedAt", direction: "DESCENDING" },
        limit: 100,
      });
      const rows = requests
        .map(({ data }) => {
          const submittedAt = escapeHtml(data.submittedAt?.slice(0, 10));
          const source = data.source === "chatgpt" ? "ChatGPT" : "Сайт";
          return `<tr><td>${escapeHtml(data.email)}</td><td>${submittedAt}</td><td>${source}</td></tr>`;
        })
        .join("");
      return res.type("html").send(`<!doctype html>
<html lang="bg">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Заявки за ранен достъп · NovariumAI</title><link rel="stylesheet" href="/plans.css"></head>
<body><main class="plans-shell">
<a href="/">Към NovariumAI</a>
<h1>Заявки за ранен достъп</h1>
${
  rows
    ? `<p>Последните до 100 заявки, подредени по дата (UTC).</p><div class="requests-table"><table>
<caption>Получени заявки</caption><thead><tr><th scope="col">Имейл</th><th scope="col">Дата</th><th scope="col">Източник</th></tr></thead>
<tbody>${rows}</tbody></table></div>`
    : "<p>Все още няма заявки.</p>"
}
</main></body></html>`);
    } catch {
      return res
        .status(503)
        .send("Заявките за ранен достъп са временно недостъпни.");
    }
  });

  return router;
}
