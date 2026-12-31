// A button only loads its request into the console; nothing is sent before
// „Изпълни“. There is no button for PUT /api/library or PUT
// /api/avatar-profile: those replace the whole library or avatar profile,
// so a sample body would erase the person's own data. There is none for
// POST /api/quiz/submit either (an empty answer uses up the day's quiz;
// the quiz is played on the site) or POST /api/task-runs (the chat makes a
// run together with its steps; one made here has none, waits forever and
// cannot be deleted). Each sample uses the field names its route reads.
// A sample that would use paid AI or store the person's words leaves that
// text (a reminder its time) empty for the person to fill in, so sent as
// loaded it is refused and costs nothing. Only a new todo or task keeps its
// sample title („Нова задача“), which costs nothing, and the day plan's note
// may stay empty: as loaded it makes the plan, one paid AI request, after
// the yes every write asks (tests/controlPanelSamples.test.js checks every
// sample: its field names, the filled ones at their routes and the refused
// ones).
const ENDPOINT_GROUPS = [
  {
    title: "Auth и вход",
    items: [
      { method: "GET", path: "/api/auth/session" },
      { method: "POST", path: "/api/auth/login", body: { email: "", password: "" } },
      { method: "POST", path: "/api/auth/logout", body: {} },
      { method: "POST", path: "/api/auth/password-reset", body: { email: "" } },
      { method: "GET", path: "/api/auth/google/start", navigate: "Google" },
      { method: "GET", path: "/api/auth/github/start", navigate: "GitHub" },
      { method: "POST", path: "/api/early-access", body: { email: "", consent: "" } },
    ],
  },
  {
    title: "Система и диагностика",
    items: [
      { method: "GET", path: "/health" },
      { method: "GET", path: "/health/ready" },
      { method: "GET", path: "/health/status" },
      { method: "GET", path: "/health/dependencies" },
      { method: "GET", path: "/api/public-config" },
      { method: "GET", path: "/api/system/configuration" },
      { method: "GET", path: "/api/system/status" },
      { method: "GET", path: "/api/system/logs?limit=20&severity=WARNING" },
      { method: "GET", path: "/api/activity?days=14" },
    ],
  },
  {
    title: "Конектори",
    items: [
      { method: "GET", path: "/api/google/status" },
      { method: "GET", path: "/api/google/connect", navigate: "Google" },
      { method: "POST", path: "/api/google/disconnect", body: {} },
      { method: "GET", path: "/api/github/status" },
      { method: "GET", path: "/api/github/connect", navigate: "GitHub" },
      { method: "POST", path: "/api/github/disconnect", body: {} },
      { method: "GET", path: "/api/connections" },
      { method: "POST", path: "/api/connections/revoke", body: { grantId: "" } },
    ],
  },
  {
    title: "Чат и AI",
    items: [
      { method: "POST", path: "/chat/chat", body: { message: "", sessionId: "sess-control-panel" } },
      { method: "GET", path: "/chat/models" },
      { method: "GET", path: "/chat/assistants" },
      { method: "POST", path: "/chat/search", body: { message: "", sessionId: "sess-control-panel" } },
      { method: "POST", path: "/chat/compare", body: { message: "" } },
      { method: "POST", path: "/api/images", body: { prompt: "" } },
      { method: "POST", path: "/api/videos", body: { prompt: "" } },
      { method: "POST", path: "/api/voice/transcribe", body: { audio: "", mimeType: "audio/webm", language: "bg" } },
      { method: "POST", path: "/api/claude-work", body: { task: "" } },
      { method: "POST", path: "/search/ai", body: { query: "" } },
    ],
  },
  {
    title: "Памет и файлове",
    items: [
      { method: "GET", path: "/memory/profile" },
      { method: "POST", path: "/memory/profile", body: { sessionId: "sess-control-panel", fact: "" } },
      { method: "GET", path: "/memory/knowledge" },
      { method: "POST", path: "/memory/knowledge/preview", body: { text: "Тест" } },
      { method: "GET", path: "/api/knowledge-files" },
      { method: "POST", path: "/api/knowledge-files", body: { name: "Бележка", text: "" } },
      { method: "GET", path: "/api/library" },
      { method: "GET", path: "/api/share/{sessionId}" },
      { method: "POST", path: "/api/share", body: { sessionId: "sess-control-panel" } },
      { method: "GET", path: "/api/shared/{token}" },
      { method: "GET", path: "/api/account/export" },
    ],
  },
  {
    title: "Задачи и продуктивност",
    items: [
      { method: "GET", path: "/api/todos" },
      { method: "POST", path: "/api/todos", body: { text: "Нова задача" } },
      { method: "POST", path: "/api/todos/from-note", body: { note: "" } },
      { method: "GET", path: "/api/routines" },
      { method: "POST", path: "/api/routines", body: { title: "Сутрешна рутина", prompt: "" } },
      { method: "GET", path: "/api/tasks" },
      { method: "POST", path: "/api/tasks", body: { title: "Нова задача", note: "" } },
      { method: "GET", path: "/api/task-runs" },
      { method: "GET", path: "/api/reminders" },
      { method: "POST", path: "/api/reminders", body: { title: "Напомняне", dueAt: "", idempotencyKey: "" } },
      { method: "POST", path: "/api/daily-plan", body: { note: "", period: "day" } },
      { method: "GET", path: "/api/quiz/today" },
      { method: "GET", path: "/api/books" },
      { method: "GET", path: "/api/books/{bookId}/export?format=docx" },
      { method: "POST", path: "/api/books/{bookId}/suggest", body: { text: "", chapter: 1 } },
      { method: "POST", path: "/api/books/{bookId}/check", body: { text: "", chapter: 1 } },
    ],
  },
  {
    title: "Общност и медия",
    items: [
      { method: "GET", path: "/api/community" },
      { method: "POST", path: "/api/community", body: { category: "idea", title: "", body: "" } },
      { method: "GET", path: "/api/causes" },
      { method: "POST", path: "/api/causes", body: { title: "", description: "" } },
      { method: "GET", path: "/api/media" },
      { method: "POST", path: "/api/media", body: { title: "", videoUrl: "" } },
      { method: "GET", path: "/api/market" },
      { method: "GET", path: "/api/dm" },
      { method: "POST", path: "/api/dm", body: { to: "", body: "" } },
      { method: "GET", path: "/api/avatar-profile" },
      { method: "GET", path: "/api/avatar-link" },
      { method: "POST", path: "/api/avatar-link/share", body: { fact: "", shared: true } },
    ],
  },
  {
    title: "Owner инструменти",
    items: [
      { method: "GET", path: "/api/tools/check" },
      { method: "POST", path: "/api/tools/report", body: { items: [] } },
      { method: "GET", path: "/api/tools/switches" },
      { method: "PUT", path: "/api/tools/switches/{toolId}", body: { on: true } },
      { method: "GET", path: "/api/ai-spend" },
      { method: "PUT", path: "/api/ai-spend/limit", body: { limitUsd: "" } },
      { method: "GET", path: "/api/code-workspace/repository" },
      { method: "POST", path: "/api/code-workspace/prepare", body: { repository: "", message: "" } },
      { method: "POST", path: "/api/code-workspace/confirm", body: { confirmationId: "" } },
    ],
  },
];

const state = {
  lastResponse: null,
  // The last answer is shown as an error.
  lastIsError: false,
  // What the output says while there is no answer (see clearOutput).
  emptyNote: "Няма изпълнена заявка.",
  // The last file answer (its link, name, request and time). Its link stays
  // under every later answer, so a made video can still be saved. It is
  // freed when another file comes, „Изчисти“ is pressed, the panel leaves
  // the page, or whose page this is changes: a sign-in or sign-out sent
  // from the panel (after a question that says so) or one the panel
  // notices (see checkWho).
  file: null,
  // Requests sent and not yet answered; „Изпълни“ waits for all of them.
  running: 0,
  // Who is signed in, as the server last said (see readWho); undefined
  // while not known.
  who: undefined,
  // A look has ended (see lookWho). Until one has, nothing can have been
  // sent, so the first person a look names is the page's person.
  looked: false,
  // Grows each time whose page this is changes. An answer to a request sent
  // before the change belongs to the person before and is not shown.
  whoChanges: 0,
  // The last change of person a look noticed (see changePerson): why, and
  // what it took away. A request read before it is not sent; the panel's
  // own sign-in or sign-out is no such change (its person said yes to both).
  change: null,
  // The panel itself is leaving the page (see leavePage).
  leaving: false,
  // The last answer and the file are hidden, not let go, while it is not
  // known whether the person they belong to is the one signed in:
  // "looking" from when the page is not seen until a look says who is
  // signed in, "unknown" after a look that could not tell (see checkWho).
  veil: "",
  // Why a request was not sent while the answer and the file were hidden: a
  // line under the note that hides them, and under them once a look shows
  // them again. It goes with the next answer, „Изчисти“, a change of who is
  // signed in, or when the page is not seen (see notSent).
  notice: "",
};

const els = {
  endpointGroups: document.getElementById("endpointGroups"),
  requestForm: document.getElementById("requestForm"),
  requestMethod: document.getElementById("requestMethod"),
  requestPath: document.getElementById("requestPath"),
  requestBody: document.getElementById("requestBody"),
  runBtn: document.getElementById("runBtn"),
  clearResponseBtn: document.getElementById("clearResponseBtn"),
  responseOutput: document.getElementById("responseOutput"),
  serverStatusChip: document.getElementById("serverStatusChip"),
  googleStatus: document.getElementById("googleStatus"),
  githubStatus: document.getElementById("githubStatus"),
  mcpStatus: document.getElementById("mcpStatus"),
  googleStatusBtn: document.getElementById("googleStatusBtn"),
  googleConnectBtn: document.getElementById("googleConnectBtn"),
  googleDisconnectBtn: document.getElementById("googleDisconnectBtn"),
  githubStatusBtn: document.getElementById("githubStatusBtn"),
  githubConnectBtn: document.getElementById("githubConnectBtn"),
  githubDisconnectBtn: document.getElementById("githubDisconnectBtn"),
  connectionsStatusBtn: document.getElementById("connectionsStatusBtn"),
  grantIdInput: document.getElementById("grantIdInput"),
  revokeConnectionBtn: document.getElementById("revokeConnectionBtn"),
};

function nowLabel() {
  return new Date().toISOString();
}

function formatData(data) {
  if (typeof data === "string") return data;
  return JSON.stringify(data, null, 2);
}

function hasPathPlaceholder(path) {
  return /\{[^/}]+\}/u.test(path);
}

// The site's own questions before it stops a connection (public/app.js,
// public/google-drive.js). Google keeps one permission per account, so
// stopping it stops Google on every device of the person.
const QUESTIONS_BY_PATH = {
  "/api/google/connector-account": "Да разреша ли избрания Google профил само за AI CORE? Другите профили и разрешения не се променят.",
  "/api/google/connector-account/revoke": "Да спра ли Google достъпа на AI CORE? Google профилите и връзките в сайта остават.",
  "/api/google/disconnect":
    "Да спра ли достъпа на NovariumAI до Google? Това спира Google на всички твои устройства. После пощата и Drive се разрешават отново.",
  "/api/github/disconnect": "Да спра ли достъпа на NovariumAI до GitHub?",
  "/api/connections/revoke": "Да прекъсна ли тази връзка? AI асистентът вече няма да вижда паметта ти.",
};

// The route a typed path reaches, read the way the browser sends it:
// "api/google/disconnect", the full address and "/api/google/./disconnect"
// all reach the same Disconnect. The server's routes ignore letter case and
// one trailing slash ("/API/Google/Disconnect/" is the same Disconnect, two
// slashes are no route). Another site's address is no route of this server.
function routeKey(path) {
  let url;
  try {
    url = new URL(path, window.location.href);
  } catch {
    return "";
  }
  if (url.origin !== window.location.origin) return "";
  const route = url.pathname.toLowerCase();
  return route.length > 1 && route.endsWith("/") ? route.slice(0, -1) : route;
}

// A sign-in or sign-out can change whose page this is: signing in, signing
// out, a GitHub disconnect (a sign-out for a person signed in only with
// GitHub) and deleting the account. Each is a POST.
const SIGN_IN_OR_OUT = new Set(["/api/auth/login", "/api/auth/logout", "/api/github/disconnect", "/api/account/delete"]);

function signsInOrOut({ method, path }) {
  return method === "POST" && SIGN_IN_OR_OUT.has(routeKey(path));
}

// Every request other than a read is sent only after a yes: it can change
// the person's data or use paid AI. Ordinary reads are sent at once;
// live provider probes also require confirmation. A sign-in or sign-out
// lets the kept file go (see sendRequest), so its question says so: by the
// file's name, or, while the file is hidden (see state.veil), without it.
function confirmChange(method, path) {
  if (["GET", "HEAD"].includes(method)) {
    const route = routeKey(path);
    let cached = false;
    try {
      const flags = new URL(path, window.location.href).searchParams.getAll("cached");
      cached = flags.length === 1 && flags[0] === "1";
    } catch {}
    if (route === "/api/tools/check" || (route === "/health/status" && !cached))
      return window.confirm("Тази проверка може да направи тестова AI заявка и разход; точната цена не е известна предварително. Да продължа ли?");
    return true;
  }
  let question =
    QUESTIONS_BY_PATH[routeKey(path)] ||
    `Да изпратя ли ${method} ${path}? Заявката може да промени твои данни или да ползва платен AI.`;
  if (state.file && signsInOrOut({ method, path })) {
    question += state.veil
      ? " Скритият файл ще изчезне. Ако е твой и още не е свален, откажи и го свали, щом се покаже."
      : ` Връзката за сваляне на ${state.file.name} ще изчезне. Ако файлът още не е свален, откажи и го свали първо.`;
  }
  return window.confirm(question);
}

function consoleNote(method, path, statusText, message) {
  return { timestamp: nowLabel(), method, path, status: 0, statusText, body: message };
}

// An answer that is a file (a book export, a made video, a data copy) is
// kept as a file the person can save, not printed as text. Text is text/*,
// JSON, XML (also as a "+json" or "+xml" ending), JavaScript and form data.
// A Word, Excel or PowerPoint file has "xml" inside its type name
// ("openxmlformats") and is a file.
const TEXT_TYPE =
  /^(?:text\/[\w.+-]+|application\/(?:json|xml|javascript|x-www-form-urlencoded|[\w.-]+\+(?:json|xml)))$/u;
const FILE_EXTENSIONS = {
  "application/epub+zip": "epub",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/zip": "zip",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

function fileName(disposition, type) {
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/iu.exec(disposition);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // The plain name below.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]+)"|([^;]+))/iu.exec(disposition);
  if (plain) return (plain[1] || plain[2]).trim();
  return `novarium-file.${FILE_EXTENSIONS[type] || "bin"}`;
}

function parseText(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return raw;
  }
}

// Every answer comes from the server, never from the browser's memory: when
// Back or Forward loads the panel again, the browser would otherwise give
// the cards (and who is signed in) as they were for the person before.
async function runApiRequest({ method, path, body }) {
  const headers = { Accept: "application/json, text/plain;q=0.9, */*;q=0.8" };
  const options = { method, headers, credentials: "same-origin", cache: "no-store" };
  if (body && !["GET", "HEAD"].includes(method)) {
    headers["Content-Type"] = "application/json";
    options.body = body;
  }
  const response = await fetch(path, options);
  const type = (response.headers?.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const disposition = response.headers?.get("content-disposition") || "";
  const textual = !type || TEXT_TYPE.test(type);
  let parsed;
  let file = null;
  if (/^\s*attachment/iu.test(disposition) || !textual) {
    const blob = await response.blob();
    file = { blob, name: fileName(disposition, type) };
    parsed = textual
      ? parseText(await blob.text())
      : `Файл (${type}, ${blob.size} байта). Свали го с връзката отдолу.`;
  } else {
    parsed = parseText(await response.text());
  }
  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    path,
    method,
    timestamp: nowLabel(),
    body: parsed,
    file,
    // A form route answers with a redirect; where it led is the answer
    // (for example /plans?request=invalid).
    redirectedTo: response.redirected ? response.url : "",
  };
}

function dropFileLink() {
  if (!state.file) return;
  URL.revokeObjectURL?.(state.file.url);
  state.file = null;
}

// The page keeps an answer of the server or a file (a note of the panel
// itself is neither).
function keepsSomething() {
  return Boolean(state.file || state.lastResponse?.status);
}

// Lets the answer, the file and the line about a request not sent go, with
// a note in their place. An answer still on its way stays hidden if they
// were (see state.veil).
function clearOutput(note = "Няма изпълнена заявка.") {
  dropFileLink();
  state.lastResponse = null;
  state.notice = "";
  state.emptyNote = note;
  render();
}

// Whose page this is changes, or may change now: the kept file, a password
// typed into the console, a typed grant id and the answers still on their
// way belong to the person before. What comes next is the person's after
// (the last answer is replaced next); while the page is not seen, it stays
// hidden until a look says who is signed in (see unveil).
function forgetPerson() {
  dropFileLink();
  forgetTypedPasswords();
  els.grantIdInput.value = "";
  state.veil = document.visibilityState === "hidden" ? "looking" : "";
  state.whoChanges += 1;
}

// What was let go, and why.
function removedNote(why, answer, file) {
  if (answer && file) return `${why}, затова последният отговор и файлът са махнати.`;
  if (answer) return `${why}, затова последният отговор е махнат.`;
  if (file) return `${why}, затова файлът е махнат.`;
  return `${why}.`;
}

// Another person is signed in, or the page cannot say whose its answer was:
// the answer, the file, the request in the console and a typed grant id go,
// and the cards are read again for the person signed in now.
async function changePerson(why) {
  const note = removedNote(why, Boolean(state.lastResponse?.status), Boolean(state.file));
  state.change = { why, note };
  // The answers still on their way are not shown (see sendRequest).
  forgetPerson();
  loadIntoConsole({ method: "GET", path: "/health" });
  clearOutput(note);
  for (const card of [els.googleStatus, els.githubStatus, els.mcpStatus]) card.textContent = "Проверка…";
  await refreshCards();
}

// Who is signed in now (GET /api/auth/session): "owner" for the owner, who
// has one id signed in with GitHub and another signed in with Google only;
// the user id of anyone else; null for nobody; undefined when that is not
// known (no answer, a limit). SUPERSEDED as soon as a newer read starts,
// which then decides: whoever waits on the older one goes on with the newer
// one at once, not when (or if) the older answer comes. While the read
// after a sign-in or sign-out from the panel is on its way, a read waits
// for it (see learnWho).
const SUPERSEDED = Symbol("superseded");
let whoReads = 0;
let learning = null;
let dropRead = () => {};
async function readWho() {
  while (learning) await learning;
  whoReads += 1;
  const mine = whoReads;
  dropRead();
  const dropped = new Promise((resolve) => {
    dropRead = () => resolve(SUPERSEDED);
  });
  let who;
  try {
    const result = await Promise.race([runApiRequest({ method: "GET", path: "/api/auth/session" }), dropped]);
    if (result === SUPERSEDED) return SUPERSEDED;
    if (result.ok && result.body && typeof result.body === "object") {
      const user = result.body.user;
      if (!user) who = null;
      else if (user.role === "owner") who = "owner";
      else if (user.id) who = String(user.id);
    }
  } catch {
    // Not known.
  }
  return mine === whoReads ? who : SUPERSEDED;
}

// After a sign-in or sign-out from the panel, only an answer says who it is
// now; without one, the next look compares with the person before. The
// looks on their way end with this read. A look that starts while it is on
// its way reads after it, so it compares with the person this read names:
// the panel's own sign-in or sign-out is not taken for another person's.
async function learnWho() {
  const read = readWho();
  learning = read;
  let who;
  try {
    who = await read;
  } finally {
    if (learning === read) learning = null;
  }
  if (who !== SUPERSEDED && who !== undefined) {
    state.who = who;
    state.looked = true;
  }
}

// One look at who is signed in: "same" (the person the page is for, or the
// first one known when no look ended before), "changed" (another person),
// "learned" (the first person known after a look that could not tell: the
// answers, the console and the cards since then may be another person's),
// "unknown" (no answer) or "doubt" (one read said another person, the next
// one a third thing). A change counts only when a second read says the
// same, so one failed look-up on the server does not take a person's paid
// file away; a second read that says the page's own person again is the
// answer. SUPERSEDED when a newer look has started, which then decides.
async function lookWho() {
  const who = await readWho();
  if (who === SUPERSEDED) return SUPERSEDED;
  const first = !state.looked;
  state.looked = true;
  if (who === undefined) return "unknown";
  if (who === state.who || (state.who === undefined && first)) {
    state.who = who;
    return "same";
  }
  const again = await readWho();
  if (again === SUPERSEDED) return SUPERSEDED;
  if (again !== undefined && again === state.who) return "same";
  if (again !== who) return "doubt";
  const look = state.who === undefined ? "learned" : "changed";
  state.who = who;
  return look;
}

// The newest look still on its way (see startLook).
let lookOnWay = null;

// Starts a look at who is signed in. Until it ends, a request joins it
// instead of reading again (see lookBeforeSending).
function startLook() {
  const look = lookWho();
  lookOnWay = look;
  look.then(() => {
    if (lookOnWay === look) lookOnWay = null;
  });
  return look;
}

const WHY = {
  changed: "Входът в сайта се смени",
  learned: "Не беше ясно кой е влязъл в сайта",
};

// Shows the answer and the file again after a look said the person they
// belong to is signed in, with the line about a request not sent while they
// were hidden; never while the page is not seen, so whoever sees it next
// sees them only after a look of their own.
function unveil() {
  if (!state.veil || document.visibilityState === "hidden") return;
  state.veil = "";
  render();
}

// While the page is not seen, the answer and the file are hidden: whoever
// sees it next sees them only after a look says they are the same person.
// The line about a request not sent goes (the person has seen it). A
// password typed into the console goes at once: Back or Forward would bring
// it back for the next person.
function hideForNow() {
  forgetTypedPasswords();
  if (!keepsSomething() && state.running === 0) return;
  state.veil = "looking";
  state.notice = "";
  render();
}

// A sign-out or another person's sign-in in another tab or window, or a
// session the server ended, is noticed when the panel is seen or used
// again, also when Back brings it back from the browser's memory, and when
// another tab of the site writes to its storage (see watchThePage): the
// answer, the file, the console, a typed grant id and the cards of the
// person before go. Until a look says who is signed in, they stay hidden; a
// look that cannot tell keeps them hidden, with „Провери пак“.
async function checkWho() {
  const look = await startLook();
  if (look === SUPERSEDED) return;
  if (look === "same") {
    unveil();
  } else if (WHY[look]) {
    await changePerson(WHY[look]);
  } else {
    state.veil = keepsSomething() || state.running > 0 ? "unknown" : "";
    render();
  }
}

// Before a request goes, the panel reads who is signed in: a request typed
// for the person before is not sent for another person, and an answer is
// never shown under another person's file. Gives null to send, otherwise
// why the request is not sent: a note for the answer's place and a line
// for under what is hidden (see notSent). When the server cannot say who is
// signed in, the person using the panel goes on, unless something of a
// person before is hidden or nobody has said yet who is signed in: then
// only a read goes (something made or paid for then would have to go once
// the panel learns who it is). A sign-in or sign-out goes all the same: it
// only changes who is signed in, and what the page keeps goes first (see
// sendRequest). When a newer look found another person while this one
// waited, the request is not sent: it was read from the console of the
// person before. A request joins a look still on its way, and every newer
// look that takes it over, until one decides: two requests that each read
// again would take each other's reads over until neither could tell. A look
// is taken over only by a newer read, and the newest look decides once the
// page's events stop, so a request never goes, nor is refused, on looks
// that decided nothing (a burst of events takes several looks over at
// once). Every request on one look is told what it says before any of them
// goes; the one asked first still goes first (see sendRequest). `change` is
// state.change when the request was asked.
async function lookBeforeSending(request, change) {
  let look = SUPERSEDED;
  while (look === SUPERSEDED) look = await (lookOnWay ?? startLook());
  if (state.change === change) {
    if (look === "same") {
      unveil();
      return null;
    }
    if (WHY[look]) await changePerson(WHY[look]);
  }
  if (state.change !== change) return changedRefusal(request);
  if (signsInOrOut(request)) return null;
  // Something of a person before: a kept answer or file, or another
  // request on its way besides this one.
  const before = keepsSomething() || state.running > 1;
  const reads = ["GET", "HEAD"].includes(request.method);
  if (look === "unknown" && !(state.veil && before) && (reads || state.who !== undefined)) {
    unveil();
    return null;
  }
  // What is kept is hidden now, not only once the request's turn comes.
  if (before) {
    state.veil = "unknown";
    render();
  }
  // Until a look says who is signed in, only reads go, whatever is hidden.
  const why =
    state.who === undefined && !reads
      ? "сайтът още не е казал кой е влязъл, а дотогава тръгват само четения. Изпрати я пак, щом „Провери пак“ разбере кой е"
      : "не беше ясно кой е влязъл в сайта, а тук имаше скрито. Изпрати я пак, щом „Провери пак“ разбере кой е или „Изчисти“ го махне";
  return {
    note: "Не успях да проверя кой е влязъл в сайта, затова заявката не е изпратена. Опитай пак.",
    line: `Заявката ${request.method} ${request.path} не е изпратена: ${why}.`,
  };
}

// Why a request asked before the change of person a look noticed is not
// sent: the note of that change, and its reason for under what is hidden.
function changedRefusal(request) {
  return {
    note: `${state.change.note} Заявката не е изпратена.`,
    line: `Заявката ${request.method} ${request.path} не е изпратена: ${state.change.why}.`,
  };
}

// The last answer and, under it, the kept file's link and why a request was
// not sent while they were hidden. While they are hidden (see state.veil),
// a note says why instead, with that line under it.
// The buttons belong to the current authenticated server answer. They
// disappear with that answer when the identity changes or the page is
// hidden. They load the existing API console and use its confirmation
// and pre-send identity check, never a separate write path.
function appendConnectorChoiceButtons(output, response) {
  if (state.who !== "owner" || state.veil || !response?.ok ||
      routeKey(response.path) !== "/api/google/connector-account" ||
      !Array.isArray(response.body?.candidates) ||
      !/^(?:none|[a-f0-9]{64})$/u.test(response.body.revision)) return;
  const revision = response.body.revision;
  const selectedMessages = {
    "refresh-token-present": "Избраният профил има запазено разрешение за обновяване. Това не е проверка при Google.",
    temporary: "Избраният профил е временно свързан преди последната минута на разрешението.",
    "refresh-window": "Временното разрешение изтича след по-малко от минута и не може да се обнови.",
    "expired-access-only": "Временното разрешение на избрания профил е изтекло.",
    missing: "Точното разрешение на избрания профил липсва. Ако няма друго валидно разрешение за същия профил, свържи го отново и потвърди новия избор тук.",
    fenced: "Разрешенията на избрания профил са променени или прекратени.",
    "invalid-identity": "Самоличността на избрания Google профил не може да бъде потвърдена.",
    "no-data-scope": "Избраният профил няма действащо разрешение за Google данни.",
    unknown: "Избраното разрешение не може да бъде проверено. Обнови списъка, преди да избереш.",
  };
  const selectedState = response.body.selectedGrantState;
  if (Object.hasOwn(selectedMessages, selectedState)) output.append("\n", selectedMessages[selectedState]);
  const add = (label, path, body) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.googleConnectorChoice = "";
    button.addEventListener("click", () => {
      if (state.veil || state.who !== "owner" || state.lastResponse !== response || state.running > 0) return;
      loadIntoConsole({ method: "POST", path, body });
      els.requestForm.requestSubmit();
    });
    output.append("\n", button);
  };
  for (const candidate of response.body.candidates.slice(0, 32)) {
    if (typeof candidate?.label !== "string" || candidate.label.length > 300 ||
        typeof candidate.choiceId !== "string" || !/^[a-f0-9]{64}$/u.test(candidate.choiceId)) continue;
    const sameSubject = candidate.sameVerifiedSubject ? " (същият проверен Google профил)" : "";
    if (selectedState === "unknown") {
      output.append("\n", candidate.label + sameSubject + " · изборът чака повторна проверка");
      continue;
    }
    if (candidate.refreshability !== "refresh-token-present") {
      output.append("\n", (candidate.selected ? "Избран временно: " : "Временно разрешение: ") + candidate.label + sameSubject +
        (typeof candidate.expiresAt === "string" ? " · до " + candidate.expiresAt : "") +
        ". За постоянна връзка е нужно същият Google профил да се потвърди с наличните разрешения.");
      continue;
    }
    add((candidate.selected ? "Избран: " : "Избери: ") + candidate.label + sameSubject + " · има разрешение за обновяване",
      "/api/google/connector-account", { choiceId: candidate.choiceId, expectedRevision: revision, consent: true });
  }
  add("Спри Google само за AI CORE", "/api/google/connector-account/revoke", { expectedRevision: revision, consent: true });
}

function render() {
  const output = els.responseOutput;
  output.classList.remove("error");
  if (state.veil && keepsSomething()) {
    if (state.veil === "looking") {
      output.textContent = "Проверявам кой е влязъл в сайта…";
    } else {
      const answer = Boolean(state.lastResponse?.status);
      const hidden =
        answer && state.file
          ? "последният отговор и файлът са скрити"
          : answer
            ? "последният отговор е скрит"
            : "файлът е скрит";
      output.textContent = `Не успях да проверя кой е влязъл в сайта, затова ${hidden}. `;
      const again = document.createElement("button");
      again.type = "button";
      again.textContent = "Провери пак";
      again.addEventListener("click", () => {
        state.veil = "looking";
        render();
        checkWho();
      });
      output.append(again);
    }
    if (state.notice) output.append(`\n\n${state.notice}`);
    return;
  }
  const response = state.lastResponse;
  if (response) {
    let moved = "";
    if (response.redirectedTo) {
      // A browser never reports the #part of the address it was sent to.
      const to = new URL(response.redirectedTo, window.location.href);
      moved = ` (пренасочено към ${to.pathname}${to.search})`;
    }
    const head = `[${response.timestamp}] ${response.method} ${response.path} -> ${response.status} ${response.statusText || ""}${moved}`;
    output.textContent = `${head}\n\n${formatData(response.body)}`;
    output.classList.toggle("error", state.lastIsError);
    appendConnectorChoiceButtons(output, response);
  } else {
    output.textContent = state.emptyNote;
  }
  if (state.file) {
    const link = document.createElement("a");
    link.href = state.file.url;
    link.download = state.file.name;
    link.textContent = `Свали ${state.file.name}`;
    output.append(`\n\nПоследният файл (${state.file.from}): `, link);
  }
  if (state.notice) output.append(`\n\n${state.notice}`);
}

// A request the panel does not send says why: in the answer's place, or,
// while the answer and the file are hidden (see state.veil), in a line
// under the note that hides them, which stay as they are.
function notSent(note, line = `Заявката ${[note.method, note.path].filter(Boolean).join(" ")} не е изпратена: ${note.body}`) {
  if (state.veil && keepsSomething()) {
    state.notice = line;
    render();
    return;
  }
  setResponse(note, note.statusText === "CLIENT_ERROR");
}

function setResponse(response, isError = false) {
  state.lastResponse = response;
  state.lastIsError = isError;
  state.notice = "";
  if (response.file && typeof URL.createObjectURL === "function") {
    dropFileLink();
    state.file = {
      url: URL.createObjectURL(response.file.blob),
      name: response.file.name,
      from: `${response.method} ${response.path}, ${response.timestamp}`,
    };
  }
  render();
}

function setServerChip(text, ok = false) {
  els.serverStatusChip.textContent = text;
  els.serverStatusChip.classList.toggle("error", !ok);
}

function loadIntoConsole(item) {
  els.requestMethod.value = item.method;
  els.requestPath.value = item.path;
  els.requestBody.value = item.body ? JSON.stringify(item.body, null, 2) : "";
}

// The request in the console, checked before anything is sent.
function readConsole() {
  const method = els.requestMethod.value.trim().toUpperCase();
  const path = els.requestPath.value.trim();
  if (!path) {
    throw new Error("Липсва path.");
  }
  if (hasPathPlaceholder(path)) {
    throw new Error("Замени параметрите в скобите {..} преди изпълнение.");
  }
  let body = "";
  if (!["GET", "HEAD"].includes(method) && els.requestBody.value.trim()) {
    try {
      JSON.parse(els.requestBody.value);
    } catch {
      throw new Error("Невалиден JSON body.");
    }
    body = els.requestBody.value;
  }
  return { method, path, body };
}

// The card buttons whose request, or the card read after it, is still on
// its way.
const busyButtons = new Set();

// The turn of the request asked last (see sendRequest).
let lastTurn = Promise.resolve();

// „Изпълни“, the quick checks and GitHub Disconnect stay off while any
// request is on its way: the same request is not sent twice, and no answer
// comes after a sign-out sent from this page (GitHub Disconnect is one for
// a person signed in only with GitHub).
function setSending(on) {
  els.runBtn.disabled = on;
  els.githubDisconnectBtn.disabled = on || busyButtons.has(els.githubDisconnectBtn);
  document.querySelectorAll(".api-action").forEach((button) => {
    button.disabled = on;
  });
}

// The panel reads who is signed in before a request goes (see
// lookBeforeSending); a request it does not send always says why. A typed
// password leaves the box as the request goes. A sign-in or sign-out lets
// what the page keeps of the person before go first (its question said
// so); after the answer the panel reads who is signed in now and reads the
// cards again. An answer that comes after whose page this is changed is
// not shown. Requests go, or are refused, in the order they were asked.
async function sendRequest(request) {
  state.running += 1;
  setSending(true);
  const signing = signsInOrOut(request);
  // Its turn comes once the request asked before it has gone or was
  // refused: a sign-out asked first goes before a Disconnect asked after
  // it, also when a newer look took the sign-out's look over before the
  // Disconnect was asked (see lookBeforeSending), and the Disconnect's
  // answer shows. Whether it goes is decided on its look, before the
  // sign-out goes: a sign-out lets go what was hidden, which does not say
  // who is signed in. No request waits for another one's answer. A request
  // whose turn comes only after something else has run meanwhile (an
  // answer, an event: the request before it was still reading the cards,
  // for example) looks again once it comes: another person may have signed
  // in where the panel does not hear it (a sign-in in another tab writes
  // nothing to the site's storage). Requests that share one look go on it
  // at once.
  const turn = lastTurn;
  let endTurn;
  lastTurn = new Promise((resolve) => {
    endTurn = resolve;
  });
  const change = state.change;
  let whoChanges = null;
  let response = null;
  let failure = null;
  try {
    let refusal = await lookBeforeSending(request, change);
    // Whether something else runs before the turn comes.
    let waited = false;
    const tick = setTimeout(() => {
      waited = true;
    });
    await turn;
    clearTimeout(tick);
    // A look that noticed another person while this request waited for its
    // turn stops it too; when none did, it looks again.
    if (!refusal && state.change !== change) refusal = changedRefusal(request);
    else if (!refusal && waited) refusal = await lookBeforeSending(request, change);
    if (refusal) {
      notSent(consoleNote(request.method, request.path, "NOT_SENT", refusal.note), refusal.line);
      return null;
    }
    forgetTypedPasswords();
    if (signing) forgetPerson();
    whoChanges = state.whoChanges;
    setResponse(consoleNote(request.method, request.path, "SENDING", "Изпраща се…"));
    const answer = runApiRequest(request);
    endTurn();
    response = await answer;
  } catch (error) {
    failure = error;
  } finally {
    endTurn();
    state.running -= 1;
    setSending(state.running > 0);
  }
  if (whoChanges !== null && whoChanges !== state.whoChanges) {
    setResponse(
      consoleNote(
        request.method,
        request.path,
        "NOT_SHOWN",
        "Входът в сайта се смени, докато заявката чакаше, затова отговорът не е показан.",
      ),
    );
    response = null;
  } else if (failure) {
    setResponse(consoleNote(request.method, request.path, "CLIENT_ERROR", failure.message), true);
  } else {
    setResponse(response, !response.ok);
  }
  if (signing && whoChanges !== null) {
    await learnWho();
    await refreshCards();
    // The answer came while the page was not seen, or while a look was on
    // its way (that look ended with this read): a new look decides, and
    // shows it only once the page is seen.
    if (state.veil) await checkWho();
  }
  return response;
}

// Leaving the page loses the kept file (its link lives only in this page)
// and the answer of a request still on its way, such as a video being made
// (its units are spent all the same). When leaving for a sign-in or connect
// page would lose one of them, the panel asks first and names where it
// goes; another way out (Back, reload, closing the tab) makes the browser
// ask where it can (see watchThePage). Leaving, the panel lets the file go
// and clears the answer, so Back does not bring them back for the next
// person. While they are hidden (see state.veil), the question does not
// say what they are; a request on its way is named all the same (its note
// does not say what it is).
function leavePage(path, where) {
  if (state.running > 0 || state.file) {
    const hidden = Boolean(state.veil) && keepsSomething();
    const lost = [];
    if (state.running > 0) {
      lost.push("Заявка още чака отговор (например видео, което се прави). Ако страницата се смени, отговорът ще се загуби.");
    }
    if (hidden) lost.push("Скритото на тази страница ще се загуби.");
    else if (state.file) lost.push(`Връзката за сваляне на ${state.file.name} е само на тази страница и ще се загуби.`);
    if (!window.confirm(`${lost.join(" ")} Да продължа ли към ${where}?`)) {
      // The note of a request still on its way stays, and so does what is
      // hidden.
      if (state.running === 0 && !hidden) setResponse(consoleNote("GET", path, "NOT_SENT", "Остана на страницата."));
      return;
    }
  }
  state.leaving = true;
  forgetTypedPasswords();
  clearOutput();
  window.location.assign(path);
}

// Disconnect and Revoke: the site's question first, then the request, and
// the card is read again only after the server has answered. The card's
// button is off until then, as the site's own buttons are.
async function stopConnection(request, refresh, button) {
  // A sign-out waits for the answers on their way (see setSending).
  if (state.running > 0 && signsInOrOut(request)) return;
  loadIntoConsole(request);
  if (!confirmChange(request.method, request.path)) {
    notSent(
      consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."),
      `Заявката ${request.method} ${request.path} не е изпратена.`,
    );
    return;
  }
  busyButtons.add(button);
  button.disabled = true;
  try {
    await sendRequest({ ...request, body: JSON.stringify(request.body ?? {}) });
    // After a sign-out the panel has read every card already.
    if (!signsInOrOut(request)) await refresh();
  } finally {
    busyButtons.delete(button);
    button.disabled = false;
    setSending(state.running > 0);
  }
}

// The card a stop request changes, so a Disconnect or Revoke sent from the
// console also shows on its card.
function cardRefreshFor(path) {
  switch (routeKey(path)) {
    case "/api/google/disconnect":
      return refreshGoogleStatus;
    case "/api/github/disconnect":
      return refreshGithubStatus;
    case "/api/connections/revoke":
      return refreshConnectionsStatus;
    default:
      return null;
  }
}

function renderEndpointGroups() {
  ENDPOINT_GROUPS.forEach((group) => {
    const wrapper = document.createElement("section");
    wrapper.className = "endpoint-group";

    const title = document.createElement("h3");
    title.textContent = group.title;
    wrapper.appendChild(title);

    const list = document.createElement("div");
    list.className = "endpoint-list";

    group.items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "endpoint-button";
      btn.innerHTML = `<span class="endpoint-method">${item.method}</span>${item.path}`;
      // A click loads the request; „Изпълни“ sends it. Only the sign-in
      // and connect buttons go on at once, as the site's own buttons do
      // (they ask first when leaving would lose a file or an answer, and a
      // no leaves the console as it was).
      btn.addEventListener("click", () => {
        if (item.navigate) {
          leavePage(item.path, item.navigate);
          return;
        }
        loadIntoConsole(item);
        const waiting = hasPathPlaceholder(item.path);
        setResponse(
          consoleNote(
            item.method,
            item.path,
            waiting ? "WAITING_FOR_PARAMS" : "LOADED",
            waiting
              ? "Замени placeholder стойностите в URL и натисни Изпълни."
              : "Заявката е в конзолата. Провери я и натисни Изпълни.",
          ),
          waiting,
        );
        // The next step is „Изпълни“. Focusing it keeps the page at the
        // clicked button, and on a phone it opens no keyboard (a text
        // field would).
        els.runBtn.focus({ preventScroll: true });
      });
      list.appendChild(btn);
    });

    wrapper.appendChild(list);
    els.endpointGroups.appendChild(wrapper);
  });
}

async function refreshGoogleStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/google/status" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.googleStatus.textContent = summary;
  } catch {
    els.googleStatus.textContent = "Google статусът не е достъпен.";
  }
}

async function refreshGithubStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/github/status" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.githubStatus.textContent = summary;
  } catch {
    els.githubStatus.textContent = "GitHub статусът не е достъпен.";
  }
}

async function refreshConnectionsStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/api/connections" });
    const summary = typeof result.body === "object" ? JSON.stringify(result.body) : String(result.body);
    els.mcpStatus.textContent = summary;
  } catch {
    els.mcpStatus.textContent = "MCP връзките не са достъпни.";
  }
}

function refreshCards() {
  return Promise.all([refreshGoogleStatus(), refreshGithubStatus(), refreshConnectionsStatus()]);
}

async function refreshServerStatus() {
  try {
    const result = await runApiRequest({ method: "GET", path: "/health/ready" });
    setServerChip(result.ok ? "Backend: READY" : `Backend: ${result.status}`, result.ok);
  } catch {
    setServerChip("Backend: OFFLINE", false);
  }
}

function blankPasswords(value) {
  if (!value || typeof value !== "object") return false;
  let blanked = false;
  for (const key of Object.keys(value)) {
    if (/password/iu.test(cutMarks(key).normalize("NFKC")) && value[key] !== "") {
      value[key] = "";
      blanked = true;
    } else if (blankPasswords(value[key])) {
      blanked = true;
    }
  }
  return blanked;
}

// A run of more than 30 marks over a sign is cut to 30 before NFKC (so is a
// run with the half-width sound marks ﾞ and ﾟ in it, which NFKC makes such
// marks): NFKC puts the marks of a run in order in time that grows with the
// square of the run's length (100 000 marks take seconds, 400 000 nearly a
// minute). A cut run is still a run of marks after the same sign, but which
// marks join the sign or come last may change, so for such a text the check
// may differ from one on the whole run. No one types more than 30 marks over
// one sign. Each run of three or more marks is read once, from its first
// mark: up to 30 marks, and only when another mark follows, the rest 1 000
// at a time (see givesPassword on why no loop is longer). Shorter runs, as in
// most text with marks, are passed over inside the search itself.
function cutMarks(text) {
  const run = /[\p{M}ﾞﾟ]{3,30}/gu;
  const more = /[\p{M}ﾞﾟ]{1,1000}/uy;
  let cut = "";
  let from = 0;
  for (let found = run.exec(text); found; found = run.exec(text)) {
    // Shorter than 30 (an astral mark is two long): the whole run.
    if (run.lastIndex - found.index < 30) continue;
    more.lastIndex = run.lastIndex;
    if (!more.test(text)) continue;
    cut += text.slice(from, run.lastIndex);
    let end = more.lastIndex;
    while (more.test(text)) end = more.lastIndex;
    from = run.lastIndex = end;
  }
  return cut + text.slice(from);
}

// A name with "password" in it before ":" or "=" (see givesPassword): the
// whole run of name signs around a "password" (the letters a to z, digits,
// _ . % [ ] and dashes; a quote or a backtick right before "]" counts as
// one of them), then a quote, a backtick or neither, spaces and ":" or "="
// (also "?=", "??=" or "||=", which set a value not set yet). A "password"
// after a space or a tab whose run a quote or a backtick ends is a word in
// a quoted label, no name (Click “Reset password”: …): a quoted name with a
// space in it counts only where a key starts. Read by hand, from each
// "password" to the end of its run and on from there, so each sign is read
// once.
function setsPasswordName(plain) {
  const text = plain.replace(/["'`](?=\])/g, ".");
  const run = /[\w.%[\]‒–—-]*/y;
  const set = /["'`]?\s*(?:[:=]|(?:\?\??|\|\|)=)/y;
  for (let at = text.indexOf("password"); at !== -1; at = text.indexOf("password", run.lastIndex)) {
    run.lastIndex = at;
    run.test(text);
    const label = /[ \t]/.test(text.charAt(at - 1)) && /["'`]/.test(text.charAt(run.lastIndex));
    set.lastIndex = run.lastIndex;
    if (!label && set.test(text)) return true;
  }
  return false;
}

// A quoted key with "password" in it set in brackets with spaces (see
// givesPassword): after each such key its steps one by one (.name, or an
// index in brackets with no quote and no "]" in it), then "=" (not "==",
// "===" or "=>"; also "?=", "??=" or "||="). Each key and each step is read
// once.
function setsPasswordKey(plain) {
  const key = /\[[ \t]*["'](?=[^"'\n]*password)[^"'\n]*["'][ \t]*\]/g;
  const step = /\.[\w$]+|\[[^\]"']*\]/y;
  const set = /[ \t]*(?:\?\??|\|\|)?=(?![=>])/y;
  for (let found = key.exec(plain); found; found = key.exec(plain)) {
    let end = key.lastIndex;
    step.lastIndex = end;
    while (step.test(plain)) end = step.lastIndex;
    set.lastIndex = end;
    if (set.test(plain)) return true;
    key.lastIndex = found.index + 1;
  }
  return false;
}

// A run of more than two typographic dashes reads as two (see givesPassword),
// so the part of the check with the u flag never loops over a long run.
function twoDashes(plain) {
  return plain.replace(/([‒–—]{2})[‒–—]+/g, "$1");
}

// Text that gives a password: a name with "password" in it before ":" or "="
// ("password": …, "newPassword": …, password=…, user[password]=…,
// user%5Bpassword%5D=…, data['password'] = …, also in backticks as MySQL and
// Markdown write a name, `password`=…, and with "?=", "??=" or "||=":
// DB_PASSWORD ?= …); a quoted key with "password"
// in it set in brackets with spaces (data[ 'password' ] = …, also with
// .value, [0] or [] after the brackets; not compared with == or ===, nor
// before =>); a quoted name with "password" in it where a
// key starts (at the start of a line, or after "{" or ","), before ":" or
// "=", or before the next quoted value after a space
// ("password confirmation": …, "password" "…"); or a --password option. The
// option counts at the start of a line, after a sign that is no part of a
// word (a space or a quote, also ´ typed as a quote and an emoji with its
// variation selector; not a letter, a mark on a letter or a digit), and
// right after a letter of a script written without spaces (Chinese,
// Japanese, Thai, Lao, Khmer, Burmese: 加上--password). Before "--" a
// typographic dash is such a sign (参数——--password), a hyphen is not
// (page---password, a dash as LaTeX writes it); before the dash a phone or a
// document makes of "--" no dash is. Quotes a phone or a document types
// (“…”, „…“, ‘…’), quotes escaped in code (\"…\"), what a Chinese keyboard
// types (「…」, ＂…＂, ：, ＝, 【…】, －－ and letters as wide as a character)
// and the dash a phone or a document makes of "--" (—password, –password)
// count as the plain ones. Text that only names the word gives none: a task
// about a password reset page, about a „Reset password“ button (also before
// ":" or "=>", after a comma, in a list of buttons, or in brackets), or with a
// dash between two words (the login page—password reset, पन्ने—password,
// Φάση ΙΙ—password reset, and the Chinese dash: 登录页面——password重置).
// A name, and a key in brackets with steps after it, are read by hand (see
// setsPasswordName and setsPasswordKey): a regular expression that repeats
// a choice keeps a note for each round, and a long name or a long chain of
// steps made the browser give up (Chrome with an error after about 8 million
// rounds; Safari, which ran that expression without its JIT, after about
// 800 000, finding no password), so the password stayed in the box. Chrome
// does the same with a loop over a class like [^"'] in an expression with
// the u flag, once the text has a sign beyond Latin-1 (a Cyrillic letter,
// say). So only the part that needs \p{…} has that flag, and its loops stay
// short: a run of marks is cut to 30 first (see cutMarks), a run of
// typographic dashes reads as two. Each sign is read a fixed number of
// times, so the time grows with the length of the text.
function givesPassword(text) {
  const plain = cutMarks(text)
    .replace(/[“”„‟«»″「」『』]/gu, '"')
    .replace(/[‘’‚‛′]/gu, "'")
    .replace(/【/gu, "[")
    .replace(/】/gu, "]")
    .normalize("NFKC")
    // Backslashes before a quote go; a run of them is read once, also when
    // no quote comes after it.
    .replace(/\\+(["']?)/g, (run, quote) => quote || run)
    // Small letters instead of the i flag: with that flag a Greek Ι or ι
    // would count as a mark (U+0345, an iota written under a letter, is one).
    .toLowerCase();
  return (
    setsPasswordName(plain) ||
    setsPasswordKey(plain) ||
    /(?:^[^\S\n\r\u2028\u2029]*|[{,]\s*)["'](?=[^"'\n]*password)[^"'\n]*["'](?:\s*[:=]|\s+["'])/m.test(plain) ||
    // A run of more than two typographic dashes reads as two: an option
    // counts after one such dash or after a run of them.
    /(?:^|[^\p{L}\p{M}\p{N}‒–—-])\p{M}*(?:--|[‒–—]+)password|[‒–—]\p{M}*--password|[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Thai}\p{scx=Laoo}\p{scx=Khmr}\p{scx=Mymr}](?:--|[‒–—])password/mu.test(
      twoDashes(plain),
    )
  );
}

// A password typed into the body (under any key with "password" in its
// name, at any depth, also in wide letters) is sent once and cleared from
// the box as it goes, so it is not left on the page for the next person,
// nor sent again with the next request. It also goes when whose page this
// is changes, when the page is not seen and when the panel leaves the page.
// A body that is no JSON object or list (or a JSON text in quotes) goes
// whole when it gives a password (see givesPassword). So does a body the
// browser cannot check to the end (a list nested too deep for it, say): a
// password must not stay in the box, and what comes after the check (the
// rest of hiding the page, of a sign-in) still runs. JSON can write a
// letter as \u and its number ("pass\u0077ord"), so a body with "\u" in it
// is read as JSON too, though "password" is not in it as typed.
function forgetTypedPasswords() {
  const text = els.requestBody.value;
  try {
    if (!/password|\\u/iu.test(cutMarks(text).normalize("NFKC"))) return;
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    if (typeof data === "string") {
      if (givesPassword(data)) els.requestBody.value = "";
      return;
    }
    if (blankPasswords(data)) els.requestBody.value = JSON.stringify(data, null, 2);
  } catch {
    els.requestBody.value = "";
  }
}

function bindForm() {
  els.requestForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    // One request at a time, also for Enter in a field of the form.
    if (state.running > 0) return;
    let request;
    try {
      request = readConsole();
    } catch (error) {
      notSent(consoleNote(els.requestMethod.value, els.requestPath.value, "CLIENT_ERROR", error.message));
      return;
    }
    if (!confirmChange(request.method, request.path)) {
      notSent(
        consoleNote(request.method, request.path, "NOT_SENT", "Заявката не е изпратена."),
        `Заявката ${request.method} ${request.path} не е изпратена.`,
      );
      return;
    }
    await sendRequest(request);
    const refresh = request.method === "GET" || signsInOrOut(request) ? null : cardRefreshFor(request.path);
    if (refresh) await refresh();
  });

  els.clearResponseBtn.addEventListener("click", () => clearOutput());
}

function bindStaticButtons() {
  document.querySelectorAll(".api-action").forEach((button) => {
    button.addEventListener("click", () => {
      const item = {
        method: button.dataset.method || "GET",
        path: button.dataset.path || "/health",
      };
      loadIntoConsole(item);
      els.requestForm.requestSubmit();
    });
  });
}

function bindConnectorButtons() {
  els.googleStatusBtn.addEventListener("click", async () => {
    await refreshGoogleStatus();
  });
  els.googleConnectBtn.addEventListener("click", () => leavePage("/api/google/connect", "Google"));
  els.googleDisconnectBtn.addEventListener("click", () =>
    stopConnection(
      { method: "POST", path: "/api/google/disconnect", body: {} },
      refreshGoogleStatus,
      els.googleDisconnectBtn,
    ),
  );

  els.githubStatusBtn.addEventListener("click", async () => {
    await refreshGithubStatus();
  });
  els.githubConnectBtn.addEventListener("click", () => leavePage("/api/github/connect", "GitHub"));
  els.githubDisconnectBtn.addEventListener("click", () =>
    stopConnection(
      { method: "POST", path: "/api/github/disconnect", body: {} },
      refreshGithubStatus,
      els.githubDisconnectBtn,
    ),
  );

  els.connectionsStatusBtn.addEventListener("click", async () => {
    await refreshConnectionsStatus();
  });
  els.revokeConnectionBtn.addEventListener("click", () => {
    const grantId = els.grantIdInput.value.trim();
    const request = { method: "POST", path: "/api/connections/revoke", body: { grantId } };
    if (!grantId) {
      loadIntoConsole(request);
      notSent(consoleNote(request.method, request.path, "CLIENT_ERROR", "Впиши grantId на връзката."));
      return undefined;
    }
    return stopConnection(request, refreshConnectionsStatus, els.revokeConnectionBtn);
  });
}

// Whose page this is is read again when the panel is seen again, when its
// window is used again (a window beside the site's is never hidden), and
// when another tab of the site writes its chat number: on a new chat, on
// an opened one and on a sign-out (before the sign-out request, and again
// when the signed-out site loads), or empties its storage when the account
// is deleted (see checkWho). A sign-in in another tab writes nothing (the
// chat number is there already): the next look notices it. While the page
// is not seen, the answer and the file are hidden.
function watchThePage() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkWho();
    else hideForNow();
  });
  window.addEventListener("pagehide", hideForNow);
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    state.leaving = false;
    checkWho();
  });
  window.addEventListener("focus", () => checkWho());
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === "synchronSessionId") checkWho();
  });
  // Back, reload, closing the tab or another address would lose the kept
  // file or an answer on its way: the browser asks first where it can (not
  // on an iPhone or iPad).
  window.addEventListener("beforeunload", (event) => {
    // The panel's own leave has asked already. If that leave does not
    // happen after all (Stop, Esc), the next way out asks again.
    if (state.leaving) {
      state.leaving = false;
      return;
    }
    if (state.running === 0 && !state.file) return;
    event.preventDefault();
    event.returnValue = true;
  });
}

async function bootstrap() {
  renderEndpointGroups();
  bindForm();
  bindStaticButtons();
  bindConnectorButtons();
  watchThePage();
  await Promise.all([refreshServerStatus(), refreshCards(), checkWho()]);
}

bootstrap();
