import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAuthorizationUrl,
  createGoogleCalendarEvent,
  createSession,
  resetGoogleSessionsForTests,
} from "../src/services/googleDriveService.js";
import {
  createGoogleDoc,
  createGoogleSheet,
  createGoogleSlideDeck,
  createGoogleTask,
  listGoogleTasks,
} from "../src/services/googleWorkspaceService.js";

test.beforeEach(() => {
  resetGoogleSessionsForTests();
  process.env.GOOGLE_CLIENT_ID = "google-client";
  process.env.GOOGLE_CLIENT_SECRET = "google-secret";
  process.env.GOOGLE_REDIRECT_URI = "https://novariumai.com/api/google/callback";
  process.env.GOOGLE_SESSION_ENCRYPTION_KEY = "google-session-key";
});

test.afterEach(() => {
  resetGoogleSessionsForTests();
});

test("supports tasks scope in Google OAuth authorization URL", () => {
  const url = new URL(buildAuthorizationUrl("st-1", ["tasks"]));
  assert.match(url.searchParams.get("scope") || "", /https:\/\/www\.googleapis\.com\/auth\/tasks/u);
});

test("createGoogleCalendarEvent adds Google Meet conferenceData when requested", async () => {
  const id = await createSession({
    access_token: "tok",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/calendar.events",
  });
  let calledUrl = "";
  let sentBody = null;
  const created = await createGoogleCalendarEvent(
    id,
    {
      title: "Видео среща с екипа",
      start: "2026-12-01T10:00:00+02:00",
      end: "2026-12-01T10:30:00+02:00",
      timeZone: "Europe/Sofia",
    },
    async (url, options) => {
      calledUrl = url;
      sentBody = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          id: "evt-1",
          summary: "Видео среща с екипа",
          hangoutLink: "https://meet.google.com/abc-defg-hij",
        }),
        { status: 200 },
      );
    },
  );
  assert.match(calledUrl, /conferenceDataVersion=1/u);
  assert.equal(sentBody.conferenceData.createRequest.conferenceSolutionKey.type, "hangoutsMeet");
  assert.equal(created.meetLink, "https://meet.google.com/abc-defg-hij");
});

test("creates Google Docs, Sheets, Slides, and Tasks cleanly", async () => {
  const id = await createSession({
    access_token: "tok",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/tasks",
  });

  const doc = await createGoogleDoc(id, { title: "Оферта", text: "Здравей" }, async (url) => {
    if (url.endsWith(":batchUpdate")) return new Response(JSON.stringify({}), { status: 200 });
    return new Response(JSON.stringify({ documentId: "doc-1", title: "Оферта" }), { status: 200 });
  });
  assert.equal(doc.url, "https://docs.google.com/document/d/doc-1/edit");

  const sheet = await createGoogleSheet(
    id,
    { title: "Бюджет", rows: [["Перо", "Сума"], ["Хостинг", "20"]] },
    async (url) => {
      if (url.includes(":append")) return new Response(JSON.stringify({}), { status: 200 });
      return new Response(JSON.stringify({ spreadsheetId: "sh-1", properties: { title: "Бюджет" } }), {
        status: 200,
      });
    },
  );
  assert.equal(sheet.url, "https://docs.google.com/spreadsheets/d/sh-1/edit");

  const deck = await createGoogleSlideDeck(id, { title: "Презентация" }, async () =>
    new Response(JSON.stringify({ presentationId: "sl-1", title: "Презентация" }), { status: 200 }),
  );
  assert.equal(deck.url, "https://docs.google.com/presentation/d/sl-1/edit");

  const task = await createGoogleTask(id, { title: "Обади се на клиента" }, async () =>
    new Response(JSON.stringify({ id: "t-1", title: "Обади се на клиента", status: "needsAction" }), {
      status: 200,
    }),
  );
  assert.equal(task.id, "t-1");

  const tasks = await listGoogleTasks(id, 10, async () =>
    new Response(JSON.stringify({ items: [{ id: "t-1", title: "Обади се на клиента" }] }), {
      status: 200,
    }),
  );
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].title, "Обади се на клиента");
});
