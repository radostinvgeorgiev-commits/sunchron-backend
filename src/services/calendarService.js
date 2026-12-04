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
const DAY_WORDS_ALL = new RegExp(DAY_WORDS_SOURCE, "gu");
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
// Another of the person's things in the same part: their mail in any
// spelling („майла“, his own „мел“, „ел. пощата“, „съобщенията“, Latin
// „pochta“), their files, contacts or tasks. Those have their own tools
// (04.12 review: „какво имам днес в майла“ read the whole day).
const OTHER_OWN_THINGS =
  /(?:ме[йи]л|маил|майл|(?<!\p{L})мел(?:а|ът|ове|овете|ите)?(?!\p{L})|писм|пощ|пошт|поша|(?<!\p{L})почта(?:та)?(?!\p{L})|съобщени|gmail|джимейл|драйв|дрив|drive|файл|фаил|документ|контакт|задач|e-?mail|inbox|инбокс|files?\b|contacts?\b|tasks?\b|to-?do)/u;
const DAY_GREETINGS =
  /(?<!\p{L})(?:добро\s+утро|добър\s+ден|добър\s+вечер|ако\s+обичаш|ако\s+може|моля\s+те|good\s+(?:morning|afternoon|evening))(?!\p{L})/gu;

// A part asks about the person's own day only in one of the usual ways, from
// its first word to its last (04.12 review: day words anywhere and a question
// word anywhere read the whole day and today's mail for „Как да направя деня
// ми по-продуктивен?“, „Кофти ми е денят какво да правя“ or an essay on
// „Моят ден“, while „какво имам за днес“ read nothing):
// - a question: „какво ми е деня днес“, „как ми е денят“, „какво имам (за)
//   днес“, „днес какво имам“, „какво ме чака утре“, „какво ми предстои“,
//   „имам ли нещо днес“, „натоварен ли е денят ми днес“;
// - a request: „покажи ми деня ми“, „подготви ме за деня ми“, „искам да
//   видя деня ми“, „план за деня ми“, „Брифинг за деня ми“, „кажи ми какво
//   имам днес“;
// - in English: "what's my day like", "what do I have today", "show me my
//   day".
// Before it may come a greeting, „ок“, „хайде“, „а“ or „и“; after it only
// days, times of day, „моля“, „накратко“ and the like. The bare words („Моят
// ден 🙂“) ask only when the whole message holds nothing else (onlyDayWords).
const anyOf = (list) => `(?:${list.join("|")})`;
const LEAD_WORDS = [
  "ами", "а", "и", "но", "да", "хей", "ей", "ок", "окей", "добре", "хайде", "айде", "давай", "сега", "та", "абе", "бе",
  "слушай", "значи", "моля", "плс", "здравей", "здравейте", "здрасти", "здрасте", "привет",
  "ok", "okay", "hi", "hey", "hello", "so", "well", "and", "please", "pls", "plz",
];
const TAIL_WORDS = [
  "днеска", "днес", "утре", "вдругиден", "другиден", "след", "довечера", "тази", "вечер", "вечерта", "сутрин",
  "сутринта", "следобед", "обед", "сега", "за", "през", "в", "от", "до", "часа", "ч", "и", "а", "или", "също",
  "моля", "плс", "плиз", "плийз", "накратко", "кратко", "бързо", "набързо", "подробно", "пак", "отново", "още",
  "като", "цяло", "общо", "изобщо", "ок", "окей", "добре", "мерси", "благодаря", "ти", "де", "бе",
  // „какво имам днес за правене“, „какво имам утре за работа“, „какво имам
  // днес да правя“ (04.12 review).
  "за (?:правене|вършене|свършване|работа|работата|деня)", "на (?:работа|работата)", "да (?:правя|върша|свърша)",
  "today", "tomorrow", "tonight", "the", "day", "after", "this", "morning", "afternoon", "evening", "now", "so",
  "far", "like", "look", "looks", "looking", "going", "to", "be", "gonna", "shaping", "up", "ahead", "been",
  "and", "also", "for", "please", "pls", "plz", "thanks", "thank", "you",
];
const LEAD = `(?:(?:${anyOf(LEAD_WORDS)}|\\d{1,2}) )*`;
const TAIL = `(?: (?:${anyOf(TAIL_WORDS)}|\\d{1,2}))*`;
const ASK_WORD = "(?:какво|кво|к['’]во|каво|кфо|ко|що)";
const MY_DAY = "(?:(?:деня|денят) ми|мо(?:я|ят|йт) ден)";
const ONE_DAY = "(?:днеска|днес|утре|вдругиден|другиден|след утре|довечера|тази вечер|тази сутрин|сега)";
const BUSY = "(?:натоварен|пълен|зает|свободен|тежък|лек|спокоен|напрегнат|претоварен|празен)";
// „кажи ми какво имам днес“, „можеш ли да ми кажеш какво ми предстои“.
const ASK_LEAD =
  "(?:(?:(?:кажи|покажи|провери|виж|прочети|прегледай|напомни|обобщи)(?: (?:ми|ме))?|искам да (?:знам|видя|чуя)|(?:можеш|може) ли да ми (?:кажеш|покажеш|провериш)|би ли ми (?:казал|казала|показал|показала)) )?";
// „не помня какво имам днес“: only before what the person has on the day,
// never before „как ми е денят“ (rhetorical: „знаеш ли как ми е денят“).
const WONDER_LEAD = "(?:(?:не помня|не знам|забравих|чудя се|знаеш ли|интересно ми е) )?";
// „направи ми“, „дай ми сутрешен“ before a summary of the day.
const MAKE_LEAD =
  "(?:(?:направи|дай|покажи|изготви|състави|пусни|прати)(?: ми)? )?(?:(?:сутрешен|сутрешния|сутрешният|дневен|дневния|вечерен|кратък|бърз) )?";
const SUMMARY_NOUN =
  "преглед|прегледа|прегледът|резюме|резюмето|обобщение|обобщението|брифинг|брифинга|брифингът";
const DAY_CORES = [
  `${ASK_LEAD}(?:${ASK_WORD}|как|какъв) (?:ми (?:е|ще е|ще бъде) (?:деня|денят|ден)|(?:е|ще е|ще бъде) (?:деня|денят) ми)`,
  `${ASK_LEAD}как (?:ще )?изглежда (?:деня|денят) ми`,
  `${ASK_LEAD}как ми (?:ще )?изглежда (?:деня|денят)`,
  // „обобщи ми деня“, „подготви ми деня“
  "(?:покажи|обобщи|прегледай|подготви|планирай|организирай|подреди)(?: ми)? деня",
  // „моят ден — какво имам?“
  `${MY_DAY} ${ASK_WORD} (?:имам|ме чака|ми предстои)`,
  // „какво трябва да свърша днес“, „какво е планирано за днес“
  `${ASK_WORD} трябва да (?:свърша|направя|правя|върша)(?: (?:за|през))? ${ONE_DAY}`,
  `${ASK_WORD} (?:ми )?е (?:планирано|насрочено|запланувано)(?: (?:за|през))? ${ONE_DAY}`,
  // „колко натоварен е денят ми днес“, „имам ли свободно време днес“
  `колко (?:е )?${"(?:натоварен|пълен|зает|свободен|тежък|напрегнат)"} (?:е )?${MY_DAY}`,
  `имам ли свободно време (?:(?:в|през) ${MY_DAY}(?: ${ONE_DAY})?|(?:(?:за|през) )?${ONE_DAY})`,
  `(?:(?:покажи|кажи|прочети|дай|провери|обобщи|прегледай|разкажи|опиши|изброй|представи|подготви|планирай|организирай|подреди|виж|отвори)(?: (?:ми|ме|ни))?|искам(?: да (?:видя|знам|чуя|прегледам))?) (?:(?:за|на) )?${MY_DAY}`,
  // „Брифинг за деня“, „преглед за утре“, „план за деня ми“. A plan or a
  // schedule for a named day („Програмата ми за утре“, „графикът за днес“)
  // stays the calendar's, as the tool list shows it.
  `${MAKE_LEAD}(?:${SUMMARY_NOUN}) (?:(?:(?:на|за) )?${MY_DAY}|(?:на|за) (?:деня|днес|днеска|утре|вдругиден))`,
  `${MAKE_LEAD}(?:план|плана|планът|програма|програмата|график|графика|графикът) (?:(?:(?:на|за) )?${MY_DAY}|(?:на|за) деня)`,
  `${ASK_LEAD}${WONDER_LEAD}${ASK_WORD}(?: ли)? (?:ще )?имам(?: да (?:правя|върша|свърша))?(?: по (?:програма|график|план))?(?: (?:за|през))? ${ONE_DAY}`,
  `${ASK_LEAD}${WONDER_LEAD}${ASK_WORD} (?:ще )?(?:ме чака|ми предстои)(?:(?: (?:за|през))? ${ONE_DAY})?`,
  `${ONE_DAY} ${ASK_WORD} (?:имам|ме чака|ми предстои)`,
  `имам ли нещо(?: (?:за|през))? ${ONE_DAY}`,
  `${ONE_DAY} имам ли нещо`,
  // „Натоварен ли е денят ми днес?“, „Денят ми утре ще бъде ли натоварен?“,
  // „денят ми днес пълен ли е“, „имам ли пълен ден утре“ (04.12 review: read
  // as telling).
  `${BUSY} ли (?:е|ще е|ще бъде) ${MY_DAY}`,
  `(?:ще )?(?:е|бъде) ли ${BUSY} ${MY_DAY}`,
  `(?:${ONE_DAY} )?${MY_DAY}(?: ${ONE_DAY})? (?:ще )?(?:е|бъде) ли ${BUSY}`,
  `(?:${ONE_DAY} )?${MY_DAY}(?: ${ONE_DAY})? ${BUSY} ли (?:е|ще е|ще бъде)`,
  `(?:ще )?имам ли ${BUSY} ден(?: ${ONE_DAY})?`,
  "(?:what['’]?s|whats|what is|how['’]?s|hows|how is|what does|how does|what will|how will) my day",
  "what (?:do i have|have i got)(?: (?:going on|on|planned|scheduled|to do|lined up|coming up))?(?: (?:for|on))? (?:today|tomorrow|tonight|this (?:morning|afternoon|evening))",
  "(?:(?:show|tell|give|walk) me(?: (?:about|through))?|check|review|summari[sz]e|plan|go over|brief me on|prep me for|prepare me for) my day",
];
const DAY_QUESTION = new RegExp(`^${LEAD}(?:${DAY_CORES.join("|")})${TAIL}$`, "u");
const BARE_DAY = new RegExp(`^${LEAD}(?:${MY_DAY}|my day)${TAIL}$`, "u");

// The agent's own offer or step that shows the person their day, from its
// first word to its last: „Да ти покажа ли деня ти днес?“, „Искаш ли да видиш
// какво ти предстои утре?“, „Искаш ли да ти кажа как изглежда денят ти
// днес?“, „Следва: кратък преглед на деня ти днес.“, "Want me to go over your
// day?". Its small talk („Как ти е денят?“, „Какво ти предстои днес?“) and
// its offers of something else for the day („Искаш ли да видиш няколко идеи
// как да направиш деня ти по-лек?“, "Want me to read your day's horoscope?")
// offer nothing (04.12 review: a „да“ to them read the person's mail).
const YOUR_DAY = "(?:(?:деня|денят) (?:ти|си)|тво(?:я|ят|йт) ден|своя ден|моят ден)";
const OFFER_LEAD_WORDS = [
  "предложена следваща стъпка", "следваща стъпка", "следва", "предложение", "кажи да и", "напиши да и", "ако искаш",
  "искаш ли", "желаеш ли", "би ли искал", "би ли искала", "може ли", "мога ли", "мога", "нека", "сега", "ще", "да",
  "и", "а", "ок", "добре", "хайде",
];
const OFFER_VERB =
  "(?:покажа|кажа|прочета|проверя|прегледам|обобщя|подготвя|направя|дам|изброя|разкажа|представя|опиша|показвам|казвам|проверявам|прочитам|преглеждам|обобщавам|подготвям|правя)";
const YOU_SEE = "(?:видиш|видим|прегледаш|прегледаме|чуеш|разгледаш|разгледаме|погледнеш|погледнем)";
const DAY_SUMMARY = `(?:(?:кратък|кратко|кратка|бърз|бързо|бърза|сутрешен|сутрешния|дневен|дневния) )?(?:преглед|прегледа|резюме|обобщение|брифинг|план|плана|програмата|графика)(?: (?:на|за))? ${YOUR_DAY}`;
const OFFER_TARGET = [
  YOUR_DAY,
  `(?:за|на) ${YOUR_DAY}`,
  `(?:какво|кво) (?:ти предстои|те чака)(?:(?: (?:за|през))? ${ONE_DAY})?`,
  `(?:какво|кво) имаш(?: (?:за|през))? ${ONE_DAY}`,
  `как (?:ще )?изглежда (?:деня|денят) (?:ти|си)`,
  DAY_SUMMARY,
].join("|");
const ENGLISH_OFFER =
  "(?:(?:(?:do you )?want me to|should i|shall i|would you like me to|i can|can i|let me|next|i could) )?(?:go over|show you|show|check|review|read|summari[sz]e|walk you through|run through|look at|pull up) (?:your day|what you have(?: going on| on| planned)?(?: for)? (?:today|tomorrow|tonight)|your (?:schedule|agenda) (?:for )?(?:today|tomorrow))";
const DAY_OFFER = new RegExp(
  `^(?:${anyOf(OFFER_LEAD_WORDS)} )*(?:(?:(?:ти )?${OFFER_VERB}(?: ли)?(?: ти)?|${YOU_SEE}) (?:${OFFER_TARGET})|${DAY_SUMMARY}|${ENGLISH_OFFER})${TAIL}$`,
  "u",
);
// What may stand next to the bare words in the message: greetings, thanks,
// days and dates, „как си“.
const HARMLESS_WORD = `(?:${anyOf([
  ...LEAD_WORDS,
  ...TAIL_WORDS,
  "как си", "как сте", "how are you", "на", "този", "тази", "следващата", "следващия", "седмица", "седмицата",
  "уикенд", "уикенда", "понеделник", "вторник", "сряда", "четвъртък", "петък", "събота", "неделя", "януари",
  "февруари", "март", "април", "май", "юни", "юли", "август", "септември", "октомври", "ноември", "декември",
  "ви", "ри", "ми", "on", "next", "week", "weekend", "monday", "tuesday", "wednesday", "thursday", "friday",
  "saturday", "sunday",
])}|\\d{1,4})`;
const HARMLESS_PART = new RegExp(`^${HARMLESS_WORD}(?: ${HARMLESS_WORD})*$`, "u");
// The words of a text the person works on (a translation, an essay, a poem,
// a grammar question, the „Моят ден“ feature): its day words are the text,
// not a question (04.12 review).
const TEXT_WORK =
  /(?<!\p{L})(?:преведи|преведете|превод|translat|съчинени|есе(?:то|та)?(?!\p{L})|essay|на\s+тема|стихотворени|poem|граматик|правопис|функцията|(?:поправи|коригирай|редактирай|провери)(?:\s+ми)?\s+(?:текста|есето|съчинението|правописа|грешките))/u;

// The words of a part, in lower case and one space apart, without the
// greetings („к'во“ and "what's" stay one word).
function partWords(part) {
  return (String(part).replace(DAY_GREETINGS, " ").match(/[\p{L}\p{N}]+(?:['’]\p{L}+)*/gu) || []).join(" ");
}

// The parts of a message: its sentences, lines and the parts between commas
// („Добро утро, моят ден“, „денят ми е тежък, какво да правя“), and a new
// question after „и“ or „а“ („какво ми е деня днес и какво имам утре“).
// „ел. пощата“ is one part.
const DAY_PARTS = /(?<=[.!?;])(?<!(?<!\p{L})(?:ел|г|ч|напр|вкл|т\.е|др)\.)\s+|\n+|,\s*/u;
const NEXT_QUESTION =
  /\s+(?=(?:и|а|ами|но|i|a|ami|and|but)\s+(?:какво|кво|к['’]во|каво|що|как|какъв|каква|имам\s+ли|kakvo|kvo|k['’]vo|kavo|kak|kakav|kakva|imam\s+li|what|how)(?!\p{L}))/u;
function splitDayParts(text) {
  return text
    .split(DAY_PARTS)
    .flatMap((part) => part.split(NEXT_QUESTION))
    .map((part) => part.trim());
}
// A part as it reads in Cyrillic too („kakvo mi e denya dnes“), without the
// person's own „без поща“.
function partForms(part) {
  return (/[a-z]/u.test(part) ? [part, latinToCyrillic(part).trim()] : [part]).map(withoutExcludedThings);
}

// The whole message, read once for all its sentences (the tool detector asks
// for each one; the 04.12 review timed 2000 short sentences).
let wholeRead = { raw: null };
function wholeMessage(whole) {
  if (wholeRead.raw !== whole) {
    const text = typeof whole === "string" ? whole.toLowerCase() : "";
    wholeRead = { raw: whole, text, textWork: TEXT_WORK.test(text), bare: undefined };
  }
  return wholeRead;
}

// Whether the whole message is the bare day words with only greetings,
// thanks, days and other questions about the day next to them („Добро утро!
// Моят ден днес“): „Моят ден? Ужасен.“, „Денят ми, честно казано, беше
// ужасен.“ or an essay titled „Моят ден“ ask nothing (04.12 review).
function onlyDayWords(whole) {
  let bare = false;
  for (const part of splitDayParts(String(whole || "").toLowerCase())) {
    if (!part) continue;
    let fits = false;
    for (const form of partForms(part)) {
      const words = partWords(form);
      if (words && BARE_DAY.test(words)) bare = true;
      if (!words || BARE_DAY.test(words) || HARMLESS_PART.test(words) || DAY_QUESTION.test(words)) {
        fits = true;
        break;
      }
    }
    if (!fits) return false;
  }
  return bare;
}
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
// so the day words need no question („Моят ден 🙂“, „Сутрешен преглед: моят
// ден“). Otherwise the part is one of the usual questions, or the bare words
// in a message with nothing else (`bare`).
function asksAboutDay(part, { offer = false, asked = false, bare = () => false } = {}) {
  const words = partWords(part);
  if (offer) return DAY_OFFER.test(words);
  if (DAY_QUESTION.test(words)) return true;
  if (asked) return BARE_DAY.test(words) || ENGLISH_DAY_WORDS.test(part) || mentionsDay(part, DAY_WORDS_ALL);
  return BARE_DAY.test(words) && bare();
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
// for both days. The person's own „без поща“ names no other thing. `whole`
// is the whole message when `message` is one of its parts (the tool
// detector reads one sentence at a time): the bare words and a text the
// person works on are judged on all of it.
function dayParts(message, { offer = false, asked = false, whole = message } = {}) {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  const found = [];
  let otherDays = false;
  const read = offer || asked ? null : wholeMessage(whole);
  if (read?.textWork) return { day: "", otherDays };
  const bare = () => (read.bare ??= onlyDayWords(read.text));
  const parts = splitDayParts(text);
  const calendarDays = (form) => WHOLE_WEEK.test(form) || A_DATE.test(form) || PAST_DAY.test(form);
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part) continue;
    const forms = partForms(part);
    if (forms.some((form) => OTHER_OWN_THINGS.test(form))) continue;
    const day = forms.find((form) => asksAboutDay(form, { offer, asked, bare }));
    if (!day || calendarDays(day)) {
      if (forms.some(calendarDays)) otherDays = true;
      continue;
    }
    found.push(day);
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
export function myDayAlsoAsksCalendar(message, { offer = false, asked = false, whole = message } = {}) {
  const { day, otherDays } = dayParts(message, { offer, asked, whole });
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
// `whole`: see dayParts.
export function myDaysAsked(message, today, { offer = false, asked = false, whole = message } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(String(today || ""))) return [];
  const part = dayPart(message, { offer, asked, whole });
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
// `whole`: see dayParts.
export function isCalendarReadRequest(message, { offer = false, day = true, whole = message } = {}) {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  return (
    (/(?:календар|събития|ангажимент|срещи|програмата ми)/u.test(text) ||
      /\bmy\s+(?:google\s+)?(?:calendar|events|meetings|schedule|agenda)\b/u.test(text) ||
      (day && Boolean(dayPart(text, { offer, whole }))) ||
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
