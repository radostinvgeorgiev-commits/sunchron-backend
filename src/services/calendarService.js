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
import { latinToCyrillic, withoutOwnChoices } from "./plainIntentService.js";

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

// Tomorrow as people type it in English ("tmrw", "2moro", "tommorow"; fourth
// review 04.12: they read today's whole day with today's mail).
const TOMORROW_WORDS = "(?:tomorrow|tmrw|tmr|2moro|2morrow|tomorow|tommorow|tommorrow)";
// "my day" ends the words: "What's my day rate?" asks about no day.
const ENGLISH_DAY_END = `(?=\\s*(?:$|[?.!,;:])|\\s+(?:like|look|looks|looking|lookin|today|${TOMORROW_WORDS}|tonight|going|ahead|so\\s+far|been|shaping|on|this|next|the\\s+day\\s+after\\s+${TOMORROW_WORDS})\\b)`;
const ENGLISH_DAY_WORDS = new RegExp(
  `\\b(?:(?:what(?:['’]s|\\s+is)|how(?:['’]s|\\s+is))\\s+my\\s+day${ENGLISH_DAY_END}|what\\s+do\\s+i\\s+have\\s+(?:today|${TOMORROW_WORDS}|tonight|this\\s+week|on\\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\\b)`,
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
// its first word to its last (third review 04.12: day words anywhere and a
// question word anywhere read the whole day and today's mail for „Как да
// направя деня ми по-продуктивен?“ or an essay on „Моят ден“):
// - a question: „какво ми е деня днес“, „денят ми какъв е днес“, „какво имам
//   (за) днес“, „днес какво имам“, „какво ме чака утре“, „имам ли нещо днес“,
//   „натоварен ли е денят ми днес“, „свободен ли съм днес“;
// - a request: „покажи ми деня ми“, „подготви ме за деня“, „искам да видя
//   деня си“, „направи ми преглед на деня ми“, „кажи ми какво имам днес“;
// - in English: "what's my day like", "what do I have today", "show me my
//   day", "am I busy today".
// Before it may come greetings, „ок“, „хайде“, „брат“, the avatar's name and,
// once, words that ask („кажи ми“, „можеш ли да провериш“, "can you tell
// me"); after it days, times of day, „на работа“, „моля“, „брат“, a laugh, and
// a reason („че не помня“, "because I forgot"). Fourth review 04.12: one such
// word more („какво имам днес брат“, „я кажи какво имам днес“) read nothing.
// The bare words („Моят ден 🙂“, „Брифинг за деня“, „какво ми предстои“) ask
// only when the whole message holds nothing else (onlyDayWords). Each list
// holds each word once, and no phrase its other words make up, so a long run
// of them is read in one pass (fourth review 04.12: „Моят ден, и и и … x“
// held the server for seconds).
const escapeWord = (word) => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const wordsOf = (...lists) => `(?:${[...new Set(lists.flat())].map(escapeWord).join("|")})`;

const LEAD_WORDS = [
  "ами", "а", "и", "но", "да", "хей", "ей", "ехо", "ало", "е", "ок", "окей", "окк", "оки", "добре", "хайде", "айде",
  "давай", "даваи", "дсаваи", "сега", "та", "абе", "бе", "де", "слушай", "значи", "моля", "плс", "те", "ти", "се", "ми",
  "здравей", "здравеи", "здравейте", "здрасти", "здрасте", "привет", "доброутро", "мм", "ммм", "хм", "хмм", "ъъ", "ъъъ",
  "ъм", "брат", "бате", "брато", "шефе", "пич", "скъпи", "скъпа", "мила", "миличка", "приятелю", "човек", "нова",
  "новариум", "накратко", "набързо", "бързо",
  "ok", "okay", "hi", "hey", "hello", "so", "well", "and", "please", "pls", "plz", "yo", "um", "uh", "bro", "dude",
  "novarium", "nova",
  "как си", "как сте", "how are you",
];
// Words that ask, used once: „я кажи“, „дай да видим“, „искам да те питам“,
// „може ли да ми кажеш“, "I need to know".
const ASKER = [
  "(?:я )?(?:кажи|покажи|провери|виж|погледни|прочети|прегледай|напомни|обобщи|дай)(?: ми)?",
  "искам да (?:знам|видя|чуя|те питам)",
  "трябва(?: ми)? да знам",
  "интересува ме",
  "не помня",
  "забравих",
  "(?:можеш|може) ли да(?: ми)? (?:кажеш|провериш|видиш|покажеш)",
  "ще ми кажеш ли",
  "би ли(?: ми)? (?:казал|казала|проверил|проверила|показал|показала)",
  "(?:(?:дай|нека) )?да видим",
  "нека видим",
  "(?:само|просто)(?: ми)? кажи",
  "(?:can|could) you(?: please)? (?:tell me|check|show me)",
  "(?:can|could|would|will) you(?: please)?",
  "(?:tell|show) me",
  "i (?:want|need) to know",
  "i'd like to know",
  "remind me",
  "let me know",
  "do you know",
];
// Days and times of day, the day's words of work, polite words and laughs.
// „обяд“ and "lunch" only after „до“, „след“, "after" and the like: „Какво
// имам днес за обяд?“ and "what do I have today for lunch" ask about food.
const DAY_AND_TIME_WORDS = [
  "днеска", "днес", "днез", "утре", "вдругиден", "другиден", "след", "довечера", "тази", "вечер", "вечерта", "сутрин",
  "сутринта", "следобед",
  "today", "tomorrow", "tmrw", "tmr", "2moro", "2morrow", "tomorow", "tommorow", "tommorrow", "tonight", "this",
  "morning", "afternoon", "evening", "now", "the", "day", "after",
];
const POLITE_WORDS = [
  "моля", "моляя", "плс", "плиз", "плийз", "накратко", "кратко", "бързо", "набързо", "подробно", "пак", "отново",
  "още", "ок", "окей", "добре", "мерси", "мерсии", "благодаря", "предварително", "много", "ти", "те", "се", "де", "бе",
  "ей", "нали", "хаха", "хахаха", "xd", "d", "p", "lol",
  "please", "pls", "plz", "thanks", "thank", "you",
];
const TAIL_WORDS = [
  ...DAY_AND_TIME_WORDS,
  ...POLITE_WORDS,
  "преди", "около", "по", "късно", "рано", "цял", "целия", "ден", "деня", "работа", "работата", "офиса", "правене",
  "вършене", "свършване", "часове", "програма", "график", "плана", "план", "за", "през", "в", "от", "до", "между",
  "часа", "ч", "и", "а", "или", "също", "все", "като", "цяло", "общо", "изобщо", "въобще", "точно", "важно", "ве",
  "ма", "бре", "брат", "бате", "брато", "шефе", "пич", "приятелю", "мила", "миличка", "скъпа", "скъпи", "човек",
  "so", "far", "like", "look", "looks", "looking", "lookin", "going", "to", "be", "gonna", "shaping", "up", "ahead",
  "been", "and", "also", "for", "at", "work", "in", "office", "meetings", "later", "bro", "dude", "man",
  "на работа", "на работата", "да правя", "да върша", "да свърша", "края на деня",
  "до обяд", "до обед", "след обяд", "след обед", "преди обяд", "преди обед", "по обяд", "по обед", "около обяд",
  "около обед", "after lunch", "before lunch", "until lunch", "till lunch", "before noon", "after noon",
];
// What may stand next to the bare words: greetings, thanks, days, dates and
// „как си“, never the words of something else („Моят ден, накратко: работа,
// работа, работа.“).
const WEEKDAYS_AND_MONTHS = [
  "понеделник", "вторник", "сряда", "четвъртък", "петък", "събота", "неделя", "януари", "февруари", "март", "април",
  "май", "юни", "юли", "август", "септември", "октомври", "ноември", "декември", "monday", "tuesday", "wednesday",
  "thursday", "friday", "saturday", "sunday",
];
const HARMLESS_WORDS = [
  ...LEAD_WORDS,
  ...DAY_AND_TIME_WORDS,
  ...POLITE_WORDS,
  ...WEEKDAYS_AND_MONTHS,
  "за", "през", "в", "от", "до", "и", "а", "или", "също", "часа", "ч", "на", "този", "следващата", "следващия",
  "седмица", "седмицата", "уикенд", "уикенда", "ви", "ри", "ми", "on", "next", "week", "weekend",
];
// The words a following part may hold without answering a bare „Моят ден?“
// itself (P5: „Моят ден? Ами добре.“, „Моят ден? Петък!“ answer it).
const ECHO_POLITE = new Set([
  "благодаря", "мерси", "мерсии", "моля", "моляя", "плс", "плиз", "плийз", "предварително", "много", "ти", "те",
  "please", "pls", "plz", "thanks", "thank", "you", "днес", "днеска", "утре", "today", "tomorrow", "xd", "d", "p",
  "хаха", "lol",
]);

const NUMBER = "\\d{1,2}(?:ч|h|am|pm)?";
const LEAD = `(?:(?:${wordsOf(LEAD_WORDS)}|\\d{1,2}) )*`;
const TAIL = `(?: (?:${wordsOf(TAIL_WORDS)}|${NUMBER}))*`;
// Why the person asks, at the end: „че не помня“, „защото съм объркан“, „за
// да се подготвя“, "because I forgot", "I need to plan".
const REASON =
  "(?: (?:че|защото|понеже|щото|тъй като|because|cause|cuz|coz|bc)(?: \\S+)*| за да (?:(?:си|се|мога да(?: си)?) )?(?:подготвя|планирам|организирам|приготвя|знам|разпределя|подредя)(?: \\S+)*| (?:не помня|(?:съвсем |напълно )?забравих|i forgot|i need to plan|i need to know|i have to plan)(?: \\S+)*| и после ще (?:видим|мислим|решим|говорим))?";

const MY_DAY =
  "(?:(?:деня|денят) (?:ми|си)|мо(?:я|ят|йт) ден|(?:днешния|днешният|утрешния|утрешният)(?: (?:ми|си))? ден)";
// No „сега“ (P1: „Изтрих кеша. Какво имам сега?“ asks about something else).
const ONE_DAY = "(?:днеска|днес|днез|утре|вдругиден|другиден|след утре|довечера|тази вечер|тази сутрин)";
const TODAY_TIME = "(?:следобед|сутринта|вечерта|по късно(?: (?:днес|днеска))?|(?:до )?края на деня)";
const DAY_AT = `(?:(?:(?:за|през) )?${ONE_DAY}|(?:за|през) деня|(?:в|през) (?:днешния|утрешния) ден|${TODAY_TIME})`;
const DAYS = `${DAY_AT}(?: (?:и|или) ${DAY_AT})?`;
const ASK_WORD = "(?:какво|кво|к'во|каво|кфо|ко|що)";
const HOW_WORD = "(?:какво|кво|к'во|каво|кфо|ко|що|как|какъв|какув|какав)";
const BUSY = "(?:натоварен|пълен|зает|свободен|тежък|лек|спокоен|напрегнат|претоварен|празен)";
const BUSY_ME = "(?:свободен|свободна|зает|заета|натоварен|натоварена|ангажиран|ангажирана)";
const REQUEST_VERB =
  "(?:покажи|кажи|прочети|дай|провери|обобщи|прегледай|разкажи|опиши|изброй|представи|подготви|планирай|организирай|подреди|виж|отвори|погледни)";
const SUMMARY_NOUN = "(?:преглед|прегледа|прегледът|резюме|резюмето|обобщение|обобщението|брифинг|брифинга|брифингът)";
const PLAN_NOUN = "(?:план|плана|планът|програма|програмата|график|графика|графикът)";
const SUMMARY_ADJ = "(?:сутрешен|сутрешния|сутрешният|дневен|дневния|вечерен|кратък|бърз|пълен|подробен)";
const MAKE_VERB = "(?:направи|дай|покажи|изготви|състави|пусни|прати|подготви|кажи)";
// A summary of the day, or a plan for it (not „Програмата ми за утре“ or
// „графикът за днес“: a plan or a schedule for a named day stays the
// calendar's, as the tool list shows it).
const SUMMARY_OF_DAY = `${SUMMARY_NOUN} (?:(?:(?:на|за) )?${MY_DAY}|(?:на|за) (?:деня|днес|днеска|утре|вдругиден))`;
const PLAN_OF_DAY = `${PLAN_NOUN} (?:(?:(?:на|за) )?${MY_DAY}|(?:на|за) деня)`;
const EN_DAYS = `(?:today|${TOMORROW_WORDS}|tonight|this (?:morning|afternoon|evening)|later today)`;
const EN_SUMMARY = `(?:a )?(?:quick |short |full )?(?:rundown|recap|summary|overview|briefing) (?:of|for) (?:my day|${EN_DAYS})`;

const DAY_CORES = [
  // „какво ми е деня днес“, „днес как ми е денят“, „Как ще е моят ден утре?“
  `(?:${DAY_AT} )?${HOW_WORD} (?:(?:ще )?ми (?:е|ще е|ще бъде) (?:деня|денят|ден)|(?:е|ще е|ще бъде) ${MY_DAY})`,
  // „денят ми какъв е днес“, „Денят ми утре как изглежда?“
  `${MY_DAY}(?: ${DAY_AT})? ${HOW_WORD} (?:е|ще е|ще бъде|(?:ще )?изглежда)`,
  // „Днес как изглежда денят ми?“, „как ще мине денят ми днес“
  `(?:${DAY_AT} )?как (?:(?:ще )?(?:ми (?:ще )?изглежда (?:деня|денят)|изглежда ${MY_DAY})|ще (?:мине|протече) ${MY_DAY})`,
  // „обобщи ми деня“, „провери ми деня“
  "(?:покажи|обобщи|прегледай|подготви|планирай|организирай|подреди|погледни|провери|виж|прочети)(?: ми)? деня",
  `(?:${REQUEST_VERB}(?: (?:ми|ме|ни))?(?: и)?|искам(?: да (?:видя|знам|чуя|прегледам))?) (?:(?:за|на) )?${MY_DAY}`,
  "подготви ме за (?:деня|днес|днеска|утре)",
  // „моят ден — какво имам?“
  `${MY_DAY} ${ASK_WORD} (?:имам|ме чака|ме очаква|ми предстои|ми остава)`,
  // „какво трябва да свърша днес“, „какво е планирано за днес“, „какво
  // съм си планирал за днес“, „какво е на дневен ред днес“
  `${ASK_WORD}(?: още)? трябва да (?:свърша|направя|правя|върша) ${DAYS}`,
  `${ASK_WORD} (?:ми )?(?:е|съм(?: си)?|имам) (?:планирано|планирал|планирала|насрочено|запланувано|записано|предвидено|на програма|на дневен ред|по програма|по график|по план) ${DAYS}`,
  // „колко натоварен е денят ми днес“, „колко съм зает днес“, „свободен ли
  // съм днес“, „имам ли свободно време днес“, „имам ли нещо важно днес“
  `колко (?:е )?(?:натоварен|пълен|зает|свободен|тежък|напрегнат) (?:е )?${MY_DAY}`,
  `колко съм ${BUSY_ME}(?: ${DAYS})?`,
  `${BUSY_ME} ли съм ${DAYS}`,
  `имам ли (?:(?:свободно )?време|нещо(?: (?:важно|спешно|планирано|насрочено|ново))?|планове|ангажименти) (?:(?:в|през) ${MY_DAY}(?: ${DAY_AT})?|${DAYS})`,
  `${DAY_AT} имам ли нещо`,
  // „какво имам днес“, „какво още имам днес“, „кво ше имам утре“, „какво
  // имам за правене днес“; „какво ме чака днес“, „какво ми остава за днес“
  // (only with a day: „Получих призовка, какво ме чака?“ asks for advice).
  `${ASK_WORD}(?: (?:ли|още|важно|точно|друго))? (?:ще |ше )?имам(?: (?:още|важно|точно))?(?: да (?:правя|върша|свърша))?(?: по (?:програма|график|план))?(?: за (?:правене|вършене))? ${DAYS}`,
  `${ASK_WORD}(?: (?:още|точно|важно))? (?:ще |ше )?(?:ме чака|ме очаква|ми предстои|ми остава) ${DAYS}`,
  `${DAYS} ${ASK_WORD} (?:ще )?(?:имам|ме чака|ме очаква|ми предстои|ми остава)`,
  `${ASK_WORD} (?:ще|ше) правя ${DAYS}`,
  `${ASK_WORD} (?:следва|е следващото|ми е следващото) (?:в|през) ${MY_DAY}`,
  `какви (?:са )?(?:плановете ми|ми (?:са )?плановете|планове имам) ${DAYS}`,
  `какъв (?:е|ми е) (?:дневният|дневния) (?:ми )?ред(?: ${DAYS})?`,
  // „Натоварен ли е денят ми днес?“, „Денят ми утре ще бъде ли натоварен?“,
  // „денят ми днес пълен ли е“, „Денят ми е натоварен ли днес?“, „имам ли
  // пълен ден утре“ (04.12 reviews: read as telling).
  `${BUSY} ли (?:е|ще е|ще бъде) ${MY_DAY}`,
  `(?:ще )?(?:е|бъде) ли ${BUSY} ${MY_DAY}`,
  `(?:${DAY_AT} )?${MY_DAY}(?: ${DAY_AT})? (?:ще )?(?:е|бъде) ли ${BUSY}`,
  `(?:${DAY_AT} )?${MY_DAY}(?: ${DAY_AT})? ${BUSY} ли (?:е|ще е|ще бъде)`,
  `(?:${DAY_AT} )?${MY_DAY}(?: ${DAY_AT})? (?:е|ще е|ще бъде)(?: ${DAY_AT})? ${BUSY} ли`,
  `(?:ще )?имам ли ${BUSY} ден ${DAYS}`,
  `${DAY_AT} (?:ще )?имам ли ${BUSY} ден`,
  // „Направи ми преглед на деня ми“, „дай ми сутрешния брифинг“, „направи
  // ми план за деня“.
  `${MAKE_VERB}(?: ми)?(?: ${SUMMARY_ADJ})? ${SUMMARY_OF_DAY}`,
  `${MAKE_VERB}(?: ми)? (?:сутрешния|сутрешен|дневния|дневен)(?: си)? (?:брифинг|брифинга)(?: (?:за|на) (?:деня|днес|днеска))?`,
  `${MAKE_VERB}(?: ми)? ${PLAN_OF_DAY}`,
  // English.
  "(?:what's|whats|wats|what is|how's|hows|how is|what does|how does|what will|how will|what'll) my day",
  `(?:what (?:else )?(?:do i have|have i got|i have|i got)|what've i got)(?: (?:left|later|going on|on|planned|scheduled|to do|lined up|coming up))?(?: (?:for|on))? ${EN_DAYS}`,
  "(?:(?:show|tell|give|walk) me(?: (?:about|through))?|check|review|summari[sz]e|plan|go over|brief me on|prep me for|prepare me for|recap) my day",
  `do i have anything(?: (?:planned|scheduled|on|important))?(?: (?:for|on))? ${EN_DAYS}`,
  `what(?:'s|s| is) on my plate(?: (?:for )?${EN_DAYS})?`,
  `(?:am i busy|how busy am i) ${EN_DAYS}`,
  `how busy is my day(?: ${EN_DAYS})?`,
  `is my day busy ${EN_DAYS}`,
  `what(?:'s|s| is) (?:the|my) plan for ${EN_DAYS}`,
  `what are my plans for ${EN_DAYS}`,
  `what does (?:today|${TOMORROW_WORDS}|tonight) look like`,
  `what(?:'s|s| is) left(?: for)? ${EN_DAYS}`,
  `give me ${EN_SUMMARY}`,
  `brief me on ${EN_DAYS}`,
];
const DAY_QUESTION = new RegExp(`^${LEAD}(?:(?:${ASKER.join("|")}) ${LEAD})?(?:${DAY_CORES.join("|")})${TAIL}${REASON}$`, "u");
// The bare words and the plain names of a summary of the day: they ask only
// when nothing else is in the message, or when the plain-words reader read a
// request („Сутрешен преглед: моят ден“).
const WEAK_CORES = [
  MY_DAY,
  "my day",
  `${ASK_WORD}(?: още)? (?:ми предстои|ми остава)`,
  `(?:${SUMMARY_ADJ} )?(?:${SUMMARY_OF_DAY}|${PLAN_OF_DAY})`,
  `(?:сутрешен|сутрешния|дневен|дневния|вечерен) ${SUMMARY_NOUN}(?: (?:за|на) (?:деня|днес|днеска))?`,
  "(?:morning|daily) (?:briefing|brief|rundown)",
  EN_SUMMARY,
  "how busy am i",
];
const WEAK_DAY = new RegExp(`^${LEAD}(?:${WEAK_CORES.join("|")})${TAIL}$`, "u");

// The agent's own offer or step that shows the person their day, from its
// first word to its last: „Да ти покажа ли деня ти днес?“, „Да видим ли деня
// ти?“, „Искаш ли да ти кажа какъв ти е денят днес?“, „Да започнем ли деня с
// кратък преглед?“, „Следва: кратък преглед на деня ти днес.“, "Want a quick
// rundown of your day?". Its small talk („Как ти е денят?“, „Какво ти
// предстои днес?“), its offers of something else for the day („Искаш ли да
// видиш няколко идеи как да направиш деня ти по-лек?“, „Искаш ли да ти
// разкажа какво ти предстои, стъпка по стъпка?“) and its own day („Да ти
// разкажа ли за моя ден?“) offer nothing (04.12 reviews: a „да“ to them read
// the person's mail; fourth review 04.12: a „да“ to „Да проверим ли деня
// ти?“ read nothing). A week, a weekday or a date is the calendar's.
const YOUR_DAY =
  "(?:(?:деня|денят) (?:ти|си)|тво(?:я|ят|йт) ден|своя ден|(?:целия|целият|днешния|днешният|утрешния|утрешният) (?:ти|си) ден)";
const OFFER_LEAD_WORDS = [
  "предложена следваща стъпка", "следваща стъпка", "следва", "предложение", "кажи да и", "напиши да и", "ако искаш",
  "ако желаеш", "искаш ли", "желаеш ли", "би ли искал", "би ли искала", "може ли", "мога ли", "мога", "нека", "сега",
  "ще", "да", "и", "а", "ок", "добре", "хайде",
];
const OFFER_VERB =
  "(?:покажа|кажа|прочета|проверя|прегледам|обобщя|подготвя|направя|дам|изброя|разкажа|представя|опиша|показвам|казвам|проверявам|прочитам|преглеждам|обобщавам|подготвям|правя|напомня|подредя|планирам|организирам|погледна|пусна|давам|пускам)";
const YOU_VERB =
  "(?:видиш|видим|прегледаш|прегледаме|чуеш|разгледаш|разгледаме|погледнеш|погледнем|проверим|планираме|организираме|подредим|обобщим)";
const OFFER_ADVERB = "(?: (?:пак|отново|заедно|още веднъж|набързо|накратко|бързо))?";
const OFFER_ADJ =
  "(?:кратък|кратко|кратка|бърз|бързо|бърза|сутрешен|сутрешния|дневен|дневния|пълен|подробен|подробно|цял|целия)";
const OFFER_SUMMARY = `(?:${OFFER_ADJ} )?(?:${SUMMARY_NOUN}|обзор|обзора|план|плана|програмата|графика)(?: (?:на|за))? ${YOUR_DAY}`;
const OFFER_BRIEFING =
  "(?:сутрешния|сутрешен|дневния|дневен)(?: (?:ти|си))? (?:брифинг|брифинга)(?: (?:за|на) (?:деня|днес|днеска))?";
const OFFER_TARGET = [
  YOUR_DAY,
  `(?:за|на) ${YOUR_DAY}`,
  "деня",
  `(?:какво|кво)(?: още)? (?:ти предстои|те чака|те очаква|ти остава) ${DAYS}`,
  `(?:какво|кво)(?: още)? имаш ${DAYS}`,
  `как (?:ще )?(?:ти (?:ще )?изглежда (?:деня|денят)|изглежда (?:деня|денят) (?:ти|си)|изглежда ${YOUR_DAY})`,
  "(?:какъв|какво|как) (?:ти е (?:деня|денят)|е (?:деня|денят) (?:ти|си))",
  "как ще мине (?:деня|денят) (?:ти|си)",
  `какво има в ${YOUR_DAY}`,
  OFFER_SUMMARY,
  OFFER_BRIEFING,
].join("|");
const EN_OFFER_LEAD =
  "(?:(?:do you )?want me to|should i|shall i|would you like me to|i can|can i|let me|next|i could|i'll|i will|(?:do you )?want to|would you like to|wanna|shall we|should we|let's|lets)";
const EN_OFFER_VERB =
  "(?:go over|show you|show|check|review|read|summari[sz]e|walk you through|run through|look at|pull up|see|brief you on|give you|recap)";
const EN_OFFER_SUMMARY = `(?:a |the )?(?:quick |short |brief |full )?(?:rundown|summary|overview|recap|briefing) (?:of|for) (?:your day|${EN_DAYS})`;
const EN_OFFER_TARGET = `(?:your day|what you have(?: going on| on| planned)?(?: for)? ${EN_DAYS}|your (?:schedule|agenda|plan|plans) (?:for )?${EN_DAYS}|what(?:'s| is) on ${EN_DAYS}|what your day looks like|how your day looks|${EN_OFFER_SUMMARY})`;
const ENGLISH_OFFER = `(?:${EN_OFFER_LEAD} )?${EN_OFFER_VERB} ${EN_OFFER_TARGET}|(?:(?:do you )?want|would you like|how about|need)(?: me to)? ${EN_OFFER_SUMMARY}`;
const OFFER_BODIES = [
  `(?:ти )?${OFFER_VERB}(?: ли)?(?: ти)?${OFFER_ADVERB} (?:${OFFER_TARGET})`,
  `${YOU_VERB}(?: ли)?${OFFER_ADVERB} (?:${OFFER_TARGET})`,
  `(?:хвърля|хвърлим)(?: ли)?(?: (?:един|бърз))? поглед (?:на|върху) (?:${YOUR_DAY}|деня)`,
  OFFER_SUMMARY,
  OFFER_BRIEFING,
  `започнем ли (?:с ${OFFER_SUMMARY}|деня с (?:${OFFER_ADJ} )?(?:${SUMMARY_NOUN}|обзор))`,
  ENGLISH_OFFER,
];
// After the offer: the person's tail words, and the agent's own („още
// веднъж“, „заедно“, „в календара“, a weekday or a date, which the calendar
// reads).
const OFFER_TAIL_WORDS = [
  ...TAIL_WORDS.filter((word) => !word.startsWith("на ")),
  ...WEEKDAYS_AND_MONTHS,
  "веднъж", "заедно", "на", "календара", "календар", "срещите", "събитията", "on", "next", "week",
];
const OFFER_TAIL = `(?: (?:${wordsOf(OFFER_TAIL_WORDS)}|${NUMBER}))*`;
const DAY_OFFER = new RegExp(`^(?:${wordsOf(OFFER_LEAD_WORDS)} )*(?:${OFFER_BODIES.join("|")})${OFFER_TAIL}$`, "u");
// In the agent's words „Моят ден“ in quotes is the person's day by its name
// on the site („Искаш ли да ти покажа „Моят ден“?“); unquoted it is the
// agent's own (P11).
const QUOTED_MY_DAY = /[„"“«]моят ден[“"”»]/gu;

// The words of a part, in lower case and one space apart, without the
// greetings („к'во“ and "what's" stay one word), or null for a part too long
// to be a question about the day.
const MAX_PART_WORDS = 30;
function partWords(part) {
  const words = String(part).replace(DAY_GREETINGS, " ").match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) || [];
  return words.length > MAX_PART_WORDS ? null : words.join(" ");
}
// A part's words without its leading numbers („1. какво имам днес“): the key
// that finds a sentence of the message again.
function partKey(part) {
  const words = String(part).match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) || [];
  let start = 0;
  while (start < words.length && /^\d+$/u.test(words[start])) start += 1;
  return words.slice(start).join(" ");
}

// ── Whole sentences that ask nothing about the person's day ─────────────
// A text the person works on, anywhere in the message: a translation, an
// essay, a post (04.12 reviews; fourth review 04.12: „Какво имам днес? Как
// ще кажеш това на английски?“).
const TEXT_REQUEST = new RegExp(
  [
    "(?<!\\p{L})(?:преведи|преведете|translate)(?!\\p{L})",
    "(?<!\\p{L})(?:поправи|коригирай|редактирай|провери|оцени|прегледай)(?: ми)? (?:текста|есето|съчинението|правописа|грешките|поста|стихотворението|черновата|дневника)(?!\\p{L})",
    "(?<!\\p{L})proofread",
    "(?<!\\p{L})(?:correct|fix|edit|check|review|rate) (?:my|this|the) (?:text|essay|grammar|spelling|post|draft|diary|journal)(?!\\p{L})",
    "(?<!\\p{L})как (?:(?:ще|би) )?(?:кажеш|казал|се казва|се превежда|звучи|преведеш|напишеш)(?: (?:това|го|тези думи|изречението))? на \\p{L}+ски(?!\\p{L})",
  ].join("|"),
  "u",
);
// The words of a text in one sentence only (fourth review 04.12: „Какво имам
// днес? Имам среща на тема бюджет.“ read nothing).
const TEXT_TOPIC =
  /(?<!\p{L})(?:превод|translat|съчинени|есе(?:то|та)?(?!\p{L})|essay|на тема|стихотворени|poem|граматик|правопис|функцията)/u;
// A part before a colon that quotes what follows: „Приятелка ми писа:“,
// „Песента започва така:“, „Подготвям въпроси за адвоката:“ (P8).
const QUOTE_INTRO =
  /(?<!\p{L})(?:писа|пише|написа|казва|каза|пита|попита|сподели|публикува|постна|поста|пост|песента|песен|стих|текст|цитат|гласи|така|въпроси|съобщението|бележка|дневник|чернова|wrote|said|says|asked|text|quote|lyrics|song|post|message|note|diary|journal|draft)(?!\p{L})/u;
// A condition, a comparison, a role or someone else's view: „Ако ставам в 5,
// как ще изглежда денят ми?“, „Планирай ми деня, все едно съм на почивка“,
// "As a new nurse, what will my day look like?" (P7). Not „ако обичаш“,
// „за да се подготвя“, „когато имаш време“, „според календара“, "if
// possible" or "when you get a chance".
const HYPOTHETICAL = new RegExp(
  [
    "(?<!\\p{L})ако(?! (?:обичаш|обичате|може|искаш|искате|желаеш|желаете|нямаш нищо против|не те затруднява)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})(?:в случай,? че|при положение,? че|все едно|сякаш|като че ли)(?!\\p{L})",
    "(?<!\\p{L})когато(?! (?:имаш|можеш|намериш|ти е удобно)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})според(?! (?:календара|графика|програмата)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})за да(?! (?:(?:си|се|мога да(?: си)?) )?(?:подготвя|планирам|организирам|приготвя|знам|разпределя|подредя)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})if(?! (?:anything|any|so|possible|you can|you could)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})when(?! you (?:get|have|can)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})(?:as if|as though|as an?|in case|assuming|suppose|imagine|day-to-day|to you|in your opinion|do you think)(?!\\p{L})",
  ].join("|"),
  "u",
);
const ROLE_CLAUSE = /^(?:with|as) an? \p{L}/u;
// A summary of a day the person tells in another sentence: "Summarize my
// day. I had 3 meetings, then lunch." asks to summarize the story (P8).
const SUMMARY_REQUEST =
  /(?<!\p{L})(?:обобщи|прегледай|опиши|разкажи|оцени|резюме|преглед|обобщение|review|summari[sz]e|recap|rundown|summary|overview)(?!\p{L})/u;
const STORY =
  /(?<!\p{L})(?:i (?:had|was|woke|went|got|missed|spent|worked|slept|did|ate|met|came|left)|бях|станах|ходих|отидох|работих|имах|прекарах|свърших|ядох|закусих|обядвах|вечерях|спах|учих|играх|гледах|събудих)(?!\p{L})|^(?:woke|went|missed|spilled|had|got|spent|worked|slept|ate|met|came|left)(?!\p{L})/u;
// The person's own answer right after the question („Как ми е денят? Добре,
// а ти?“, „Какво имам днес? Нищо особено.“; P9), unless it asks for
// something („Добре, покажи ми и пощата.“).
const ANSWER_START =
  /^(?:добре|супер|страхотно|отлично|чудесно|прекрасно|тежък|тежко|лошо|кофти|ужасно|ужасен|нищо|нормално|горе-долу|бива|скучно|спокоен|натоварен|good|great|fine|bad|terrible|awful|nothing|so so|meh|busy|quiet|nice)(?!\p{L})/u;
const REQUEST_IN = /(?<!\p{L})(?:покажи|кажи|провери|прочети|дай|виж|отвори|show|tell|check|read|give|open)(?!\p{L})/u;
// Small talk back to the agent („А ти?“, "And you?"): the bare words next
// to it answer the agent (P5).
const SMALL_TALK = /(?:^| )(?:(?:а|ами|и) (?:ти|при теб|твоят|твоя)|(?:and|what about|how about) you)(?: |$)|^ти$/u;

// The sentences of a message, its parts between commas and colons, and a
// new question or request after „и“ or „а“ in one sentence („какво ми е деня
// днес и колко е часът“, „покажи ми деня ми и ми намери ресторант“; fourth
// review 04.12). „ел. пощата“ is one part; a dash is no end („моят ден —
// какво имам?“). Every run of spaces is one space first, so no split looks
// at a long run more than once (fourth review 04.12: 6000 spaces took
// seconds).
const SENTENCE_END = /;|(?<=[.!?…])(?<!(?<!\p{L})(?:ел|г|ч|напр|вкл|т\.е|др)\.) |\n+/u;
const CLAUSE_END = /,|(?<!\d):(?!\d)/gu;
const NEXT_WORDS_BG = [
  "какво", "кво", "к'во", "каво", "кфо", "що", "как", "какъв", "каква", "какви", "колко", "кога", "къде", "кой", "коя",
  "кое", "кои", "защо", "дали", "имам ли", "има ли", "пусни", "намери", "напомни", "покажи", "кажи", "провери",
  "прочети", "прати", "напиши", "изпрати", "добави", "запиши", "създай", "направи", "дай", "виж", "отвори", "потърси",
  "търси", "включи", "изключи", "програмата", "графика", "календара", "седмицата", "събитията", "срещите",
  "ангажиментите", "задачите", "пощата", "писмата", "имейлите", "мейлите",
];
const NEXT_WORDS_LATIN = [
  "kakvo", "kvo", "k'vo", "kavo", "kak", "kakav", "kakva", "kakvi", "kolko", "koga", "kade", "koy", "zashto", "imam li",
  "ima li", "pokazhi", "pokaji", "kazhi", "kaji", "proveri", "nameri", "napomni", "pusni",
];
const NEXT_WORDS_EN = [
  "what", "how", "when", "where", "who", "why", "is there", "are there", "can you", "play", "find", "remind", "show",
  "tell", "check", "read", "send", "write", "add", "create", "make", "give", "open", "search",
];
const NEXT_PART = new RegExp(
  ` (?=(?:(?:и|а|ами|но) (?:(?:после|след това) )?(?:ми )?${wordsOf(NEXT_WORDS_BG)}|(?:i|a|ami|no) (?:posle )?(?:mi )?${wordsOf(NEXT_WORDS_LATIN)}|(?:and|but) (?:(?:then|also) )?(?:me )?${wordsOf(NEXT_WORDS_EN)})(?![\\p{L}']))`,
  "u",
);

// A message in lower case, with one kind of apostrophe and one space for
// every run of spaces; the agent's „Моят ден“ is the person's day.
function dayText(text, mode) {
  const value = String(text || "")
    .toLowerCase()
    .replace(/[’`ʼ‘]/gu, "'")
    .replace(/[^\S\n]+/gu, " ");
  return mode === "offer" ? value.replace(QUOTED_MY_DAY, "деня ти") : value;
}

function daySentences(text) {
  return text
    .split(SENTENCE_END)
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .map((raw) => {
      const clauses = [];
      let start = 0;
      const add = (piece, colon) => {
        const parts = piece.split(NEXT_PART).map((part) => part.trim());
        parts.forEach((part, index) => {
          if (part) clauses.push({ raw: part, key: partKey(part), colon: colon && index === parts.length - 1 });
        });
      };
      for (const match of raw.matchAll(CLAUSE_END)) {
        add(raw.slice(start, match.index), match[0] === ":");
        start = match.index + match[0].length;
      }
      add(raw.slice(start), false);
      return { raw, question: /\?[!.…]*$/u.test(raw), clauses };
    });
}

// A text as it reads in Cyrillic too: „kakvo mi e denya dnes“, and with the
// usual chat spellings („denia“, „pokaji“, „4aka“; fourth review 04.12).
function textForms(raw) {
  if (!/[a-z]/u.test(raw)) return [raw];
  const loose = raw
    .replace(/j(?![au])/gu, "zh")
    .replace(/ia/gu, "ya")
    .replace(/iu/gu, "yu")
    .replace(/(?<!\d)4(?=[a-z])|(?<=[a-z])4(?!\d)/gu, "ch")
    .replace(/(?<!\d)6(?=[a-z])|(?<=[a-z])6(?!\d)/gu, "sh");
  const forms = [raw, latinToCyrillic(raw).trim()];
  if (loose !== raw) forms.push(latinToCyrillic(loose).trim());
  return forms;
}

// A part's forms without the person's own choices („без поща“, „пощата
// после“, „само срещите“): those name no other thing.
function clauseForms(part) {
  part.forms ??= textForms(part.raw).map((form) => withoutOwnChoices(form));
  return part.forms;
}

// A day before today („моят ден вчера“), a week, a weekday, a date or a
// holiday is a calendar question, not one day („what's my day like on dec
// 5“, „след 3 дни“; fourth review 04.12).
const PAST_DAY = /(?<!\p{L})(?:вчера|завчера|онзи\s+ден|yesterday)(?!\p{L})/u;
const WHOLE_WEEK =
  /(?:седмица|уикенд|понеделник|вторник|сряда|четвъртък|петък|събота|неделя|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/u;
const A_DATE =
  /(?:(?<!\d)\d{1,2}\s*[./-]\s*\d{1,2}(?!\d)|(?<!\d)\d{1,2}(?:-?(?:ви|ри|ти|ми))?\s+(?:януари|февруари|март|април|май|юни|юли|август|септември|октомври|ноември|декември|january|february|march|april|may|june|july|august|september|october|november|december)|(?<!\p{L})на\s+\d{1,2}(?!\d))/u;
const EN_DATE = new RegExp(
  `(?<!\\p{L})(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)|\\d{1,2}(?:st|nd|rd|th)(?!\\p{L})|in\\s+(?:\\d{1,2}|two|three|four|five|six|seven|a\\s+few|few|several)\\s+days|christmas|xmas|new\\s+year(?:'s)?(?:\\s+(?:eve|day))?|easter|thanksgiving|halloween|birthday|the\\s+day\\s+after(?!\\s+${TOMORROW_WORDS}))(?!\\p{L})`,
  "u",
);
const BG_OTHER_DAY =
  /(?<!\p{L})(?:след\s+(?:\d{1,2}|два|три|четири|пет|шест|седем|няколко)\s+дни|коледа|бъдни\s+вечер|нова\s+година|великден|рождения(?:\s+(?:ми|си))?\s+ден|имения(?:\s+(?:ми|си))?\s+ден|никулден|гергьовден)(?!\p{L})/u;
const calendarDays = (form) =>
  WHOLE_WEEK.test(form) || A_DATE.test(form) || PAST_DAY.test(form) || EN_DATE.test(form) || BG_OTHER_DAY.test(form);

// More days after the asked part, past a comma or a full stop: „какво имам
// днес, утре и вдругиден“, „какво ми е деня днес? а утре?“, „какво имам днес
// и какво утре“ (Codex review 04.12; fourth review 04.12). Only day words,
// „и“, „а“, „или“, „какво“, „за“.
const DAY_TAIL_WORDS = new Set([
  "и", "а", "или", "също", "днес", "днеска", "утре", "вдругиден", "другиден", "след", "сутринта", "следобед",
  "вечерта", "какво", "кво", "ами", "за", "and", "or", "also", "what", "about", "how", "today", "tomorrow", "tmrw",
  "tmr", "2moro", "2morrow", "tomorow", "tommorow", "tommorrow", "tonight", "the", "day", "after",
]);
const DAY_TAIL_TIME = new RegExp(`(?<![\\p{L}\\p{N}])(?:днес|утре|вдругиден|другиден|today|${TOMORROW_WORDS}|tonight)`, "u");
function dayTail(part) {
  for (const form of textForms(part.raw)) {
    const words = form.match(/[\p{L}\p{N}]+/gu) || [];
    if (words.length <= 8 && words.every((word) => DAY_TAIL_WORDS.has(word)) && DAY_TAIL_TIME.test(form)) return form;
  }
  return "";
}

// Whether a part asks about the day, and how: "strong" for one of the usual
// questions, "weak" for the bare words. `offer`: the agent's own offer or
// step, whose „ти“ is the person; it offers the day only with its own verbs.
// `asked`: the plain-words reader read a request for the calendar, so the
// day words need no question („Моят ден 🙂“, „Сутрешен преглед: моят ден“).
// Otherwise the bare words ask only in a message with nothing else (`bare`).
function asksAboutDay(form, mode, bare) {
  const words = partWords(form);
  if (!words) return false;
  if (mode === "offer") return DAY_OFFER.test(words) ? "strong" : false;
  if (DAY_QUESTION.test(words)) return "strong";
  if (mode === "asked") {
    return WEAK_DAY.test(words) || ENGLISH_DAY_WORDS.test(form) || mentionsDay(form, DAY_WORDS_ALL) ? "weak" : false;
  }
  return WEAK_DAY.test(words) && bare() ? "weak" : false;
}

// A bare „Моят ден?“ that the next part answers („Моят ден? Ужасен.“,
// „Денят ми? Ок.“, "My day? So so."; P5) asks nothing.
function isEcho(flat, index) {
  const part = flat[index];
  if (!part.last || !part.sentence.question) return false;
  for (let next = index + 1; next < flat.length; next += 1) {
    const words = partWords(flat[next].raw);
    if (words === "") continue;
    return words === null || words.split(" ").some((word) => !ECHO_POLITE.has(word));
  }
  return false;
}

// A question the person answers in the next sentence (P9).
function isSelfAnswered(flat, index, sentences) {
  const part = flat[index];
  if (!part.last || !part.sentence.question) return false;
  const next = sentences[part.sentence.index + 1];
  return Boolean(next) && textForms(next.raw).some((form) => ANSWER_START.test(form) && !REQUEST_IN.test(form));
}

// Whether the whole message is the bare day words with only greetings,
// thanks, days and other questions about the day next to them („Добро утро!
// Моят ден днес“): „Моят ден? Ужасен.“, „Денят ми, честно казано, беше
// ужасен.“, „Моят ден? Добре, мерси. А ти?“ or an essay titled „Моят ден“
// ask nothing (04.12 reviews).
function onlyDayWords(flat) {
  let bare = false;
  for (let index = 0; index < flat.length; index += 1) {
    let fits = false;
    for (const form of clauseForms(flat[index])) {
      const words = partWords(form);
      if (words === null || SMALL_TALK.test(words)) return false;
      if (!words) {
        fits = true;
        break;
      }
      if (WEAK_DAY.test(words)) {
        if (!isEcho(flat, index)) bare = true;
        fits = true;
        break;
      }
      if (HARMLESS_PART.test(words) || DAY_QUESTION.test(words)) {
        fits = true;
        break;
      }
    }
    if (!fits) return false;
  }
  return bare;
}
const HARMLESS_PART = new RegExp(
  `^(?:${wordsOf(HARMLESS_WORDS)}|\\d{1,4})(?: (?:${wordsOf(HARMLESS_WORDS)}|\\d{1,4}))*$`,
  "u",
);

// The whole message read once for every sentence the tool detector asks
// about (the 04.12 reviews timed long messages): the parts that ask about the
// person's own day (`days`, the forms of each by the key of its part), and
// the parts that name a week, a weekday, a date or a past day (`otherDays`),
// and among them the ones asked like the day (`calendar`: „Да ти покажа ли
// деня ти в петък?“). One cache for each way of reading, keyed by the message
// itself: a key joined from the two would copy a long message on every
// look-up.
const DAY_READS = new Map();
function analyzeDay(whole, mode) {
  const source = typeof whole === "string" ? whole : "";
  let reads = DAY_READS.get(mode);
  if (!reads) DAY_READS.set(mode, (reads = new Map()));
  const cached = reads.get(source);
  if (cached) return cached;
  const read = readDay(source, mode);
  if (reads.size >= 8) reads.delete(reads.keys().next().value);
  reads.set(source, read);
  return read;
}

// A part that asks about the day, by its key; one form of it once.
function addDay(read, key, form) {
  const forms = read.days.get(key);
  if (forms) forms.add(form);
  else read.days.set(key, new Set([form]));
}

function readDay(source, mode) {
  const read = { days: new Map(), otherDays: new Set(), calendar: new Set() };
  const text = dayText(source, mode);
  if (!text.trim()) return read;
  if (mode !== "offer" && textForms(text).some((form) => TEXT_REQUEST.test(form))) return read;
  const sentences = daySentences(text);
  const flat = [];
  let quoted = false;
  let stories = 0;
  for (const [index, sentence] of sentences.entries()) {
    sentence.index = index;
    sentence.forms = textForms(sentence.raw);
    sentence.story = sentence.forms.some((form) => STORY.test(form));
    if (sentence.story) stories += 1;
    sentence.clauses.forEach((clause, position) => {
      clause.sentence = sentence;
      clause.last = position === sentence.clauses.length - 1;
      clause.quoted = quoted;
      if (clause.colon && !quoted && textForms(clause.raw).some((form) => QUOTE_INTRO.test(form))) quoted = true;
      flat.push(clause);
    });
  }
  for (const sentence of sentences) {
    sentence.vetoed =
      sentence.forms.some((form) => HYPOTHETICAL.test(form) || TEXT_TOPIC.test(form)) ||
      sentence.clauses.some((clause) => ROLE_CLAUSE.test(clause.raw)) ||
      (mode !== "offer" &&
        stories - (sentence.story ? 1 : 0) > 0 &&
        sentence.forms.some((form) => SUMMARY_REQUEST.test(form)));
  }
  let bareRead;
  const bare = () => (bareRead ??= onlyDayWords(flat));
  const open = (part) => !part.quoted && !part.sentence.vetoed;
  for (let index = 0; index < flat.length; index += 1) {
    const part = flat[index];
    if (!open(part)) continue;
    const forms = clauseForms(part);
    if (forms.some((form) => OTHER_OWN_THINGS.test(form))) continue;
    let how = false;
    const day = forms.find((form) => (how = asksAboutDay(form, mode, bare)));
    if (!day) {
      if (forms.some(calendarDays)) read.otherDays.add(part.key);
      continue;
    }
    if (calendarDays(day)) {
      read.otherDays.add(part.key);
      read.calendar.add(part.key);
      continue;
    }
    if (mode !== "offer" && ((how === "weak" && isEcho(flat, index)) || isSelfAnswered(flat, index, sentences))) continue;
    addDay(read, part.key, day);
    for (let next = index + 1; next < flat.length && open(flat[next]); next += 1) {
      const tail = dayTail(flat[next]);
      if (!tail) break;
      addDay(read, flat[next].key, tail);
      index = next;
    }
  }
  return read;
}

// The keys of the parts of one sentence of the message (the tool detector
// asks about one sentence at a time).
function partKeys(message, mode) {
  return new Set(daySentences(dayText(message, mode)).flatMap((sentence) => sentence.clauses.map((part) => part.key)));
}

// The parts of the message that ask about the person's own day, as they
// read in Cyrillic, joined (`day`, or ""), whether another part names a
// week, a weekday, a date or a past day (`otherDays`: „Какво имам днес, а в
// петък?“), and whether a part asks like the day for such a day (`calendar`).
// Latin letters are read as Bulgarian too („kakvo mi e denya dnes“). Every
// such part counts: „какво имам днес. какво имам утре“ asks for both days.
// `whole` is the whole message when `message` is one of its sentences (the
// tool detector reads one sentence at a time): the bare words, the texts,
// conditions and quotes are judged on all of it, and the person's answer in
// the next sentence too.
function dayParts(message, { offer = false, asked = false, whole = message } = {}) {
  const mode = offer ? "offer" : asked ? "asked" : "detector";
  const read = analyzeDay(typeof whole === "string" ? whole : String(message || ""), mode);
  if (!read.days.size && !read.otherDays.size) return { day: "", otherDays: false, calendar: false };
  const keys = message === whole ? [...read.days.keys(), ...read.otherDays] : partKeys(message, mode);
  const forms = new Set();
  let otherDays = false;
  let calendar = false;
  for (const key of keys) {
    for (const form of read.days.get(key) || []) forms.add(form);
    otherDays ||= read.otherDays.has(key);
    calendar ||= read.calendar.has(key);
  }
  return { day: [...forms].join(" "), otherDays, calendar };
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
const DAY_AFTER_TOMORROW = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:вдругиден|другиден|след\\s+утре|day\\s+after\\s+${TOMORROW_WORDS})`,
  "gu",
);
const TOMORROW_DAY = new RegExp(`(?<![\\p{L}\\p{N}])(?:утре|${TOMORROW_WORDS})`, "u");
function dayShifts(part) {
  const shifts = new Set();
  // Whole words from their start: „Сутрешен преглед“ is no „утре“, while
  // „утрешния ден“ and „днеска“ are.
  const rest = part.replace(DAY_AFTER_TOMORROW, () => {
    shifts.add(2);
    return " ";
  });
  if (TOMORROW_DAY.test(rest)) shifts.add(1);
  if (/(?<!\p{L})(?:днес|днез|today|tonight)/u.test(rest) || !shifts.size) shifts.add(0);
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

// The word lists of the questions, for the test that each is read in one
// pass.
export const DAY_WORD_LISTS = Object.freeze({
  lead: LEAD_WORDS,
  tail: TAIL_WORDS,
  harmless: HARMLESS_WORDS,
  offerLead: OFFER_LEAD_WORDS,
  offerTail: OFFER_TAIL_WORDS,
});

// `day`: false reads only the calendar's own words, not the day words (a
// question about the tools, „Кои инструменти можеш да ползваш за моя ден?“).
// `offer`: the agent's own words, whose „ти“ is the person („Да проверя ли
// програмата ти за утре?“). `whole`: see dayParts.
export function isCalendarReadRequest(message, { offer = false, day = true, whole = message } = {}) {
  const text = typeof message === "string" ? message.toLowerCase() : "";
  if (isCalendarWriteRequest(message)) return false;
  if (
    /(?:календар|събития|ангажимент|срещи|програмата ми)/u.test(text) ||
    /\bmy\s+(?:google\s+)?(?:calendar|events|meetings|schedule|agenda)\b/u.test(text) ||
    (offer &&
      (/(?:програмата|графика)\s+(?:ти|си)(?!\p{L})/u.test(text) ||
        /\byour\s+(?:google\s+)?(?:calendar|events|meetings|schedule|agenda)\b/u.test(text)))
  ) {
    return true;
  }
  if (!day) return false;
  const parts = dayParts(message, { offer, whole });
  if (parts.day || parts.calendar) return true;
  // A week, a weekday, a date or a past day of the person's own: the
  // calendar („какво имам в петък“, "What do I have this week?", „моят ден
  // вчера“, "what's my day like on dec 5").
  return (
    calendarDays(text) &&
    (mentionsDay(text, DAY_WORDS_ALL) || ENGLISH_DAY_WORDS.test(text)) &&
    !OTHER_OWN_THINGS.test(text) &&
    !TEXT_REQUEST.test(text)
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
