import {
  fileSaveSessionFor,
  GoogleDriveError,
  googleFetch,
} from "./googleDriveService.js";

// Google Workspace Pack 1: Google Docs, Google Sheets, Google Slides (using the
// existing drive.file save scope) and Google Tasks (using the tasks scope).

const DOCS_API_URL = "https://docs.googleapis.com/v1/documents";
const SHEETS_API_URL = "https://sheets.googleapis.com/v4/spreadsheets";
const SLIDES_API_URL = "https://slides.googleapis.com/v1/presentations";
const TASKS_API_URL = "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks";

const cleanText = (value, max = 200) =>
  typeof value === "string"
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim().slice(0, max)
    : "";

async function resolveSaveSession(mainId) {
  const saveId = await fileSaveSessionFor(mainId);
  if (!saveId) {
    throw new GoogleDriveError(
      "За да създавам Google Docs, Sheets или Slides, разреши запазването в Google Drive.",
      403,
      "GOOGLE_SCOPE_REQUIRED",
    );
  }
  return saveId;
}

export async function createGoogleDoc(mainId, { title, text = "" } = {}, fetchImpl = fetch) {
  const cleanTitle = cleanText(title, 180) || "Нов документ от NovariumAI";
  const bodyText = cleanText(text, 20000);
  const saveId = await resolveSaveSession(mainId);

  const createdRes = await googleFetch(
    saveId,
    DOCS_API_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: cleanTitle }),
    },
    fetchImpl,
    "Google Docs",
  );
  const created = await createdRes.json();
  if (!created?.documentId) {
    throw new GoogleDriveError("Google Docs не върна нов документ.", 502, "GOOGLE_DOC_FAILED");
  }

  if (bodyText) {
    await googleFetch(
      saveId,
      `${DOCS_API_URL}/${encodeURIComponent(created.documentId)}:batchUpdate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [{ insertText: { location: { index: 1 }, text: bodyText } }],
        }),
      },
      fetchImpl,
      "Google Docs",
    );
  }

  return {
    id: created.documentId,
    title: created.title || cleanTitle,
    url: `https://docs.google.com/document/d/${created.documentId}/edit`,
  };
}

export async function createGoogleSheet(mainId, { title, rows = [] } = {}, fetchImpl = fetch) {
  const cleanTitle = cleanText(title, 180) || "Нова таблица от NovariumAI";
  const saveId = await resolveSaveSession(mainId);

  const createdRes = await googleFetch(
    saveId,
    SHEETS_API_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ properties: { title: cleanTitle } }),
    },
    fetchImpl,
    "Google Sheets",
  );
  const created = await createdRes.json();
  if (!created?.spreadsheetId) {
    throw new GoogleDriveError("Google Sheets не върна нова таблица.", 502, "GOOGLE_SHEET_FAILED");
  }

  const cleanRows = Array.isArray(rows)
    ? rows
        .slice(0, 200)
        .filter((row) => Array.isArray(row))
        .map((row) => row.slice(0, 30).map((cell) => cleanText(String(cell ?? ""), 500)))
    : [];

  if (cleanRows.length) {
    await googleFetch(
      saveId,
      `${SHEETS_API_URL}/${encodeURIComponent(created.spreadsheetId)}/values/A1:append?valueInputOption=USER_ENTERED`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: cleanRows }),
      },
      fetchImpl,
      "Google Sheets",
    );
  }

  return {
    id: created.spreadsheetId,
    title: created.properties?.title || cleanTitle,
    url: created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${created.spreadsheetId}/edit`,
  };
}

export async function createGoogleSlideDeck(mainId, { title } = {}, fetchImpl = fetch) {
  const cleanTitle = cleanText(title, 180) || "Нова презентация от NovariumAI";
  const saveId = await resolveSaveSession(mainId);

  const createdRes = await googleFetch(
    saveId,
    SLIDES_API_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: cleanTitle }),
    },
    fetchImpl,
    "Google Slides",
  );
  const created = await createdRes.json();
  if (!created?.presentationId) {
    throw new GoogleDriveError("Google Slides не върна нова презентация.", 502, "GOOGLE_SLIDES_FAILED");
  }

  return {
    id: created.presentationId,
    title: created.title || cleanTitle,
    url: `https://docs.google.com/presentation/d/${created.presentationId}/edit`,
  };
}

export async function listGoogleTasks(id, limit = 20, fetchImpl = fetch) {
  const maxResults = Math.min(50, Math.max(1, Number(limit) || 20));
  const response = await googleFetch(
    id,
    `${TASKS_API_URL}?maxResults=${maxResults}&showCompleted=false`,
    {},
    fetchImpl,
    "Google Tasks",
  );
  const data = await response.json();
  return Array.isArray(data?.items)
    ? data.items.map((item) => ({
        id: item.id,
        title: item.title || "",
        notes: item.notes || "",
        due: item.due || "",
        status: item.status || "needsAction",
      }))
    : [];
}

export async function createGoogleTask(id, { title, notes = "", due = "" } = {}, fetchImpl = fetch) {
  const cleanTitle = cleanText(title, 200);
  if (!cleanTitle) {
    throw new GoogleDriveError("Напиши заглавие на задачата.", 400, "GOOGLE_TASK_TITLE_REQUIRED");
  }
  const cleanNotes = cleanText(notes, 2000);
  const cleanDue = cleanText(due, 40);
  const response = await googleFetch(
    id,
    TASKS_API_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: cleanTitle,
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        ...(cleanDue ? { due: cleanDue } : {}),
      }),
    },
    fetchImpl,
    "Google Tasks",
  );
  const created = await response.json();
  if (!created?.id) {
    throw new GoogleDriveError("Google Tasks не върна нова задача.", 502, "GOOGLE_TASK_FAILED");
  }
  return {
    id: created.id,
    title: created.title || cleanTitle,
    notes: created.notes || "",
    due: created.due || "",
    status: created.status || "needsAction",
  };
}
