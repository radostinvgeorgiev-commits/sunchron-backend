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
import { asksForOwnMail, latinToCyrillic, withoutOwnChoices } from "./plainIntentService.js";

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
  "новариум", "накратко", "набързо", "бързо", "бро", "братле", "братко", "братче", "пиче", "друже", "маце", "любов",
  "ох", "ах", "еми", "здр", "чакай", "хелоу", "хай", "лол", "хаха", "хахах", "хах", "хехе", "ахаха", "тенкс",
  "novariumai", "новариумаи",
  "ok", "okay", "hi", "hey", "hello", "so", "well", "and", "please", "pls", "plz", "yo", "um", "uh", "bro", "dude",
  "novarium", "nova", "lol",
  "как си", "как сте", "how are you", "мой човек",
];
// Words that ask, used once: „я кажи“, „дай да видим“, „искам да те питам“,
// „може ли да ми кажеш“, "I need to know".
const ASKER = [
  "(?:я )?(?:кажи|покажи|провери|виж|погледни|прочети|прегледай|напомни|обобщи|дай|изреди|изброй|разкажи|напиши|обясни|сподели)(?: ми)?",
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
  "check",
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
  "ей", "нали", "хаха", "хахаха", "хахах", "хах", "хехе", "ахаха", "лол", "хд", "тенкс", "xd", "d", "p", "lol",
  "please", "pls", "plz", "thanks", "thank", "you",
];
const TAIL_WORDS = [
  ...DAY_AND_TIME_WORDS,
  ...POLITE_WORDS,
  "преди", "около", "по", "късно", "рано", "цял", "целия", "ден", "деня", "работа", "работата", "офиса", "правене",
  "вършене", "свършване", "часове", "програма", "график", "плана", "план", "за", "през", "в", "от", "до", "между",
  "часа", "ч", "и", "а", "или", "също", "все", "като", "цяло", "общо", "изобщо", "въобще", "точно", "важно", "ве",
  "ма", "бре", "брат", "бате", "брато", "шефе", "пич", "приятелю", "мила", "миличка", "скъпа", "скъпи", "човек",
  "бро", "братле", "братко", "братче", "пиче", "друже", "маце", "любов",
  "училище", "училището", "университета", "университет", "универа", "лекции", "лекциите", "към", "нататък",
  "половина", "принцип",
  "so", "far", "like", "look", "looks", "looking", "lookin", "going", "to", "be", "gonna", "shaping", "up", "ahead",
  "been", "and", "also", "for", "at", "work", "in", "office", "meetings", "later", "bro", "dude", "man", "school",
  "uni", "around", "noon", "from", "on",
  "на работа", "на работата", "да правя", "да върша", "да свърша", "края на деня", "мой човек",
  "до обяд", "до обед", "след обяд", "след обед", "преди обяд", "преди обед", "по обяд", "по обед", "около обяд",
  "около обед", "от обяд", "от обед", "after lunch", "before lunch", "until lunch", "till lunch", "before noon",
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
  "седмица", "седмицата", "уикенд", "уикенда", "ви", "ри", "ми", "после", "след това", "само", "просто", "вече", "on",
  "next", "week", "weekend", "already",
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
// Why the person asks, at the end, in one of the usual ways: „че не помня“,
// „защото съм объркан“, „за да се подготвя“, „за да не пропусна нещо“,
// "because I forgot", "so I can plan". Any other reason may name another day
// or another thing („Какво имам утре, защото днес бях много зает“; fifth
// review 04.12: today and today's mail were read too): the question then
// reads only the events of the days it names itself (DAY_HEAD).
const PURPOSE_VERB =
  "(?:подготвя|подготвиш|планирам|планираш|организирам|организираш|приготвя|приготвиш|знам|знаеш|разпределя|разпределиш|подредя|подредиш|преценя|прецениш|видиш|видя)";
// Polite words with „ако“ or "if" (not a condition): „ако можеш“, „ако
// не е проблем“, "if you don't mind" (fifth review 04.12).
const POLITE_IF =
  "(?:обичаш|обичате|може|можеш|можете|искаш|искате|желаеш|желаете|нямаш нищо против|не те затруднява|не е проблем|не ти е трудно|не те притеснявам|е възможно|ти е удобно|имаш (?:време|минутка|възможност)|имам нещо|изобщо имам)";
const POLITE_IF_EN =
  "(?:anything|any|so|possible|you can|you could|you don't mind|you do not mind|that's ok|that's okay|it's ok|it's okay|you have (?:time|a minute)|(?:i|you) have (?:anything|something|any)|(?:i've|you've) got anything|(?:i'm|you're|i am|you are) (?:free|busy|available))";
const REASON_BODY = [
  "(?:че|защото|понеже|щото|тъй като) (?:не помня|забравих|съм забравил|съм забравила|не знам|не съм сигурен|не съм сигурна|нямам представа|съм объркан|съм объркана|искам да (?:изляза|планирам|се подготвя|се организирам|знам)|трябва да (?:планирам|се подготвя|се организирам|знам|изляза))",
  `(?:за|че) да (?:(?:си|се|мога да(?: си| се)?|можеш да(?: си| се)?) )?${PURPOSE_VERB}(?: (?:деня|времето|кога да изляза|кога си свободен|кога си свободна|по лесно|по добре|спокойно|навреме|(?:какво|кво) (?:ме|те) (?:чака|очаква)|(?:какво|кво) (?:ми|ти) предстои))?`,
  "(?:за|че) да не (?:пропусна|пропуснеш|забравя|забравиш|закъснея|закъснееш)(?: (?:нещо|нищо))?",
  "(?:не помня|(?:съвсем |напълно )?забравих|i forgot|i need to plan|i need to know|i have to plan)",
  "(?:because|cause|cuz|coz|bc) (?:i forgot|i don't remember|i'm not sure|i need to plan|i want to plan)",
  "so (?:that )?i can (?:plan|prepare|get ready|organi[sz]e)(?: my day)?",
  "и после ще (?:видим|мислим|решим|говорим)",
].join("|");
// A polite word at the end, with no comma: "What do I have today if that's
// ok", „Какво имам днес ако може“ (fifth review 04.12).
const POLITE_BODY = [
  `ако (?:${POLITE_IF}|изобщо имам нещо|имам нещо(?: важно)?)`,
  `if ${POLITE_IF_EN}`,
  "когато (?:имаш|можеш|намериш)(?: време| минутка)?",
].join("|");
const REASON = `(?: (?:${REASON_BODY}|${POLITE_BODY}))?`;

// „Деня си“ is the day of the clause's subject: after a request to the avatar
// („Разкажи ми за деня си“) or in a saying („Организирай деня си…“) it is
// not the person's (fifth review 04.12: those read the whole day and today's
// mail). Only the person's own „искам да видя деня си“ is.
const MY_DAY =
  "(?:(?:деня|денят) ми|мо(?:я|ят|йт) ден|(?:днешния|днешният|утрешния|утрешният)(?: ми)? ден)";
// No „сега“ (P1: „Изтрих кеша. Какво имам сега?“ asks about something else).
const ONE_DAY = "(?:днеска|днес|днез|утре|вдругиден|другиден|след утре|довечера|тази вечер|тази сутрин)";
const TODAY_TIME = "(?:следобед|сутринта|вечерта|по късно(?: (?:днес|днеска))?|(?:до )?края на деня)";
// „утре сутринта“, „утре в 10“, „днес след обяд“ (fifth review 04.12).
const DAY_CLOCK = "(?:(?:в|след|до|около|преди|към) \\d{1,2}(?: \\d{2})?(?: (?:ч|часа))?|(?:след|до|преди|по|около|към) (?:обяд|обед))";
const DAY_AT = `(?:(?:(?:за|през) )?${ONE_DAY}(?: (?:${TODAY_TIME}|${DAY_CLOCK}))?|(?:за|през) деня|(?:в|през) (?:днешния|утрешния) ден|${TODAY_TIME})`;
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
  // The person's own „си“: „искам да видя деня си“, „помогни ми да си
  // планирам деня“.
  "(?:искам|трябва|бих искал|бих искала|ще ми се) да (?:видя|знам|чуя|прегледам|планирам|организирам|подредя) (?:(?:за|на) )?(?:деня|денят) си",
  `помогни ми да (?:си )?(?:планирам|организирам|подредя|разпределя) (?:деня(?: си)?|${MY_DAY})`,
  // „Искам план за деня“, „Трябва ми преглед на деня“, „Направи ми план за
  // утре“.
  `(?:искам|трябва ми)(?: (?:един|кратък|бърз))? (?:${SUMMARY_NOUN}|план|плана) (?:на|за) (?:деня|днес|днеска|утре)`,
  "(?:направи|състави|изготви|подготви)(?: ми)? (?:план|плана) (?:за|на) (?:днес|днеска|утре|вдругиден)",
  "подготви ме за (?:деня|днес|днеска|утре)",
  // „моят ден — какво имам?“
  `${MY_DAY} ${ASK_WORD} (?:имам|ме чака|ме очаква|ми предстои|ми остава)`,
  // „какво трябва да свърша днес“, „какво е планирано за днес“, „какво
  // съм си планирал за днес“, „какво е на дневен ред днес“
  `${ASK_WORD}(?: още)? трябва да (?:свърша|направя|правя|върша) ${DAYS}`,
  `${ASK_WORD} (?:ми )?(?:е|съм(?: си)?|имам) (?:планирано|планирал|планирала|запланувал|запланувала|записал|записала|насрочил|насрочила|предвидил|предвидила|насрочено|запланувано|записано|предвидено|на програма|на дневен ред|по програма|по график|по план) ${DAYS}`,
  // „колко натоварен е денят ми днес“, „колко съм зает днес“, „свободен ли
  // съм днес“, „имам ли свободно време днес“, „имам ли нещо важно днес“
  `колко (?:е )?(?:натоварен|пълен|зает|свободен|тежък|напрегнат) (?:е )?${MY_DAY}`,
  `колко съм ${BUSY_ME}(?: ${DAYS})?`,
  `${BUSY_ME} ли съм ${DAYS}`,
  `${DAYS} ${BUSY_ME} ли съм`,
  `имам ли (?:(?:свободно )?време|нещо(?: (?:важно|спешно|планирано|насрочено|ново))?|планове|ангажименти) (?:(?:в|през) ${MY_DAY}(?: ${DAY_AT})?|${DAYS})`,
  `${DAYS} (?:ще )?имам ли (?:(?:свободно )?време|нещо(?: (?:важно|спешно|планирано|насрочено|ново))?|планове|ангажименти)`,
  // „Провери дали имам нещо днес“, „Кажи ми, ако имам нещо важно днес“,
  // „дали съм свободен утре“; „Има ли нещо за днес?“, „Нещо важно днес?“
  `(?:дали|ако) (?:имам (?:нещо(?: (?:важно|спешно|планирано|насрочено|ново))?|(?:свободно )?време|ангажименти|планове)|съм ${BUSY_ME}) ${DAYS}`,
  `има ли нещо(?: (?:за мен|важно|спешно|ново|планирано))? ${DAYS}`,
  `нещо (?:важно|спешно|ново) ${DAYS}`,
  // „какво имам днес“, „какво още имам днес“, „кво ше имам утре“, „какво
  // имам за правене днес“; „какво ме чака днес“, „какво ми остава за днес“
  // (only with a day: „Получих призовка, какво ме чака?“ asks for advice).
  `${ASK_WORD}(?: (?:ли|още|важно|точно|друго))? (?:ще |ше )?имам(?: (?:още|важно|точно))?(?: да (?:правя|върша|свърша))?(?: по (?:програма|график|план))?(?: за (?:правене|вършене))? ${DAYS}`,
  `${ASK_WORD}(?: (?:още|точно|важно))? (?:ще |ше )?(?:ме чака|ме очаква|ми предстои|ми остава) ${DAYS}`,
  `${DAYS} ${ASK_WORD} (?:ще )?(?:имам|ме чака|ме очаква|ми предстои|ми остава)`,
  `${ASK_WORD} (?:(?:ще|ше) )?правя ${DAYS}`,
  `${DAYS} ${ASK_WORD} (?:(?:ще|ше) )?правя`,
  `${ASK_WORD} (?:следва|е следващото|ми е следващото) (?:в|през) ${MY_DAY}`,
  `${ASK_WORD} следва ${DAYS}`,
  `${ASK_WORD} има за мен ${DAYS}`,
  // „Какъв ден ме чака днес?“, „Как ще ми мине денят днес?“
  `какъв ден (?:ме чака|ме очаква|ми предстои|имам) ${DAYS}`,
  "как ще ми (?:мине|протече) (?:деня|денят)",
  `какви (?:са )?(?:плановете ми|ми (?:са )?плановете|планове имам) ${DAYS}`,
  `какъв (?:е|ми е) (?:дневният|дневния) (?:ми )?ред(?: ${DAYS})?`,
  // „Натоварен ли е денят ми днес?“, „Денят ми утре ще бъде ли натоварен?“,
  // „денят ми днес пълен ли е“, „Денят ми е натоварен ли днес?“, „имам ли
  // пълен ден утре“ (04.12 reviews: read as telling).
  `${BUSY} ли (?:е|ще е|ще бъде) ${MY_DAY}`,
  `${BUSY} ли ми (?:е|ще е|ще бъде) (?:деня|денят)`,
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
  "(?:(?:show|tell|give|walk) me(?: (?:about|through))?|check|review|summari[sz]e|plan|go over|go through|run through|brief me on|prep me for|prepare me for|recap) my day",
  `do i have anything(?: (?:planned|scheduled|on|important))?(?: (?:for|on))? ${EN_DAYS}`,
  `what(?:'s|s| is) on my plate(?: (?:for )?${EN_DAYS})?`,
  `(?:am i (?:busy|free|available)|how busy am i) ${EN_DAYS}`,
  `how (?:busy|packed|full) is my day(?: ${EN_DAYS})?`,
  `is my day busy ${EN_DAYS}`,
  `what(?:'s|s| is) (?:the|my) plan(?: for)? ${EN_DAYS}`,
  `what are my plans for ${EN_DAYS}`,
  `what does (?:today|${TOMORROW_WORDS}|tonight) look like`,
  `what(?:'s|s| is) left(?: for)? ${EN_DAYS}`,
  `give me ${EN_SUMMARY}`,
  `brief me on ${EN_DAYS}`,
  // "What's on today?", "Am I free this afternoon?", "How's tomorrow
  // looking?", "Let me know if I have anything today" (fifth review 04.12).
  `what(?:'s|s| is) on(?: for)? ${EN_DAYS}`,
  `anything on ${EN_DAYS}`,
  `what am i doing ${EN_DAYS}`,
  `how(?:'s|s| is) ${EN_DAYS} looking`,
  `how does ${EN_DAYS} look`,
  "what does my (?:morning|afternoon|evening) look like",
  `do i have (?:any )?plans ${EN_DAYS}`,
  `what do i (?:need|have) to do ${EN_DAYS}`,
  `what(?:'s|s| is) coming up ${EN_DAYS}`,
  `show me ${EN_DAYS}`,
  `(?:if|whether) (?:i have|i've got|i got) anything(?: (?:planned|scheduled|on|important))?(?: (?:for|on))? ${EN_DAYS}`,
  `(?:if|whether) (?:i'm|i am) (?:free|busy|available) ${EN_DAYS}`,
];
// V8 stops optimizing a pattern longer than 20 KB, and a test of it then
// takes about 40 times longer (fifth review 04.12, cost: all the usual
// questions in one pattern made a long message of short lines take 80 ms).
// Long lists of alternatives are tested in groups, in their order, each
// group well under that size.
const PATTERN_ROOM = 16000;
function patternGroups(head, alternatives, tail, flags = "u") {
  const room = PATTERN_ROOM - head.length - tail.length;
  const groups = [];
  let group = [];
  let size = 0;
  for (const alternative of alternatives) {
    if (group.length && size + alternative.length + 1 > room) {
      groups.push(group);
      group = [];
      size = 0;
    }
    group.push(alternative);
    size += alternative.length + 1;
  }
  if (group.length) groups.push(group);
  const patterns = groups.map((each) => new RegExp(`${head}(?:${each.join("|")})${tail}`, flags));
  return {
    patterns,
    test: (text) => patterns.some((pattern) => pattern.test(text)),
    exec(text) {
      for (const pattern of patterns) {
        const found = pattern.exec(text);
        if (found) return found;
      }
      return null;
    },
  };
}
const DAY_FRAME = `^${LEAD}(?:(?:${ASKER.join("|")}) ${LEAD})?`;
const DAY_QUESTION = patternGroups(DAY_FRAME, DAY_CORES, `${TAIL}${REASON}$`);
// One of the usual questions followed by where, with whom or about what
// („Какво имам утре в университета / с Иван / по физика?“, "What do I have
// today with John?") or by why („Какво имам утре защото днес бях много
// зает“): it asks for the days it names itself, and only their events are
// read (fifth review 04.12). Any other words after it ask something else:
// "What's my day rate?", „Какво имам днес да облека?“, „Какво имам днес за
// обяд?“, and so does a thing in place of a place („Какво имам днес в
// хладилника?“, „… в сметката?“). „Планирай деня си“ is the avatar's own
// day.
const DAY_HEAD = patternGroups(DAY_FRAME, DAY_CORES, `${TAIL}(?= |$)(?! си(?: |$))`);
const LOOSE_PLACE = new Set(["в", "във", "на", "с", "със", "при", "по", "у", "at", "in", "with", "near"]);
const LOOSE_OWNER = new Set(["моя", "моят", "моите", "ми", "си", "този", "тази", "това", "тоя", "my", "the", "a", "an"]);
const LOOSE_THING =
  /^(?:хладилни|фризер|шкаф|гардероб|килер|мазе|джоб|портфейл|портмоне|чант|раниц|сметк|касичк|кошниц|количк|fridge|freezer|wallet|purse|pocket|bag|backpack|account|cart|basket|closet|wardrobe|pantry)/u;
const LOOSE_REASON = new Set(["че", "защото", "понеже", "щото", "тъй", "because", "cause", "cuz", "coz", "bc"]);
// Only a question about what the person has or does takes a place, a person
// or a subject („Какво имам утре в болницата?“, "What do I have today with
// John?"); what awaits them there, a plan for a day somewhere or how a day
// looks there is not a question to their calendar („Какво ме чака днес в
// болницата?“, „Планирай ми деня в Париж.“, „Как ще изглежда денят ми в
// новата работа?“), and neither is an event in place of the place („Какво
// ми предстои утре на интервюто?“; fifth review 04.12).
const SCHEDULE_HEAD = /(?<!\p{L})(?:имам|ми предстои|съм|правя|have|got|am i|doing)(?!\p{L})/u;
const LOOSE_EVENT =
  /^(?:изпит|интервю|събеседван|операци|сватб|погребени|концерт|мача|мачът|тренировк|урок|лекцият|срещат|парти|exam|interview|wedding|surgery|party|match|lesson|lecture|class|meeting)/u;
function looseHead(words, head) {
  const all = words.split(" ");
  const size = head[0].split(" ").length;
  if (LOOSE_REASON.has(all[size])) {
    // „Какво имам днес че не мога да се събудя“ asks what is wrong with the
    // person (WHAT_IS_WRONG).
    return all[size] === "че" && todayOnly(head[0]) && WHAT_IS_WRONG.test(all.slice(size).join(" ")) ? null : head[0];
  }
  for (let at = Math.max(0, size - 2); at <= size && at < all.length; at += 1) {
    if (!LOOSE_PLACE.has(all[at])) continue;
    if (!SCHEDULE_HEAD.test(head[0])) return null;
    let noun = at + 1;
    while (LOOSE_OWNER.has(all[noun])) noun += 1;
    return noun < all.length && !LOOSE_THING.test(all[noun]) && !LOOSE_EVENT.test(all[noun]) ? head[0] : null;
  }
  return null;
}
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
// „Деня си“ is the person's only after the person's own verb („Искаш ли да
// видиш деня си?“); after the agent's („Искаш ли да ти разкажа за деня си?“)
// it is the agent's own day (fifth review 04.12).
const YOUR_DAY_TI = "(?:(?:деня|денят) ти|тво(?:я|ят|йт) ден|(?:целия|целият|днешния|днешният|утрешния|утрешният) ти ден)";
const YOUR_DAY = `(?:${YOUR_DAY_TI}|(?:деня|денят) си|своя ден|(?:целия|целият|днешния|днешният|утрешния|утрешният) си ден)`;
const OFFER_LEAD_WORDS = [
  "предложена следваща стъпка", "следваща стъпка", "следва", "предложение", "кажи да и", "напиши да и", "ако искаш",
  "ако желаеш", "искаш ли", "желаеш ли", "би ли искал", "би ли искала", "може ли", "мога ли", "мога", "нека", "сега",
  "ще", "да", "и", "а", "ок", "добре", "хайде",
];
const OFFER_VERB =
  "(?:покажа|кажа|прочета|проверя|прегледам|обобщя|подготвя|направя|дам|изброя|изредя|разкажа|представя|опиша|показвам|казвам|проверявам|прочитам|преглеждам|обобщавам|подготвям|правя|напомня|подредя|планирам|организирам|погледна|пусна|давам|пускам)";
// The person's own verbs („видиш“), whose „деня си“ is theirs, and the
// agent's „we“ („да видим“).
const YOU_VERB = "(?:видиш|прегледаш|чуеш|разгледаш|погледнеш|планираш|организираш|подредиш|разпределиш)";
const WE_VERB = "(?:видим|прегледаме|разгледаме|погледнем|проверим|планираме|организираме|подредим|обобщим)";
const OFFER_ADVERB = "(?: (?:пак|отново|заедно|още веднъж|набързо|накратко|бързо))?";
const OFFER_ADJ =
  "(?:кратък|кратко|кратка|бърз|бързо|бърза|сутрешен|сутрешния|дневен|дневния|пълен|подробен|подробно|цял|целия)";
const OFFER_SUMMARY = `(?:${OFFER_ADJ} )?(?:${SUMMARY_NOUN}|обзор|обзора|план|плана|програмата|графика)(?: (?:на|за))? (?:${YOUR_DAY_TI}|деня|днешния ден|утрешния ден)`;
const OFFER_BRIEFING =
  "(?:сутрешния|сутрешен|дневния|дневен)(?: (?:ти|си))? (?:брифинг|брифинга)(?: (?:за|на) (?:деня|днес|днеска))?";
const offerTargets = (day) =>
  [
    day,
    `(?:за|на) ${day}`,
    "деня",
    "(?:днешния|утрешния) ден",
    `(?:какво|кво)(?: още)? (?:ти предстои|те чака|те очаква|ти остава) ${DAYS}`,
    `(?:какво|кво)(?: още)? имаш ${DAYS}`,
    `дали (?:имаш нещо(?: (?:важно|спешно|ново))?|си (?:свободен|свободна|зает|заета)) ${DAYS}`,
    `как (?:ще )?(?:ти (?:ще )?изглежда (?:деня|денят)|изглежда (?:деня|денят) ти|изглежда ${day})`,
    "(?:какъв|какво|как) (?:ти е (?:деня|денят)|е (?:деня|денят) ти)",
    "как ще мине (?:деня|денят) ти",
    `какво има в ${day}`,
    OFFER_SUMMARY,
    OFFER_BRIEFING,
  ].join("|");
const OFFER_TARGET = offerTargets(YOUR_DAY_TI);
const YOU_TARGET = offerTargets(YOUR_DAY);
const EN_OFFER_LEAD =
  "(?:(?:do you )?want me to|should i|shall i|would you like me to|i can|can i|let me|next|i could|i'll|i will|(?:do you )?want to|would you like to|wanna|shall we|should we|let's|lets)";
const EN_OFFER_VERB =
  "(?:go over|go through|show you|show|check|review|read|summari[sz]e|walk you through|run you through|run through|look at|pull up|see|brief you on|give you|recap|tell you|plan)";
const EN_OFFER_SUMMARY = `(?:a |the )?(?:quick |short |brief |full )?(?:(?:rundown|summary|overview|recap|briefing) (?:of|for)|look at|look over) (?:your day|${EN_DAYS})`;
const EN_OFFER_TARGET = `(?:your day|${EN_DAYS}|what you(?:'ve| have)? (?:have|got)(?: going on| on| planned)?(?: for)? ${EN_DAYS}|your (?:schedule|agenda|plan|plans) (?:for )?${EN_DAYS}|what(?:'s| is) on ${EN_DAYS}|what your day looks like|how your day looks|what (?:today|${TOMORROW_WORDS}) looks like|if you(?:'re| are) (?:free|busy) ${EN_DAYS}|if you have anything ${EN_DAYS}|${EN_OFFER_SUMMARY})`;
const ENGLISH_OFFER = `(?:${EN_OFFER_LEAD} )?${EN_OFFER_VERB} ${EN_OFFER_TARGET}|(?:(?:do you )?want|would you like|how about|need)(?: me to)? ${EN_OFFER_SUMMARY}|${EN_OFFER_SUMMARY}`;
const OFFER_BODIES = [
  `(?:ти )?${OFFER_VERB}(?: ли)?(?: ти)?${OFFER_ADVERB} (?:${OFFER_TARGET})`,
  `${WE_VERB}(?: ли)?${OFFER_ADVERB} (?:${OFFER_TARGET})`,
  `${YOU_VERB}(?: ли)?${OFFER_ADVERB} (?:${YOU_TARGET})`,
  `(?:ти )?помогна(?: ли)?(?: ти)? да ${YOU_VERB} (?:${YOUR_DAY}|деня)`,
  `(?:хвърля|хвърлим)(?: ли)?(?: (?:един|бърз))? поглед (?:на|върху) (?:${YOUR_DAY_TI}|деня)`,
  OFFER_SUMMARY,
  OFFER_BRIEFING,
  `започнем(?: ли)? (?:с ${OFFER_SUMMARY}|с ${YOUR_DAY_TI}|деня с (?:${OFFER_ADJ} )?(?:${SUMMARY_NOUN}|обзор))`,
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
const DAY_OFFER = patternGroups(`^(?:${wordsOf(OFFER_LEAD_WORDS)} )*`, OFFER_BODIES, `${OFFER_TAIL}$`);
// The agent's offer to tell what awaits the person („Искаш ли да ти разкажа
// какво те чака днес?“ after a word about a first shift, an exam or a
// horoscope) may be an explanation the model gives itself: a yes reads only
// the day's events (fifth review 04.12: it read the tasks and today's mail).
const TELL_OFFER = new RegExp(
  `^(?:${wordsOf(OFFER_LEAD_WORDS)} )*(?:ти )?(?:кажа|разкажа|опиша|представя|обясня|казвам)(?: ли)?(?: ти)?${OFFER_ADVERB} (?:какво|кво)(?: още)? (?:ти предстои|те чака|те очаква|ти остава) `,
  "u",
);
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
// Not polite words either („ако можеш“, „ако не е проблем“, „ако имаш
// минутка“, "if you don't mind"), a purpose („за да не пропусна нещо“, the
// agent's „за да се подготвиш“) or „ако имам нещо“ („Кажи ми, ако имам нещо
// важно днес“; fifth review 04.12).
const HYPOTHETICAL = new RegExp(
  [
    `(?<!\\p{L})ако(?! ${POLITE_IF}(?!\\p{L}))(?!\\p{L})`,
    "(?<!\\p{L})(?:в случай,? че|при положение,? че|все едно|сякаш|като че ли)(?!\\p{L})",
    "(?<!\\p{L})когато(?! (?:имаш|можеш|намериш|ти е удобно)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})според(?! (?:календара|графика|програмата)(?!\\p{L}))(?!\\p{L})",
    `(?<!\\p{L})за да(?! (?:(?:си|се|мога да(?: си| се)?|можеш да(?: си| се)?) )?${PURPOSE_VERB}(?!\\p{L})| не (?:пропусна|пропуснеш|забравя|забравиш|закъснея|закъснееш)(?!\\p{L}))(?!\\p{L})`,
    `(?<!\\p{L})if(?! ${POLITE_IF_EN}(?!\\p{L}))(?!\\p{L})`,
    "(?<!\\p{L})when(?! you (?:get|have|can)(?!\\p{L}))(?!\\p{L})",
    "(?<!\\p{L})(?:as if|as though|as an?|in case|assuming|suppose|imagine|day-to-day|to you|in your opinion|do you think)(?!\\p{L})",
  ].join("|"),
  "u",
);
const ROLE_CLAUSE = /^(?:with|as) an? \p{L}/u;
// A game or an imagined situation set up first („Представи си, че съм
// астронавт. Как ще изглежда денят ми?“, "Pretend I'm a CEO."): it holds for
// its own sentence and every later one, unless only the avatar plays a role
// („Хайде да играем: ти си секретарката ми.“; fifth review 04.12).
const SCENARIO =
  /(?<!\p{L})(?:представи си|представете си|(?:нека |да )си представим|(?:да|нека) предположим|да приемем|(?:хайде |нека )?да (?:поиграем|играем)|нека играем|imagine|pretend|role-?play|let's play|lets play)(?!\p{L})/u;
const OWN_ROLE = /(?<!\p{L})(?:съм|i'm|i am)(?!\p{L})/u;
const AVATAR_ROLE = /(?<!\p{L})(?:ти си|че си|ще си|ще бъдеш|you're|you are|you'll be|you will be)(?!\p{L})/u;
// The person takes the question back („Какво имам днес? Шегувам се.“, „Не ми
// казвай, какво имам днес!“, „Абе, остави.“, „Не, всъщност знам.“, "Never
// mind."), or says they know their day („Знам, какво имам днес, не се
// притеснявай.“, „Помня, какво имам днес.“): no day is read for it (fifth
// review 04.12). Not „не знам“ or „не помня“: those ask.
const REFUSAL_PART = new RegExp(
  "^(?:(?:ама|всъщност|абе|не|no|nah|actually|oh|wait|чакай|ох|ах|по добре) )*(?:шегувам се|майтапя се|майтап|шега|забрави(?: го| това)?|остави(?: го| това)?|отказвам се|няма значение|няма нужда|сетих се|недей(?: де)?|не ми (?:казвай|казвайте|го казвай)|не ме (?:питай|интересува|вълнува)|не искам да (?:знам|чуя|разбера)|(?:няма нужда|не е нужно|не трябва) да (?:ми )?(?:казваш|казвате|кажеш|показваш|покажеш|проверяваш|четеш)|never ?mind|nvm|just kidding|jk|kidding|forget it|forget about it|don't tell me|do not tell me|no need|scratch that)(?: (?:де|бе|моля|please))?$|^(?:(?:вече|всъщност|ами|аз|и) )*(?:знам|зная|помня)(?: (?:си|го|вече))?$",
  "u",
);
// A summary of a day the person tells in another sentence: "Summarize my
// day. I had 3 meetings, then lunch." asks to summarize the story (P8).
const SUMMARY_REQUEST =
  /(?<!\p{L})(?:обобщи|прегледай|опиши|разкажи|оцени|резюме|преглед|обобщение|review|summari[sz]e|recap|rundown|summary|overview)(?!\p{L})/u;
const STORY =
  /(?<!\p{L})(?:i (?:had|was|woke|went|got|missed|spent|worked|slept|did|ate|met|came|left)|бях|станах|ходих|отидох|работих|имах|прекарах|свърших|ядох|закусих|обядвах|вечерях|спах|учих|играх|гледах|събудих)(?!\p{L})|^(?:woke|went|missed|spilled|had|got|spent|worked|slept|ate|met|came|left)(?!\p{L})/u;
// The person's own answer right after the question („Как ми е денят? Добре,
// а ти?“, „Какво имам днес? Нищо особено.“, „Ами, горе-долу.“, „Хаос.“; P9,
// fifth review 04.12), unless it asks for something („Добре, покажи ми и
// пощата.“). What the day holds is an answer only when it asks nothing back
// („Какво имам днес? Изпит по математика.“, „Цял ден срещи.“, "A headache.";
// not „Работа?“).
const ANSWER_LEAD = "^(?:(?:ами|еми|ми|да|не|ох|ах|абе|честно|честно казано|well|yeah|yes|no),? )?";
const ANSWER_START = new RegExp(
  `${ANSWER_LEAD}(?:добре|супер|страхотно|отлично|чудесно|чудесен|чудесна|прекрасно|тежък|тежко|лошо|кофти|ужасно|ужасен|нищо|нормално|нормален|нормална|горе-долу|бива|скучно|спокоен|натоварен|много (?:добре|зле|тежък|натоварен|спокоен|работа)|доста (?:добре|зле|натоварен|тежък|спокоен|скучен|приятен|хубав)|върви|хаос|лудница|пълна лудница|скапан|скапано|тежичък|тежичко|не питай|не знам още|нямам|good|great|fine|bad|terrible|awful|nothing|so so|meh|busy|quiet|nice|honestly|pretty (?:good|bad|busy|quiet)|long|boring|hectic|crazy|insane|chaotic|packed|exhausting)(?!\\p{L})`,
  "u",
);
const ANSWER_NOUN = new RegExp(
  `${ANSWER_LEAD}(?:пак (?:същото|работа)|все същото|същото|като|цял ден|работа|изпит|интервю|рожден ден|сватба|годишнина|почивка|почивен ден|(?:една|един|едно|две|два|три|четири|пет|шест|седем|осем|\\d{1,2}) (?:срещи|среща|събития|изпита|задачи|смени|смяна|лекции|урока|часа|дълга|дълъг|кратка|кратък|тежка|тежък)|a (?:headache|lot|long day|busy day|meeting|dentist)|work|meetings|nothing much)(?!\\p{L})`,
  "u",
);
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
  "ангажиментите", "задачите", "пощата", "писмата", "имейлите", "мейлите", "съобщенията", "прогнозата", "времето",
  "новите", "ще",
];
const NEXT_WORDS_LATIN = [
  "kakvo", "kvo", "k'vo", "kavo", "kak", "kakav", "kakva", "kakvi", "kolko", "koga", "kade", "koy", "zashto", "imam li",
  "ima li", "pokazhi", "pokaji", "kazhi", "kaji", "proveri", "nameri", "napomni", "pusni",
];
const NEXT_WORDS_EN = [
  "what", "how", "when", "where", "who", "why", "what's", "whats", "how's", "hows", "where's", "when's", "who's",
  "is there", "are there", "can you", "play", "find", "remind", "show", "tell", "check", "read", "send", "write", "add",
  "create", "make", "give", "open", "search", "my",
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
        // The parts split at „и“ share their words between commas („само
        // срещите и задачите“: see chosen in readDay).
        const group = parts.length > 1 ? { raw: piece.trim() } : null;
        parts.forEach((part, index) => {
          if (part) clauses.push({ raw: part, key: partKey(part), colon: colon && index === parts.length - 1, group });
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
// The English words of the lists stay English in one more form: „hi kakvo
// imam dnes please“, „kakvo imam dnes xD“; and „sum“, „sam“, „s'm“ are
// „съм“ (fifth review 04.12).
const LATIN_KEEP = new RegExp(
  `(?<![a-z'])${wordsOf([...LEAD_WORDS, ...TAIL_WORDS].filter((word) => /^[a-z']+$/u.test(word)))}(?![a-z'])`,
  "gu",
);
function textForms(raw) {
  if (!/[a-z]/u.test(raw)) return [raw];
  const loose = raw
    .replace(/j(?![au])/gu, "zh")
    .replace(/ia/gu, "ya")
    .replace(/iu/gu, "yu")
    .replace(/(?<!\d)4(?=[a-z])|(?<=[a-z])4(?!\d)/gu, "ch")
    .replace(/(?<!\d)6(?=[a-z])|(?<=[a-z])6(?!\d)/gu, "sh")
    .replace(/(?<![a-z'])s(?:u|a|')m(?![a-z'])/gu, "sym");
  const forms = [raw, latinToCyrillic(raw).trim()];
  if (loose !== raw) forms.push(latinToCyrillic(loose).trim());
  const kept = [];
  const masked = loose.replace(LATIN_KEEP, (word) => {
    kept.push(word);
    return "\uE000";
  });
  if (kept.length) {
    let at = 0;
    forms.push(latinToCyrillic(masked).replace(/\uE000/gu, () => kept[at++]).trim());
  }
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
// „5.12“ is a date; „в 14.30“, „до 12.30“ or „между 10-12“ is a time of day
// (fifth review 04.12: they were read as dates).
const NUMBER_DATE = /(?<![\d.:])(\d{1,2})\s*[./-]\s*(\d{1,2})(?![\d:])/gu;
const TIME_BEFORE =
  /(?<!\p{L})(?:в|във|след|до|около|преди|между|от|към|at|after|before|until|till|by|from|around)\s*$/u;
const NAMED_DATE =
  /(?:(?<!\d)\d{1,2}(?:-?(?:ви|ри|ти|ми))?\s+(?:януари|февруари|март|април|май|юни|юли|август|септември|октомври|ноември|декември|january|february|march|april|may|june|july|august|september|october|november|december)|(?<!\p{L})на\s+\d{1,2}(?![\d.:]))/u;
function hasDate(form) {
  if (NAMED_DATE.test(form)) return true;
  for (const match of form.matchAll(NUMBER_DATE)) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12 && !TIME_BEFORE.test(form.slice(Math.max(0, match.index - 12), match.index))) {
      return true;
    }
  }
  return false;
}
const EN_DATE = new RegExp(
  `(?<!\\p{L})(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)|\\d{1,2}(?:st|nd|rd|th)(?!\\p{L})|in\\s+(?:\\d{1,2}|two|three|four|five|six|seven|a\\s+few|few|several)\\s+days|christmas|xmas|new\\s+year(?:'s)?(?:\\s+(?:eve|day))?|easter|thanksgiving|halloween|birthday|the\\s+day\\s+after(?!\\s+${TOMORROW_WORDS}))(?!\\p{L})`,
  "u",
);
const BG_OTHER_DAY =
  /(?<!\p{L})(?:след\s+(?:\d{1,2}|два|три|четири|пет|шест|седем|няколко)\s+дни|коледа|бъдни\s+вечер|нова\s+година|великден|рождения(?:\s+(?:ми|си))?\s+ден|имения(?:\s+(?:ми|си))?\s+ден|никулден|гергьовден)(?!\p{L})/u;
const calendarDays = (form) =>
  WHOLE_WEEK.test(form) || hasDate(form) || PAST_DAY.test(form) || EN_DATE.test(form) || BG_OTHER_DAY.test(form);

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

// Whether a part asks about the day, and how, with the words that name its
// days: "strong" for one of the usual questions, "weak" for the bare words,
// "loose" for a usual question with other words after it (looseHead; the
// days come from the question alone). `offer`: the agent's own offer or step,
// whose „ти“ is the person; it offers the day only with its own verbs, and
// an offer to tell what awaits the person is loose (TELL_OFFER). `asked`: the
// plain-words reader read a request for the calendar, so the bare words need
// no question („Моят ден 🙂“, „Сутрешен преглед: моят ден“), and the English
// question needs no usual words around it ("what do I have today with the
// team"; loose); a remark about the day („Денят ми днес се очертава тежък“)
// is still none (fifth review 04.12). Otherwise the bare words ask only in a
// message with nothing else (`bare`).
function asksAboutDay(form, mode, bare) {
  const words = partWords(form);
  if (!words) return null;
  if (mode === "offer") {
    if (!DAY_OFFER.test(words)) return null;
    return { how: TELL_OFFER.test(words) ? "loose" : "strong", days: words, near: words };
  }
  // Every usual question begins with one of the heads (DAY_QUESTION is
  // DAY_HEAD with a reason after it): one look at the heads first.
  const found = DAY_HEAD.exec(words);
  if (found && DAY_QUESTION.test(words)) return { how: "strong", days: words };
  if (WEAK_DAY.test(words) && (mode === "asked" || bare())) return { how: "weak", days: words };
  let start = 0;
  let head = found ? looseHead(words, found) : null;
  if (!head && mode === "asked") {
    const english = ENGLISH_DAY_WORDS.exec(words);
    if (english) [start, head] = [english.index, english[0]];
  }
  if (!head) return null;
  // A date right after the question is its day ("what's my day like on dec
  // 5", "… in 3 days"); a day in the words further on is not.
  const next = words.slice(start + head.length).split(" ").slice(0, 3).join(" ");
  return { how: "loose", days: head, near: `${head}${next}` };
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

// A question the person answers in the next sentence (P9: „Как ми е денят?
// Добре, а ти?“), unless that sentence asks about the day itself („Какъв ми
// е денят днес? Натоварен ли е?“, "What's my day like? Busy?"; fifth review
// 04.12).
const LI_WORD = /(?<!\p{L})ли(?!\p{L})/u;
function isSelfAnswered(flat, index, sentences) {
  const part = flat[index];
  if (!part.last || !part.sentence.question) return false;
  const next = sentences[part.sentence.index + 1];
  return (
    Boolean(next) &&
    textForms(next.raw).some((form) => {
      const answers = ANSWER_START.test(form) || (!next.question && ANSWER_NOUN.test(form));
      if (!answers || REQUEST_IN.test(form) || LI_WORD.test(form)) return false;
      const words = partWords(form);
      return !(next.question && words !== null && FOLLOW_UP.test(words));
    })
  );
}

// The words that may stand next to the question about the day without
// asking for anything else, so that the whole day is read (fifth review
// 04.12): a request with nothing after it („Кажи ми, какво имам днес?“), a
// polite word or a purpose („ако можеш“, „за да се подготвя“, "if you don't
// mind"), a short question about how busy it is („Натоварен ли е?“, "Busy?"),
// „Въпрос:“ and „Използвай инструментите“.
const ASKER_ONLY = new RegExp(`^${LEAD}(?:${ASKER.join("|")})${TAIL}$`, "u");
const POLITE_PART = new RegExp(`^(?:${REASON_BODY}|${POLITE_BODY})${TAIL}$`, "u");
const FOLLOW_UP = new RegExp(
  `^(?:(?:и|а|ами) )?(?:${BUSY}|${BUSY_ME}|натоварено|пълно|свободно|заето|спокойно)(?: или (?:${BUSY}|${BUSY_ME}|натоварено|спокойно))? ли (?:е|ще е|ще бъде|съм|ще съм|ще бъда)$|^(?:busy|quiet|free|packed|full)(?: (?:or (?:quiet|busy|not|free)|day))?$|^(?:is it|am i) (?:busy|full|packed|free)$`,
  "u",
);
const LEAD_IN = /^(?:(?:един |едно |бърз |кратък |малък )?(?:въпрос|въпросче|питане)(?: към теб)?|(?:a )?(?:quick )?question|q)$/u;
const TOOL_FRAME =
  /^(?:(?:използвай|ползвай|пусни|включи)(?: (?:си|ми))?(?: (?:наличните|всички|всичките|твоите|своите|нужните))? (?:инструментите|инструменти|инструмента|тулсовете)(?: си)?|пускам ти инструментите|use (?:all )?(?:your |the |the available |available )?tools)$/u;
function fitsDay(words) {
  return (
    !SMALL_TALK.test(words) &&
    (HARMLESS_PART.test(words) ||
      ASKER_ONLY.test(words) ||
      POLITE_PART.test(words) ||
      FOLLOW_UP.test(words) ||
      LEAD_IN.test(words) ||
      TOOL_FRAME.test(words))
  );
}

// The part before a question about the day, past a comma, whose verb makes
// the question its object (Bulgarian puts a comma before such a clause;
// fifth review 04.12): a fear or a worry („Страх ме е, какво ме чака
// днес.“, „Нормално ли е да се притеснявам, какво ме чака утре?“), someone
// else's question or words („Приятелят ми ме пита, какво имам днес.“, „Има
// ли приложение, което да ми казва, какво имам днес?“), the person's own
// telling („Ще ти разкажа, какво ми предстои утре.“, „Ето, какво имам
// днес.“), a how or a why („Как да кажа на шефа, какво имам днес?“,
// „Откъде знаеш, какво имам днес?“) and a quiz („Знаеш ли, какво имам днес?
// Рожден ден!“). Not the words that ask („Кажи ми, …“, „Не помня, …“,
// „Искам да знам, …“): they fit the day.
const NOT_ASKED_LEAD = new RegExp(
  [
    "(?<!\\p{L})(?:страх ме е|страхувам се|боя се|плаша се|притеснявам се|притеснява ме|тревожа се|тревожи ме|не ми се мисли|не искам да мисля|ужасявам се|стресирам се)(?!\\p{L})",
    "(?<!\\p{L})(?:пита|попита|питат|попитаха|питаше|разпитва|каза|казва|казват|казаха|пише|писа|написа|кажа|казвам|казах|разкажа|разказвам|разказах|споделя|споделям|споделих|опиша)(?!\\p{L})",
    "(?<!\\p{L})(?:което|който|която|които)(?!\\p{L})",
    "^(?:как|защо|откъде|отде|нормално ли е|how|why)(?!\\p{L})",
    "^(?:ето|знаеш ли|сещаш ли се|познай|отгатни|guess)$",
  ].join("|"),
  "u",
);
// „Не знам“ or „Чудя се“ before the question asks only when nothing else
// follows it: „Не знам, какво имам днес, цял ден ми се спи.“ tells how the
// person feels (fifth review 04.12).
const SOFT_LEAD =
  /^(?:(?:аз|и|просто|честно казано|наистина|вече|още) )*(?:не знам|не зная|чудя се|питам се|нямам (?:представа|идея))$/u;
// „Какво имам днес, че толкова ме боли главата?“, „Какво имам днес че не
// мога да се събудя“: what is wrong with the person today, when the words
// after „че“ tell how they feel (fifth review 04.12). Not a reason („че утре
// заминавам“, „че искам да ходя на фитнес“), a purpose („че да се
// подготвя“), or another day („Какво ме чака утре, че днес съм болен“).
const WHAT_IS_WRONG =
  /^че (?!да(?!\p{L})).*?(?<!\p{L})(?:боли|болят|болеше|уморен|изморен|отпаднал|сънлив|спи ми се|ми се спи|не мога да|не ми се|пада|гади|повръщ|кашл|хрем|температур|треск|вие ми се|свят ми се|зле ми|лошо ми|не ми е добре|болен|болна|настинал|нямам сили|нямам енергия|без сили|разсеян)/u;
const LATER_DAY = new RegExp(`(?<!\\p{L})(?:утре|вдругиден|другиден|${TOMORROW_WORDS})(?!\\p{L})`, "u");
const todayOnly = (days) => !LATER_DAY.test(days) && !calendarDays(days);
// A strong exclamation in its own part, in a sentence that asks nothing:
// „Боже, какво ме чака днес!“, „Какъв ми е денят днес, ужас!“, „Мамка му,
// какво ме чака утре.“; „Ох“ or „Уф“ only with „!“ or „…“ („Ох, какво ме
// чака днес...“; fifth review 04.12). „Ох, какво имам днес?“ asks.
const DREAD_PART = new RegExp(
  "^(?:(?:о|ох|ах|ой|ех|е) )?(?:боже(?: мой| господи)?|господи(?: боже)?|божичко|леле(?: мале| боже| майко)?|олеле(?: мале)?|мале(?: мила| майчице)?|майко(?: мила)?|майчице|мамка му|мамицата|майка му|ужас|ужасно|кошмар|не е истина|omg|oh god|oh my god|oh no|jeez|damn)$",
  "u",
);
const SIGH_PART = /^(?:о+х+|а+х+|у+ф+|о+ф+|п+ф+у*|е+х+|ugh)$/u;
const EXCLAIMED = /(?:!|\.\.\.|…)[!.…]*$/u;
function exclaims(sentence) {
  if (sentence.question) return false;
  return sentence.clauses.some((clause) =>
    clauseForms(clause).some((form) => {
      const words = partWords(form);
      return Boolean(words) && (DREAD_PART.test(words) || (SIGH_PART.test(words) && EXCLAIMED.test(sentence.raw)));
    }),
  );
}

// Whether a part fits next to the question about the day: greetings, polite
// words, the person's choices, more days.
function fitsNext(part) {
  return (
    chosen(part) ||
    Boolean(dayTail(part)) ||
    clauseForms(part).some((form) => {
      const words = partWords(form);
      return words === "" || (words !== null && (fitsDay(words) || isCalendarTail(form)));
    })
  );
}

// Whether the question about the day in the part at `index` is not asked of
// the avatar: it is the object of the part before it (NOT_ASKED_LEAD, or
// SOFT_LEAD with other words after it), the person lists their day after a
// colon („Какво имам днес: зъболекар в 10, пазар и фитнес.“), or it asks
// what is wrong with them today (WHAT_IS_WRONG).
function notAsked(flat, index, days) {
  const part = flat[index];
  const { sentence } = part;
  for (let at = index - 1; at >= 0 && flat[at].sentence === sentence && !flat[at].colon; at -= 1) {
    const leads = clauseForms(flat[at]).map(partWords);
    if (leads.some((words) => words === "" || (words !== null && HARMLESS_PART.test(words)))) continue;
    if (leads.some((words) => words !== null && (fitsDay(words) || DAY_QUESTION.test(words) || WEAK_DAY.test(words)))) {
      break;
    }
    if (leads.some((words) => words !== null && NOT_ASKED_LEAD.test(words))) return true;
    if (leads.some((words) => words !== null && SOFT_LEAD.test(words))) {
      for (let next = index + 1; next < flat.length && flat[next].sentence === sentence; next += 1) {
        if (!fitsNext(flat[next])) return true;
      }
    }
    break;
  }
  if (part.colon) {
    const after = [];
    const listed = part.last ? sentence.index + 1 : sentence.index;
    for (let next = index + 1; next < flat.length && flat[next].sentence.index === listed; next += 1) {
      after.push(flat[next]);
    }
    const asks = part.last ? after[0]?.sentence.question : sentence.question;
    if (after.length && !asks && after.some((each) => !fitsNext(each))) return true;
  }
  const next = flat[index + 1];
  return (
    Boolean(next) &&
    next.sentence === sentence &&
    todayOnly(days) &&
    clauseForms(next).some((form) => WHAT_IS_WRONG.test(partWords(form) ?? "")) &&
    !fitsNext(next)
  );
}

// A part before a colon that only leads in to what follows („Кажи ми:“,
// „Въпрос:“, „Добро утро:“, „Моят ден:“). Any other part before a colon
// quotes the rest of its sentence: „Правилно ли е: какво ми е деня днес?“,
// „Как е на английски: …“, „Caption: …“ (fifth review 04.12).
function isLeadIn(clause) {
  return clauseForms(clause).some((form) => {
    const words = partWords(form);
    return words === "" || (words !== null && (fitsDay(words) || WEAK_DAY.test(words) || DAY_QUESTION.test(words)));
  });
}

// A short part of days only, with a weekday or a date too: „а в петък?“,
// „и утре“.
const CALENDAR_TAIL_WORDS = new Set([
  ...DAY_TAIL_WORDS, ...WEEKDAYS_AND_MONTHS, "в", "във", "на", "през", "този", "тази", "следващия", "следващата",
  "седмица", "седмицата", "уикенд", "уикенда", "on", "this", "next", "week", "weekend",
]);
function isCalendarTail(form) {
  const words = form.match(/[\p{L}\p{N}]+/gu) || [];
  return words.length > 0 && words.length <= 8 && words.every((word) => CALENDAR_TAIL_WORDS.has(word) || /^\d{1,4}$/u.test(word));
}
// Whether a part asks something: a question, or a word that asks.
const ASKS_SOMETHING =
  /(?<!\p{L})(?:какво|кво|какви|кои|кога|колко|имам ли|има ли|покажи|кажи|провери|виж|прочети|дай|what|when|which|show|tell|check|do i|am i|is there|are there|any)(?!\p{L})/u;

// The person's own ask for their mail or their tasks next to the day („…
// Покажи и пощата ми.“): it takes the place of that part of the day.
const OWN_TODOS_ASK = /(?<!\p{L})(?:задачите ми|моите задачи|списъка ми|my (?:tasks|to-?dos|to-?do list))(?!\p{L})/u;
function asksOwnPart(part, forms) {
  return asksForOwnMail(part.raw) || forms.some((form) => OWN_TODOS_ASK.test(form));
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
      if (fitsDay(words) || DAY_QUESTION.test(words)) {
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
// деня ти в петък?“); `whole`: whether the message is only the question
// about the day (myDayIsWhole). One cache for each way of reading, keyed by
// the message itself: a key joined from the two would copy a long message on
// every look-up.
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

// Whether a sentence holds the person's own choices of the day's parts
// („Пощата после, няма нужда.“): its „няма нужда“ is about the mail.
function choosesParts(sentence) {
  sentence.chooses ??= sentence.forms.some((form) => withoutOwnChoices(form) !== form);
  return sentence.chooses;
}

// Whether a part split off at „и“ belongs to the person's choice of the
// day's parts: „Без пощата, само срещите и задачите.“ splits „и задачите“ off
// „само срещите“, and the words between the commas are choices only. Read
// once for the words they share.
function chosen(part) {
  const group = part.group;
  if (!group) return false;
  group.chosen ??= textForms(group.raw).some((form) => partWords(withoutOwnChoices(form)) === "");
  return group.chosen;
}

function readDay(source, mode) {
  const read = { days: new Map(), otherDays: new Set(), calendar: new Set(), whole: true };
  const text = dayText(source, mode);
  if (!text.trim()) return read;
  if (mode !== "offer" && textForms(text).some((form) => TEXT_REQUEST.test(form))) return read;
  const person = mode !== "offer";
  const sentences = daySentences(text);
  const flat = [];
  let quoted = false;
  let stories = 0;
  let scenario = false;
  for (const [index, sentence] of sentences.entries()) {
    sentence.index = index;
    sentence.forms = textForms(sentence.raw);
    sentence.story = sentence.forms.some((form) => STORY.test(form));
    if (sentence.story) stories += 1;
    if (person && !scenario && sentence.forms.some((form) => SCENARIO.test(form))) {
      scenario = !sentence.forms.some((form) => AVATAR_ROLE.test(form) && !OWN_ROLE.test(form));
      if (!scenario) read.whole = false;
    }
    sentence.scenario = scenario;
    let quotedHere = false;
    sentence.clauses.forEach((clause, position) => {
      clause.sentence = sentence;
      clause.last = position === sentence.clauses.length - 1;
      clause.quoted = quoted || quotedHere;
      // A colon that ends its line quotes the lines after it („Приятелка ми
      // писа:\nКакво ме чака днес?“); any other part before a colon quotes
      // the rest of its own sentence.
      if (clause.colon && !clause.quoted) {
        if (textForms(clause.raw).some((form) => QUOTE_INTRO.test(form))) quoted = true;
        else if (person && !clause.last && !isLeadIn(clause)) quotedHere = true;
      }
      flat.push(clause);
    });
  }
  // A summary of a day the person tells: in another sentence ("Summarize my
  // day. I had 3 meetings."), or after a colon („Обобщи ми деня: станах в 7,
  // работих.“; fifth review 04.12).
  const summarizesStory = (sentence) =>
    (stories - (sentence.story ? 1 : 0) > 0 && sentence.forms.some((form) => SUMMARY_REQUEST.test(form))) ||
    (sentence.story &&
      sentence.clauses.some(
        (clause) => clause.colon && !clause.last && textForms(clause.raw).some((form) => SUMMARY_REQUEST.test(form)),
      ));
  for (const sentence of sentences) {
    sentence.vetoed =
      sentence.scenario ||
      sentence.forms.some((form) => HYPOTHETICAL.test(form) || TEXT_TOPIC.test(form)) ||
      sentence.clauses.some((clause) => ROLE_CLAUSE.test(clause.raw)) ||
      (person && (summarizesStory(sentence) || exclaims(sentence)));
  }
  let bareRead;
  const bare = () => (bareRead ??= onlyDayWords(flat));
  const open = (part) => !part.quoted && !part.sentence.vetoed;
  // The day parts and the other days, with their sentences: a „no“ to the
  // question takes back every one up to its own sentence.
  const days = [];
  const others = [];
  let refusedUpTo = -1;
  const unclean = () => {
    read.whole = false;
  };
  for (let index = 0; index < flat.length; index += 1) {
    const part = flat[index];
    if (!open(part)) {
      unclean();
      continue;
    }
    const forms = clauseForms(part);
    if (person && forms.some((form) => REFUSAL_PART.test(partWords(form) ?? "")) && !choosesParts(part.sentence)) {
      refusedUpTo = part.sentence.index;
      continue;
    }
    if (forms.some((form) => OTHER_OWN_THINGS.test(form))) {
      // A part about the person's other things reads no day. It leaves the
      // day whole as their choice of its parts in one of its forms („No
      // emails please.“, whose Cyrillic form still holds „маил“), their list
      // of the day's parts or their own ask for their mail or tasks.
      const choice = forms.some((form) => {
        if (OTHER_OWN_THINGS.test(form)) return false;
        const words = partWords(form);
        return words === "" || (words !== null && fitsDay(words));
      });
      if (read.whole && !choice && !chosen(part) && !asksOwnPart(part, forms)) unclean();
      continue;
    }
    let ask = null;
    let day = forms.find((form) => (ask = asksAboutDay(form, mode, bare)));
    // „Моят ден: какво имам?“, „Моят ден утре: какво имам?“, "My day: what do
    // I have?": the question after the colon asks for the days of the words
    // before it, or for today (fifth review 04.12).
    const before = flat[index - 1];
    if (!day && person && before?.colon && before.sentence === part.sentence && open(before)) {
      for (const lead of clauseForms(before)) {
        const leadWords = partWords(lead);
        if (!leadWords || !WEAK_DAY.test(leadWords)) continue;
        const at = leadWords.search(DAY_TAIL_TIME);
        const leadDays = at < 0 ? ["днес", "today"] : [leadWords.slice(at)];
        day = forms.find((form) =>
          [`${lead} ${form}`, ...leadDays.map((days) => `${form} ${days}`)].some(
            (joined) => (ask = asksAboutDay(joined, mode, () => false)) && ask.how === "strong",
          ),
        );
        if (day) break;
      }
      if (!day) ask = null;
    }
    if (!day) {
      if (forms.some(calendarDays)) {
        const tail = forms.some(isCalendarTail);
        if (!tail && person && notAsked(flat, index, forms.find(calendarDays))) {
          unclean();
          continue;
        }
        if (tail || part.sentence.question || forms.some((form) => ASKS_SOMETHING.test(form))) {
          others.push({ key: part.key, sentence: part.sentence.index, calendar: false });
        }
        if (!tail && !part.sentence.question) unclean();
        continue;
      }
      if (read.whole) {
        const words = forms.map(partWords);
        const lead = part.colon && words.some((each) => each && WEAK_DAY.test(each));
        if (!lead && !words.some((each) => each === "" || (each !== null && fitsDay(each))) && !chosen(part)) unclean();
      }
      continue;
    }
    if (person && notAsked(flat, index, ask.how === "loose" ? ask.near : day)) {
      unclean();
      continue;
    }
    if (calendarDays(ask.how === "loose" ? ask.near : day)) {
      others.push({ key: part.key, sentence: part.sentence.index, calendar: true });
      continue;
    }
    if (person && ((ask.how === "weak" && isEcho(flat, index)) || isSelfAnswered(flat, index, sentences))) {
      unclean();
      continue;
    }
    if (ask.how === "loose") unclean();
    days.push({ key: part.key, form: ask.days, sentence: part.sentence.index });
    for (let next = index + 1; next < flat.length && open(flat[next]); next += 1) {
      const tail = dayTail(flat[next]);
      if (!tail) break;
      days.push({ key: flat[next].key, form: tail, sentence: flat[next].sentence.index });
      index = next;
    }
  }
  if (refusedUpTo >= 0) unclean();
  for (const entry of days) if (entry.sentence > refusedUpTo) addDay(read, entry.key, entry.form);
  for (const entry of others) {
    if (entry.sentence <= refusedUpTo) continue;
    read.otherDays.add(entry.key);
    if (entry.calendar) read.calendar.add(entry.key);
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

// Whether the message is only the question about the day: next to it only
// greetings, thanks, polite words, the days, the person's choices of the
// day's parts and their own ask for their mail or tasks. Only then are the
// tasks and today's mail read with the day's events; next to anything else
// only the events of the asked days are („Какво ми е деня днес? После ще
// пиша имейл на шефа.“, „Какво имам утре с Иван?“; fifth review 04.12).
export function myDayIsWhole(message, { offer = false, asked = false, whole = message } = {}) {
  const mode = offer ? "offer" : asked ? "asked" : "detector";
  return analyzeDay(typeof whole === "string" ? whole : String(message || ""), mode).whole;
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
// The patterns of the usual questions and offers, for the test that each
// stays small enough for V8 to optimize (patternGroups).
export const DAY_PATTERNS = Object.freeze([...DAY_QUESTION.patterns, ...DAY_HEAD.patterns, ...DAY_OFFER.patterns, WEAK_DAY]);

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
