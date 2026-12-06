import { setTimeout as delay } from "node:timers";

const NOTION_API_VERSION = "2022-06-28";
const DEFAULT_TIMEOUT_MS = 10000;

export class NotionServiceError extends Error {
  constructor(message, code = "NOTION_ERROR", status = 502) {
    super(message);
    this.name = "NotionServiceError";
    this.code = code;
    this.status = status;
  }
}

function validateToken(token) {
  const clean = typeof token === "string" ? token.trim() : "";
  if (!clean) {
    throw new NotionServiceError(
      "Липсва Notion Integration Token.",
      "NOTION_TOKEN_MISSING",
      401
    );
  }
  return clean;
}

async function notionFetch(endpoint, { token, method = "GET", body, signal, fetchImpl: optFetch } = {}, fetchImpl = optFetch || fetch) {
  const authToken = validateToken(token);
  const controller = new AbortController();
  const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  const cleanEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;

  try {
    const response = await fetchImpl(`https://api.notion.com/v1${cleanEndpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Notion-Version": NOTION_API_VERSION,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: combinedSignal,
    });

    if (!response.ok) {
      let errorBody = "";
      try {
        errorBody = await response.text();
      } catch {
        // ignore
      }
      console.error(`[Notion] Upstream request failed: ${response.status}`);
      throw new NotionServiceError(
        `Notion върна грешка ${response.status}.`,
        "NOTION_UPSTREAM_ERROR",
        response.status
      );
    }

    if (response.status === 204) {
      return null;
    }

    return await response.json();
  } catch (error) {
    if (error instanceof NotionServiceError) throw error;
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new NotionServiceError(
        "Notion не отговори навреме (таймаут 10s).",
        "NOTION_TIMEOUT",
        504
      );
    }
    throw new NotionServiceError(
      "Връзката с Notion не е достъпна.",
      "NOTION_UNAVAILABLE",
      503
    );
  }
}

export async function searchPages(query = "", options = {}) {
  const payload = {};
  const cleanQuery = typeof query === "string" ? query.trim() : "";
  if (cleanQuery) {
    payload.query = cleanQuery;
  }
  payload.filter = { value: "page", property: "object" };

  const data = await notionFetch("/search", {
    method: "POST",
    body: payload,
    ...options,
  });

  return Array.isArray(data?.results) ? data.results : [];
}

export async function createPage({ token, parentId, title, content = "" } = {}, options = {}) {
  const cleanParentId = typeof parentId === "string" ? parentId.trim() : "";
  const cleanTitle = typeof title === "string" ? title.trim() : "";

  if (!cleanParentId) {
    throw new NotionServiceError(
      "Липсва parentId за създаване на Notion страница.",
      "NOTION_PARENT_MISSING"
    );
  }
  if (!cleanTitle) {
    throw new NotionServiceError(
      "Липсва заглавие (title) за Notion страницата.",
      "NOTION_TITLE_MISSING"
    );
  }

  const cleanContent = typeof content === "string" ? content.trim() : "";
  const children = cleanContent
    ? [
        {
          object: "block",
          type: "paragraph",
          paragraph: {
            rich_text: [
              {
                type: "text",
                text: { content: cleanContent },
              },
            ],
          },
        },
      ]
    : [];

  const payload = {
    parent: { page_id: cleanParentId },
    properties: {
      title: [
        {
          type: "text",
          text: { content: cleanTitle },
        },
      ],
    },
    ...(children.length ? { children } : {}),
  };

  return notionFetch("/pages", {
    token,
    method: "POST",
    body: payload,
    ...options,
  });
}
