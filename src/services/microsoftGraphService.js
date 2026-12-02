const GRAPH_ORIGIN = "https://graph.microsoft.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const GRAPH_REQUIRED_SCOPES = Object.freeze({
  profile: "User.Read",
  files: "Files.Read",
  calendar: "Calendars.Read",
  mail: "Mail.Read",
  mailSend: "Mail.Send",
  calendarWrite: "Calendars.ReadWrite",
});

export class MicrosoftGraphError extends Error {
  constructor(message, status = 502, code = "MICROSOFT_GRAPH_ERROR") {
    super(message);
    this.name = "MicrosoftGraphError";
    this.code = code;
    this.status = status;
  }
}

function safeToken(token) {
  const value = String(token || "").trim();
  if (!value) {
    throw new MicrosoftGraphError(
      "Microsoft Graph токенът не е наличен.",
      401,
      "MICROSOFT_GRAPH_TOKEN_MISSING",
    );
  }
  return value;
}

function safePath(path) {
  const clean = String(path || "").trim();
  if (
    !clean.startsWith("/") ||
    clean.length > 500 ||
    clean.includes("..") ||
    /[^\w./:?=&,%$'!()@+-]/u.test(clean)
  ) {
    throw new MicrosoftGraphError(
      "Невалиден Microsoft Graph път.",
      400,
      "MICROSOFT_GRAPH_PATH_INVALID",
    );
  }
  return clean;
}

export function createMicrosoftGraphService({
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  async function request(accessToken, path, options = {}) {
    const url = new URL(safePath(path), GRAPH_ORIGIN);
    if (url.origin !== GRAPH_ORIGIN) {
      throw new MicrosoftGraphError(
        "Microsoft Graph адресът е отхвърлен.",
        400,
        "MICROSOFT_GRAPH_ORIGIN_INVALID",
      );
    }
    const response = await fetchImpl(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${safeToken(accessToken)}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const contentType = String(response.headers?.get?.("content-type") || "");
    const payload = contentType.includes("application/json")
      ? await response.json().catch(() => ({}))
      : null;
    if (!response.ok) {
      const status = response.status === 401 ? 401 : response.status === 403 ? 403 : 502;
      const code =
        response.status === 401
          ? "MICROSOFT_GRAPH_TOKEN_EXPIRED"
          : response.status === 403
            ? "MICROSOFT_GRAPH_CONSENT_REQUIRED"
            : "MICROSOFT_GRAPH_UPSTREAM_ERROR";
      throw new MicrosoftGraphError(
        status === 403
          ? "Microsoft Graph разрешението още не е одобрено."
          : "Microsoft Graph заявката е неуспешна.",
        status,
        code,
      );
    }
    return { response, payload };
  }

  async function profile(accessToken) {
    const { payload } = await request(accessToken, "/v1.0/me");
    return {
      id: String(payload?.id || ""),
      displayName: String(payload?.displayName || ""),
      email: String(payload?.mail || payload?.userPrincipalName || ""),
    };
  }

  async function listDriveFiles(accessToken, { limit = 100 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
    const { payload } = await request(
      accessToken,
      `/v1.0/me/drive/root/children?$top=${safeLimit}`,
    );
    return (Array.isArray(payload?.value) ? payload.value : []).map((item) => ({
      id: String(item?.id || ""),
      name: String(item?.name || ""),
      size: Number(item?.size) || 0,
      webUrl: String(item?.webUrl || ""),
      modifiedAt: String(item?.lastModifiedDateTime || ""),
      folder: Boolean(item?.folder),
    }));
  }

  async function listCalendarEvents(accessToken, { start, end, limit = 50 } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const params = new URLSearchParams({
      $top: String(safeLimit),
      $orderby: "start/dateTime asc",
    });
    if (start) params.set("startDateTime", String(start));
    if (end) params.set("endDateTime", String(end));
    const endpoint = start && end
      ? `/v1.0/me/calendarView?${params}`
      : `/v1.0/me/events?${params}`;
    const { payload } = await request(accessToken, endpoint);
    return (Array.isArray(payload?.value) ? payload.value : []).map((event) => ({
      id: String(event?.id || ""),
      subject: String(event?.subject || ""),
      start: event?.start || null,
      end: event?.end || null,
      location: String(event?.location?.displayName || ""),
      webLink: String(event?.webLink || ""),
    }));
  }

  async function sendMail(accessToken, message, { confirmed = false } = {}) {
    if (!confirmed) {
      throw new MicrosoftGraphError(
        "Изпращането на Microsoft Outlook имейл изисква потвърждение.",
        409,
        "CAPABILITY_CONFIRMATION_REQUIRED",
      );
    }
    const { response } = await request(
      accessToken,
      "/v1.0/me/sendMail",
      {
        method: "POST",
        body: JSON.stringify({
          message,
          saveToSentItems: true,
        }),
      },
    );
    return { sent: response.status === 202 };
  }

  return {
    requiredScopes: GRAPH_REQUIRED_SCOPES,
    profile,
    listDriveFiles,
    listCalendarEvents,
    sendMail,
  };
}

let defaultService;
export function getMicrosoftGraphService() {
  return (defaultService ||= createMicrosoftGraphService());
}
