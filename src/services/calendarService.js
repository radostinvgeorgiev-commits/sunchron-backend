import { createHash } from "node:crypto";
import {
  createDurableConfirmation,
  markDurableConfirmationUsed,
  validateDurableConfirmation,
} from "./confirmationService.js";
import {
  createGoogleCalendarEvent,
  GoogleDriveError,
  hasSession,
} from "./googleDriveService.js";
import {
  executeAuditedWriteAction,
  isAuditSafetyError,
} from "./permissionService.js";
import { googleConnectUrl as siteGoogleConnectUrl } from "../config/publicOrigin.js";
import { latinToCyrillic, withoutExcludedThings } from "./plainIntentService.js";

const CALENDAR_ACTION = "calendar.write:create_event";
const CONFIRM_PREFIX = "Потвърждавам календарно събитие:";
const REMINDER_CONFIRM_PREFIX = "Потвърждавам календарно напомняне:";
const TIME_ZONE = "Europe/Sofia";
// The limits the event checks use (title, location and description in
// characters); an English page states the same values.
export const CALENDAR_LIMITS = Object.freeze({
  title: 200,
  location: 500,
  description: 2000,
  minDurationMinutes: 5,
  maxDurationMinutes: 1440,
  maxReminderMinutes: 28 * 24 * 60,
});
// Each text field's name in the Bulgarian messages.
const FIELD_LABELS = Object.freeze({
  title: "заглавие",
  location: "мястото",
  description: "описанието",
});
const MAX_REMINDER_MINUTES = CALENDAR_LIMITS.maxReminderMinutes;
const REMINDER_EVENT_DURATION_MINUTES = 5;

function sessionFingerprint(value) {
  return createHash("sha256")
    .update(String(value || ""))
    .digest("hex");
}

function formatHelp() {
  return [
    "Използвай един от точните формати:",
    "Създай събитие: Заглавие | ГГГГ-ММ-ДД ЧЧ:ММ | продължителност в минути | място (по желание) | описание (по желание)",
    "Напомни ми: Заглавие | ГГГГ-ММ-ДД ЧЧ:ММ | 30 минути преди",
  ].join("\n");
}

function invalidDraft(message, code = "CALENDAR_EVENT_FORMAT_REQUIRED") {
  return new GoogleDriveError(`${message}\n${formatHelp()}`, 400, code);
}

function cleanLimitedText(value, field, required = false) {
  const text = typeof value === "string" ? value.trim() : "";
  const label = FIELD_LABELS[field];
  const limit = CALENDAR_LIMITS[field];
  if (required && !text) {
    throw invalidDraft(`Липсва ${label}.`, "CALENDAR_EVENT_FIELD_MISSING");
  }
  if (text.length > limit) {
    // The field goes with the error, so an English page can name it too.
    throw Object.assign(
      invalidDraft(
        `${label} е прекалено дълго. Максимумът е ${limit} знака.`,
        "CALENDAR_EVENT_FIELD_TOO_LONG",
      ),
      { field },
    );
  }
  return text;
}

function parseLocalDateTime(value) {
  const match = String(value || "").match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/u,
  );
  if (!match) {
    throw invalidDraft(
      "Датата и часът трябва да са например 2026-08-05 14:30.",
      "CALENDAR_EVENT_DATE_INVALID",
    );
  }
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const stamp = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (
    stamp.getUTCFullYear() !== year ||
    stamp.getUTCMonth() !== month - 1 ||
    stamp.getUTCDate() !== day ||
    stamp.getUTCHours() !== hour ||
    stamp.getUTCMinutes() !== minute
  ) {
    throw invalidDraft(
      "Датата или часът не съществуват.",
      "CALENDAR_EVENT_DATE_INVALID",
    );
  }
  return {
    stamp,
    dateTime: `${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:00`,
  };
}

function parseDuration(value) {
  const match = String(value || "").match(
    /^(\d{1,4})(?:\s*(?:мин(?:ути?)?|minutes?))?$/iu,
  );
  const minutes = match ? Number(match[1]) : 0;
  const { minDurationMinutes: min, maxDurationMinutes: max } = CALENDAR_LIMITS;
  if (!Number.isInteger(minutes) || minutes < min || minutes > max) {
    throw invalidDraft(
      `Продължителността трябва да е между ${min} и ${max} минути.`,
      "CALENDAR_EVENT_DURATION_INVALID",
    );
  }
  return minutes;
}

function parseReminderMinutes(value) {
  const match = String(value || "").match(
    /^(\d{1,5})\s*(?:мин(?:ути?)?|minutes?)\s+преди$/iu,
  );
  const minutes = match ? Number(match[1]) : -1;
  if (
    !Number.isInteger(minutes) ||
    minutes < 0 ||
    minutes > MAX_REMINDER_MINUTES
  ) {
    throw invalidDraft(
      `Напомнянето трябва да е между 0 и ${MAX_REMINDER_MINUTES} минути преди събитието.`,
      "CALENDAR_REMINDER_OFFSET_INVALID",
    );
  }
  return minutes;
}

function isValidReminderMinutes(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_REMINDER_MINUTES;
}

function addMinutes(localStamp, minutes) {
  return new Date(localStamp.getTime() + minutes * 60_000)
    .toISOString()
    .slice(0, 19);
}

function isReminderWriteRequest(message) {
  const text = typeof message === "string" ? message.trim() : "";
  return /^(?:моля[,\s]+)?напомни\s+ми(?=\s|:|$)/iu.test(text);
}

// "Създай събитие в календара: …", "Create a calendar event: …",
// "Add an event to my calendar: …".
export function isCalendarWriteRequest(message) {
  const text = typeof message === "string" ? message.trim() : "";
  return (
    /(?:създай|добави|запиши|направи)\s+(?:ми\s+)?(?:календарно\s+)?(?:събитие|среща|ангажимент)(?:\s+в\s+(?:google\s+)?календара)?/iu.test(
      text,
    ) ||
    /\b(?:create|add|schedule|make|book)\s+(?:me\s+)?(?:an?\s+)?(?:new\s+)?(?:calendar\s+)?(?:event|meeting|appointment)\b/iu.test(
      text,
    ) ||
    isReminderWriteRequest(text)
  );
}

// The person's day in their own words (item 3, fix 3; Team 2's probe 28.11:
// „какво ми е деня днес“ got „нямам актуална проверка на календара“):
// „какво ми е деня днес“, „моят ден“, „как ми е денят утре“, „какво имам
// днес“, „какво ми предстои утре“, "what's my day", "what do I have today".
// Not when the same part of the message names another of the person's
// things (mail, files, contacts, tasks): those have their own tools.
const DAY_TIMES =
  "(?:днеска|днес|утре|вдругиден|другиден|след\\s+утре|тази\\s+седмица|този\\s+уикенд|в\\s+(?:понеделник|вторник|сряда|четвъртък|петък|събота|неделя))";
const DAY_WORDS_SOURCE = [
  "(?<!\\p{L})(?:деня|денят)\\s+ми(?!\\p{L})",
  "(?<!\\p{L})ми\\s+е\\s+(?:деня|денят|ден)(?!\\p{L})",
  "(?<!\\p{L})мо(?:я|ят|йт)\\s+ден(?!\\p{L})",
  `(?<!\\p{L})(?:какво|кво|к['’]во|каво|що)\\s+(?:имам|ми\\s+предстои)\\s+${DAY_TIMES}(?!\\p{L})`,
].join("|");
const DAY_WORDS = new RegExp(DAY_WORDS_SOURCE, "u");
const DAY_WORDS_ALL = new RegExp(DAY_WORDS_SOURCE, "gu");
// The agent's words for the person's day, read only in its own offer or
// step („Да ти покажа ли деня ти днес?“, „проверявам какво ти предстои
// утре“). In the person's own message they are small talk („Как ти е
// денят?“) and read nothing (04.12 review: it read the person's Gmail).
const OFFER_DAY_WORDS_ALL = new RegExp(
  [
    "(?<!\\p{L})(?:деня|денят)\\s+ти(?!\\p{L})",
    "(?<!\\p{L})ти\\s+е\\s+(?:деня|денят|ден)(?!\\p{L})",
    "(?<!\\p{L})тво(?:я|ят|йт)\\s+ден(?!\\p{L})",
    `(?<!\\p{L})(?:какво|кво)\\s+(?:имаш|ти\\s+предстои)\\s+${DAY_TIMES}(?!\\p{L})`,
  ].join("|"),
  "gu",
);
// How the day goes, said right after the day words („денят ми е тежък“,
// „моят ден мина добре“, „денят ми беше супер а твоят?“), or a day for
// something („днес ми е ден за почивка“, „кога ми е денят за отпуск“): such
// words tell about the day and read nothing, whatever else the sentence asks
// („денят ми е тежък какво да правя“, 04.12 review).
const DAY_STATEMENT = new RegExp(
  "^(?:\\s+(?:днеска|днес|утре|вчера|сега|пак|май|наистина|доста|много|малко))?\\s+(?:(?:е|беше|бе|мина|минава|започна|започва|свърши|свършва|стана|става|изглежда|ще\\s+(?:бъде|е|мине|започне))(?!\\p{L})|за\\s+(?!(?:днеска|днес|утре|вдругиден|другиден)(?!\\p{L}))\\p{L})",
  "u",
);

// Whether the part speaks of the day with these words, not telling how it
// goes.
function mentionsDay(part, words) {
  for (const match of part.matchAll(words)) {
    if (!DAY_STATEMENT.test(part.slice(match.index + match[0].length, match.index + match[0].length + 60))) return true;
  }
  return false;
}

// "my day" ends the words: "What's my day rate?" asks about no day.
const ENGLISH_DAY_END =
  "(?=\\s*(?:$|[?.!,;:])|\\s+(?:like|look|looks|looking|today|tomorrow|tonight|going|ahead|so\\s+far|been|shaping|on|this|next|the\\s+day\\s+after\\s+tomorrow)\\b)";
const ENGLISH_DAY_WORDS = new RegExp(
  `\\b(?:(?:what(?:['’]s|\\s+is)|how(?:['’]s|\\s+is))\\s+my\\s+day${ENGLISH_DAY_END}|what\\s+do\\s+i\\s+have\\s+(?:today|tomorrow|tonight|this\\s+week|on\\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\\b)`,
  "u",
);
// The agent's offer in English: a verb that shows the day ("Want me to go
// over your day?"), never small talk ("How's your day going?").
const ENGLISH_OFFER_DAY_WORDS =
  /\b(?:show|check|review|go\s+over|read|summari[sz]e|see|look\s+at)\s+(?:you\s+)?(?:your\s+day|what\s+you\s+have\s+(?:today|tomorrow))\b/u;
const OTHER_OWN_THINGS =
  /(?:ме[йи]л|маил|писм|пощ|пошт|поша|gmail|джимейл|драйв|дрив|drive|файл|фаил|документ|контакт|задач|e-?mail|inbox|инбокс|files?\b|contacts?\b|tasks?\b|to-?do)/u;
// The day words ask about the day only in a question or a request, in the
// same part of the sentence: a question word or mark, a word that asks to be
// shown („провери деня ми днес“, „подготви ме за деня ми“), „искам да
// видя“, „план за“ or „преглед на“, or the bare words with a greeting, a
// „моля“ or a time of day („моят ден“, „деня ми за днес“, „Добро утро, моят
// ден“, „моят ден утре сутринта 🙂“).
const DAY_ASK = new RegExp(
  [
    "(?<!\\p{L})(?:какво|кво|к['’]во|каво|що|как|какъв|каква|какви|кога)(?!\\p{L})",
    "\\?",
    "(?<!\\p{L})(?:покажи|кажи|прочети|дай|виж|отвори|разкажи|обобщи|провери|опиши|изброй|представи|прегледай|подготви)(?!\\p{L})",
    "(?<!\\p{L})искам\\s+(?:да\\s+(?:видя|знам|чуя|прегледам)|(?=(?:деня|денят|моя|моят)(?!\\p{L})))",
    "(?<!\\p{L})(?:план|програма(?:та)?|график(?:а|ът)?|резюме|обобщение|преглед)\\s+(?:на|за)(?!\\p{L})",
  ].join("|"),
  "u",
);
// The agent's own verbs in an offer or a step („Да ти покажа ли …“,
// „проверявам …“, „Искаш ли да видиш …“). Its small talk („Как ти е
// денят?“, „Как мина денят ти?“) offers nothing.
const OFFER_ASK =
  /(?<!\p{L})(?:покажа|показвам|проверя|проверявам|прочета|прочитам|прегледам|прегледаме|обобщя|обобщавам|видиш|видим)(?!\p{L})/u;
// The bare day words: what is left after the greetings, the „моля“, the
// thanks and the times of day are taken away is „моят ден“ or „деня ми“,
// with the days it names (word by word, so any length costs one pass).
const DAY_GREETINGS =
  /(?<!\p{L})(?:добро\s+утро|добър\s+ден|добър\s+вечер|лека\s+нощ|ако\s+обичаш|ако\s+може|моля\s+те)(?!\p{L})/gu;
const DAY_FILLER_WORDS = new Set([
  "ок", "окей", "добре", "давай", "хайде", "айде", "ами", "хей", "ей", "здравей", "здрасти", "здрасте",
  "привет", "моля", "плс", "благодаря", "мерси", "накратко", "пак", "сега", "още",
]);
const BARE_DAY_TIMES = new Set(["за", "и", "днес", "днеска", "утре", "вдругиден", "другиден", "сутринта", "следобед", "вечерта"]);
function isBareDay(part) {
  const words = part.replace(DAY_GREETINGS, " ").match(/\p{L}+/gu) || [];
  const left = words.filter((word) => !DAY_FILLER_WORDS.has(word));
  if (left.length < 2 || left.length > 8) return false;
  const [first, second, ...rest] = left;
  const day = (/^мо(?:я|ят|йт)$/u.test(first) && second === "ден") || (/^(?:деня|денят)$/u.test(first) && second === "ми");
  return day && rest.every((word) => BARE_DAY_TIMES.has(word));
}
// The parts of a message: its sentences, lines and the parts between
// commas („Добро утро, моят ден“, „денят ми е тежък, какво да правя“).
const DAY_PARTS = /(?<=[.!?;])\s+|\n+|,\s*/u;
// A day before today („моят ден вчера“) is no question about today either:
// the calendar reads it.
const PAST_DAY = /(?<!\p{L})(?:вчера|завчера|онзи\s+ден|yesterday)(?!\p{L})/u;
// A week, a weekday or a date is a calendar question, not one day.
const WHOLE_WEEK =
  /(?:седмица|уикенд|понеделник|вторник|сряда|четвъртък|петък|събота|неделя|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/u;
const A_DATE =
  /(?:(?<!\d)\d{1,2}\s*[./-]\s*\d{1,2}(?!\d)|(?<!\d)\d{1,2}(?:-?(?:ви|ри|ти|ми))?\s+(?:януари|февруари|март|април|май|юни|юли|август|септември|октомври|ноември|декември|january|february|march|april|may|june|july|august|september|october|november|december)|(?<!\p{L})на\s+\d{1,2}(?!\d))/u;

// `offer`: the text is the agent's own offer or step, whose „ти“ is the
// person; it offers the day only with its own verbs. `asked`: the
// plain-words reader already read a request for the calendar or the tasks,
// so the day words need no question word („Моят ден 🙂“, „Подготви ме за
// деня ми“).
function asksAboutDay(part, { offer = false, asked = false } = {}) {
  if (offer) {
    return (
      ENGLISH_OFFER_DAY_WORDS.test(part) ||
      ((mentionsDay(part, OFFER_DAY_WORDS_ALL) || mentionsDay(part, DAY_WORDS_ALL)) && OFFER_ASK.test(part))
    );
  }
  if (ENGLISH_DAY_WORDS.test(part)) return true;
  if (!mentionsDay(part, DAY_WORDS_ALL)) return false;
  return asked || DAY_ASK.test(part) || isBareDay(part);
}

// More days after the asked part, past a comma or a full stop: „какво имам
// днес, утре и вдругиден“, „какво ми е деня днес? а утре?“ (Codex review
// 04.12: the comma lost tomorrow and the day after). Only day words and
// „и“, „а“, „или“.
const DAY_TAIL_WORDS = new Set([
  "и", "а", "или", "също", "днес", "днеска", "утре", "вдругиден", "другиден", "след", "сутринта", "следобед",
  "вечерта", "and", "or", "also", "today", "tomorrow", "tonight", "the", "day", "after",
]);
const DAY_TAIL_TIME = /(?<!\p{L})(?:днес|утре|вдругиден|другиден|today|tomorrow|tonight)/u;
function dayTail(part) {
  for (const form of /[a-z]/u.test(part) ? [part, latinToCyrillic(part).trim()] : [part]) {
    const words = form.match(/\p{L}+/gu) || [];
    if (words.length <= 8 && words.every((word) => DAY_TAIL_WORDS.has(word)) && DAY_TAIL_TIME.test(form)) return form;
  }
  return "";
}

// The parts of the message that ask about the person's own day, as they
// read in Cyrillic, joined (`day`, or ""), and whether another part names a
// week, a weekday, a date or a past day (`otherDays`: „Какво имам днес, а в
// петък?“). Latin letters are read as Bulgarian too („kakvo mi e denya
// dnes“). Every such part counts: „какво имам днес. какво имам утре“ asks
// for both days. The person's own „без поща“ names no other thing.
function dayParts(message, options) {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  const parts = text.split(DAY_PARTS).map((raw) => raw.trim());
  const found = [];
  let otherDays = false;
  const calendarDays = (form) => WHOLE_WEEK.test(form) || A_DATE.test(form) || PAST_DAY.test(form);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const forms = /[a-z]/u.test(part) ? [part, latinToCyrillic(part).trim()] : [part];
    if (forms.some((form) => OTHER_OWN_THINGS.test(withoutExcludedThings(form)))) continue;
    const asked = forms.find((form) => asksAboutDay(form, options));
    if (!asked || calendarDays(asked)) {
      if (forms.some(calendarDays)) otherDays = true;
      continue;
    }
    found.push(asked);
    for (let next = index + 1; next < parts.length; next += 1) {
      const tail = parts[next] && dayTail(parts[next]);
      if (!tail) break;
      found.push(tail);
      index = next;
    }
  }
  return { day: found.join(" "), otherDays };
}

function dayPart(message, options) {
  return dayParts(message, options).day;
}

// Whether a question about the person's day also names a week, a weekday,
// a date or a past day in another part („Какво имам днес, а в петък?“): the
// calendar reads those too.
export function myDayAlsoAsksCalendar(message, { offer = false, asked = false } = {}) {
  const { day, otherDays } = dayParts(message, { offer, asked });
  return Boolean(day) && otherDays;
}

// The days a part names, as days after today: „днес и утре“ is [0, 1],
// „вдругиден“, „другиден“ and „след утре“ are 2, no day word is today.
function dayShifts(part) {
  const shifts = new Set();
  // Whole words from their start: „Сутрешен преглед“ is no „утре“, while
  // „утрешния ден“ and „днеска“ are.
  const rest = part.replace(/(?<!\p{L})(?:вдругиден|другиден|след\s+утре|day\s+after\s+tomorrow)/gu, () => {
    shifts.add(2);
    return " ";
  });
  if (/(?<!\p{L})(?:утре|tomorrow)/u.test(rest)) shifts.add(1);
  if (/(?<!\p{L})(?:днес|today|tonight)/u.test(rest) || !shifts.size) shifts.add(0);
  return [...shifts].sort((a, b) => a - b);
}

// The days a question about the person's own day asks for, as YYYY-MM-DD,
// or [] when the message is no such question (`today` is Sofia's date):
// „какво ми е деня днес“, „моят ден“ and „как ми е денят“ are today,
// „какво имам утре“ is tomorrow, „вдругиден“ the day after, „днес и утре“
// both. A week, a weekday or a date is a calendar question, not one day.
export function myDaysAsked(message, today, { offer = false, asked = false } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(today || ""))) return [];
  const part = dayPart(message, { offer, asked });
  if (!part) return [];
  return dayShifts(part).map((shift) =>
    new Date(Date.parse(`${today}T12:00:00Z`) + shift * 86_400_000).toISOString().slice(0, 10),
  );
}

// The first of those days, or "".
export function myDayAsked(message, today, options = {}) {
  return myDaysAsked(message, today, options)[0] || "";
}

// `day`: false reads only the calendar's own words, not the day words (a
// question about the tools, „Кои инструменти можеш да ползваш за моя ден?“).
export function isCalendarReadRequest(message, { offer = false, day = true } = {}) {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  return (
    (/(?:календар|събития|ангажимент|срещи|програмата ми)/u.test(text) ||
      /\bmy\s+(?:google\s+)?(?:calendar|events|meetings|schedule|agenda)\b/u.test(text) ||
      (day && Boolean(dayPart(text, { offer }))) ||
      // A week, a weekday, a date or a past day of the person's own: the
      // calendar („какво имам в петък“, "What do I have this week?", „моят
      // ден вчера“).
      (day &&
        (WHOLE_WEEK.test(text) || A_DATE.test(text) || PAST_DAY.test(text)) &&
        (mentionsDay(text, DAY_WORDS_ALL) || ENGLISH_DAY_WORDS.test(text)) &&
        !OTHER_OWN_THINGS.test(text))) &&
    !isCalendarWriteRequest(message)
  );
}

export function parseCalendarEventDraft(message) {
  if (!isCalendarWriteRequest(message)) {
    throw invalidDraft("Не разпознах заявка за ново събитие.");
  }
  const segments = String(message)
    .split("|")
    .map((segment) => segment.trim());
  const isReminder = isReminderWriteRequest(segments[0]);
  if (isReminder) {
    if (segments.length !== 3) {
      throw invalidDraft("Липсват точни данни за напомнянето.");
    }
    const title = cleanLimitedText(
      segments[0].replace(/^(?:моля[,\s]+)?напомни\s+ми\s*:\s*/iu, ""),
      "title",
      true,
    );
    const start = parseLocalDateTime(segments[1]);
    const reminderMinutes = parseReminderMinutes(segments[2]);
    return Object.freeze({
      title,
      start: start.dateTime,
      end: addMinutes(start.stamp, REMINDER_EVENT_DURATION_MINUTES),
      durationMinutes: REMINDER_EVENT_DURATION_MINUTES,
      timeZone: TIME_ZONE,
      location: "",
      description: "",
      reminderMinutes,
    });
  }
  if (segments.length < 3 || segments.length > 5) {
    throw invalidDraft("Липсват точни данни за събитието.");
  }

  const title = cleanLimitedText(
    segments[0].replace(
      /^.*?(?:събитие|среща|ангажимент|event|meeting|appointment)(?:\s+(?:в\s+(?:google\s+)?календара|(?:in|to|on)\s+(?:my\s+|the\s+)?(?:google\s+)?calendar))?\s*:\s*/iu,
      "",
    ),
    "title",
    true,
  );
  const start = parseLocalDateTime(segments[1]);
  const durationMinutes = parseDuration(segments[2]);
  const location = cleanLimitedText(segments[3], "location");
  const description = cleanLimitedText(segments[4], "description");

  return Object.freeze({
    title,
    start: start.dateTime,
    end: addMinutes(start.stamp, durationMinutes),
    durationMinutes,
    timeZone: TIME_ZONE,
    location,
    description,
  });
}

export async function prepareCalendarEvent({
  sessionId,
  googleSessionId,
  message,
  createConfirmation = createDurableConfirmation,
  checkSession = hasSession,
}) {
  if (!(await checkSession(googleSessionId))) {
    throw new GoogleDriveError(
      `Google Calendar не е свързан. [Свържи Google](${siteGoogleConnectUrl()}).`,
      401,
      "NOT_CONNECTED",
    );
  }
  const draft = parseCalendarEventDraft(message);
  const isReminder = isValidReminderMinutes(draft.reminderMinutes);
  const confirmation = await createConfirmation({
    sessionId,
    action: CALENDAR_ACTION,
    resource: {
      calendarId: "primary",
      googleSessionFingerprint: sessionFingerprint(googleSessionId),
      title: draft.title,
      start: draft.start,
      end: draft.end,
      timeZone: draft.timeZone,
      ...(isReminder ? { reminderMinutes: draft.reminderMinutes } : {}),
    },
    params: {
      location: draft.location,
      description: draft.description,
    },
  });

  return {
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt,
    draft,
    output: [
      isReminder
        ? "Подготвих календарното напомняне, но още не съм го записал."
        : "Подготвих календарното събитие, но още не съм го записал.",
      `Заглавие: ${draft.title}`,
      "Календар: основен (primary)",
      `Начало: ${draft.start.replace("T", " ")} (${draft.timeZone})`,
      ...(isReminder
        ? [`Напомняне: ${draft.reminderMinutes} минути преди`]
        : [`Продължителност: ${draft.durationMinutes} минути`]),
      ...(draft.location ? [`Място: ${draft.location}`] : []),
      ...(draft.description ? [`Описание: ${draft.description}`] : []),
      "За запис изпрати точно:",
      `${isReminder ? REMINDER_CONFIRM_PREFIX : CONFIRM_PREFIX} ${confirmation.id}`,
    ].join("\n"),
  };
}

export function extractCalendarConfirmationId(message) {
  if (typeof message !== "string") return null;
  const match = message
    .trim()
    .match(
      /^Потвърждавам календарно (?:събитие|напомняне):\s*([0-9a-f]{8}-[0-9a-f-]{27,})$/iu,
    );
  return match?.[1] || null;
}

export async function confirmCalendarEvent({
  confirmationId,
  sessionId,
  googleSessionId,
  validateConfirmation = validateDurableConfirmation,
  consumeConfirmation = markDurableConfirmationUsed,
  createEvent = createGoogleCalendarEvent,
  executeWrite = executeAuditedWriteAction,
}) {
  let confirmation;
  try {
    confirmation = await validateConfirmation(confirmationId, sessionId);
  } catch (error) {
    const statusByCode = {
      CONFIRMATION_NOT_FOUND: 404,
      CONFIRMATION_EXPIRED: 410,
      SESSION_MISMATCH: 403,
    };
    throw new GoogleDriveError(
      error?.message || "Потвърждението е невалидно.",
      statusByCode[error?.code] || 400,
      error?.code || "CONFIRMATION_INVALID",
    );
  }
  if (confirmation.action !== CALENDAR_ACTION) {
    throw new GoogleDriveError(
      "Потвърждението не е за календарно събитие.",
      400,
      "CONFIRMATION_ACTION_MISMATCH",
    );
  }
  if (
    confirmation.resource.googleSessionFingerprint !==
    sessionFingerprint(googleSessionId)
  ) {
    throw new GoogleDriveError(
      "Google сесията не съответства на потвърденото събитие. Подготви събитието отново.",
      403,
      "GOOGLE_SESSION_MISMATCH",
    );
  }
  const reminderMinutes = confirmation.resource.reminderMinutes;
  if (
    reminderMinutes !== undefined &&
    !isValidReminderMinutes(reminderMinutes)
  ) {
    throw new GoogleDriveError(
      "Потвърждението съдържа невалидно календарно напомняне.",
      400,
      "CALENDAR_REMINDER_OFFSET_INVALID",
    );
  }
  await consumeConfirmation(confirmationId);
  try {
    return await executeWrite({
      action: "calendar.write",
      capability: "calendar.write",
      sessionId,
      confirmationId,
      resource: "primary-calendar",
      details:
        reminderMinutes !== undefined ? "create_reminder" : "create_event",
      execute: () =>
        createEvent(googleSessionId, {
          title: confirmation.resource.title,
          start: confirmation.resource.start,
          end: confirmation.resource.end,
          timeZone: confirmation.resource.timeZone,
          location: confirmation.params.location || "",
          description: confirmation.params.description || "",
          ...(reminderMinutes !== undefined ? { reminderMinutes } : {}),
        }),
    });
  } catch (error) {
    if (isAuditSafetyError(error)) {
      throw new GoogleDriveError(error.message, error.status, error.code);
    }
    throw error;
  }
}

export function formatCalendarEventResult(event) {
  const isReminder = isValidReminderMinutes(event.reminderMinutes);
  return [
    isReminder
      ? "Напомнянето е записано в Google Calendar."
      : "Събитието е записано в Google Calendar.",
    `Заглавие: ${event.title}`,
    `Начало: ${String(event.start || "").replace("T", " ")}`,
    ...(isReminder ? [`Напомняне: ${event.reminderMinutes} минути преди`] : []),
    ...(event.url ? [`Отвори: ${event.url}`] : []),
  ].join("\n");
}
