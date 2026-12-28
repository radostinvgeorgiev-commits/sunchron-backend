import assert from "node:assert/strict";
import test from "node:test";

import {
  closingOffer,
  detectCapabilityRequests,
  readPlainWordsPlan,
  shortContinuation,
  withPlainWordsRequests,
} from "../src/routes/chat.js";
import { DAY_PATTERNS, DAY_WORD_LISTS, isCalendarReadRequest, myDaysAsked } from "../src/services/calendarService.js";
import {
  asksForOwnMail,
  excludesMail,
  excludesTodos,
  isOnlyOwnChoices,
  leftAfterOwnChoices,
  onlyDayParts,
  sofiaNow,
  withoutOwnChoices,
} from "../src/services/plainIntentService.js";
import { isAgreementLeft } from "../src/services/shortYes.js";

// The fourth review of „Моят ден“ (04.12): 35 confirmed findings, each with
// the messages that showed it. Every message goes through the site chat (the
// reader's plan over the tool detector with the tool list) and the connector
// (the detector alone), with the reader answering nothing, no action, the
// calendar or the tasks.

const today = sofiaNow().date;
const shift = (days) => new Date(Date.parse(`${today}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const tomorrow = shift(1);
const intent = (action) => ({
  action,
  recipient: "",
  recipientName: "",
  subject: "",
  body: "",
  title: "",
  date: "",
  time: "",
  query: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  taskText: "",
  taskDate: "",
  picture: "",
  durationMinutes: 0,
});
const READERS = Object.freeze({ null: null, none: intent("none"), cal: intent("calendar.read"), todos: intent("todos.read") });

// A read as [capability, its day, „day“ for the day's mail, or the search].
const shape = (requests) =>
  requests
    .map(({ capability, input }) => [capability, input?.date || (input?.day === true ? "day" : (input?.query ?? null))])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const readsOnly = (requests) => shape(requests.filter(({ capability }) => capability.endsWith(".read")));
const sorted = (list) => [...list].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const DAY = sorted([["calendar.read", today], ["todos.read", null], ["mail.read", "day"]]);
const DAY_NO_MAIL = sorted([["calendar.read", today], ["todos.read", null]]);
const TOMORROW = sorted([["calendar.read", tomorrow], ["todos.read", null]]);
const dayOf = (message) => (/утре|tomorrow|tmrw|tomorow/iu.test(message) ? TOMORROW : DAY);
// Next to anything else the day reads only its events (fifth review 04.12).
const eventsOf = (message) => [["calendar.read", /утре|tomorrow|tmrw|tomorow/iu.test(message) ? tomorrow : today]];

// The reads of a message on each path: "site/<reader>" and "connector".
async function paths(message, readers = Object.keys(READERS), { reads = false } = {}) {
  const view = reads ? readsOnly : shape;
  const site = detectCapabilityRequests(message, { toolInventory: true });
  const out = { connector: view(detectCapabilityRequests(message)) };
  for (const name of readers) {
    const plan = await readPlainWordsPlan({ message, read: async () => READERS[name], apiKey: "k" });
    out[`site/${name}`] = view(withPlainWordsRequests(plan, site));
  }
  return out;
}

async function expectEvery(message, expected, readers, options) {
  for (const [path, got] of Object.entries(await paths(message, readers, options))) {
    assert.deepEqual(got, expected, `${message} [${path}]`);
  }
}

test("the person's „no“ to the mail or the tasks holds wherever they say it", async () => {
  for (const message of [
    "Какво ми е деня днес, като изключим пощата?",
    "Какво имам днес? Пощата не ме интересува.",
    "Какво ми е деня днес? Пощата после.",
    "Какво ми е деня днес? Пропусни пощата.",
    "Как ми е денят днес? Пощата не я пипай.",
    "Как ми е денят днес? Пощата я проверих сутринта.",
    "Какво ми е деня днес, но пощата не.",
    "Какво ми е деня днес? Остави пощата.",
    "Какво ми е деня днес, пощата не ми трябва",
    "Какво ми е деня днес? Писмата ще ги видя после.",
    "Какво ми е деня днес? Не искам да чета пощата.",
    "Какво ми предстои днес? Имейлите ги видях.",
    "Какво имам днес? Писмата ги прочетох вече.",
    "Какво ми е деня днес? Пощата няма нужда.",
    "kakvo imam dnes? poshtata ne me interesuva",
    "Какво ми е деня днес? Без пощата.",
    "Какво ми е деня днес? Не ми чети пощата.",
    "Какво имам днес? Без писма моля.",
    "Какво ми е деня днес?\nБез поща.",
    "Какво имам днес. Без имейли.",
    "Какво ми е деня днес? Не ми показвай писмата.",
    "Какво имам днес? Без пощата, само срещите и задачите.",
    "What do I have today? Don't read my mail.",
    "What's my day like? No emails please.",
    "What do I have today? Skip the email.",
    "kakvo mi e denq dnes? bez poshta",
    "Моят ден. Без пощата, моля.",
    "Покажи ми деня ми; без имейли",
    "Какво имам днес? Само без писмата.",
  ]) {
    await expectEvery(message, DAY_NO_MAIL);
  }
  for (const message of ["Какво имам днес? Само срещите.", "Какво имам днес — само календара, не пощата"]) {
    await expectEvery(message, [["calendar.read", today]]);
  }
  for (const message of ["Какво имам днес? Без задачите.", "Моят ден днес. Без задачите."]) {
    await expectEvery(message, sorted([["calendar.read", today], ["mail.read", "day"]]));
  }
  // „Освен … , и …“ asks for the mail too; a „no“ to some of the letters
  // keeps the read; „не пропускай“ is no „no“.
  for (const message of [
    "Освен пощата ми, кажи ми и какво имам днес",
    "Освен имейлите ми, покажи и срещите ми днес",
    "Покажи пощата ми без писмата от банката",
    "Провери пощата ми освен писмата от LinkedIn",
    "Покажи ми пощата ми, без да ми четеш писмата на глас",
    "Не пропускай пощата",
    "Пощата не се отваря",
    "Пощата не ми показва нови писма",
  ]) {
    assert.equal(excludesMail(message), false, message);
  }
  for (const message of ["Покажи ми задачите ми без задачите за работа", "Освен задачите ми, покажи ми и календара"]) {
    assert.equal(excludesTodos(message), false, message);
  }
  const besides = detectCapabilityRequests("Освен пощата ми, кажи ми и какво имам днес", { toolInventory: true });
  assert.ok(besides.some(({ capability, input }) => capability === "mail.read" && !input?.day));
  assert.deepEqual([...onlyDayParts("Без пощата, само срещите и задачите")].sort(), ["calendar", "todos"]);
  assert.equal(onlyDayParts("Какво имам днес? Само това ли?"), null);
  assert.equal(withoutOwnChoices("Какво ми е деня днес? Пощата после.").replace(/\s+/gu, " "), "Какво ми е деня днес? .");
});

test("mail named in another request is no ask for the person's mail; the day next to it reads its events", async () => {
  for (const message of [
    "Какво ми е деня днес? После ще пиша имейл на шефа.",
    "Какво имам днес? Трябва да пратя писмо на банката.",
    "Какво ми е деня днес? И напиши мейл на Мария, че закъснявам.",
  ]) {
    assert.equal(asksForOwnMail(message), false, message);
    await expectEvery(message, eventsOf(message), ["none", "cal", "todos"], { reads: true });
  }
  for (const message of ["Какво ми е деня днес. покажи пощата ми", "Имам ли нови писма днес?", "What's in my inbox today?"]) {
    assert.equal(asksForOwnMail(message), true, message);
  }
});

test("a request for the tasks or the mail reads only that, whatever it is for", async () => {
  for (const message of [
    "Покажи ми отворените задачи, после ще мисля за деня ми",
    "Покажи задачите ми. Искам да си планирам деня ми.",
  ]) {
    await expectEvery(message, [["todos.read", null]], ["null", "none", "todos"]);
  }
  const plan = await readPlainWordsPlan({
    message: "Покажи ми задачите, за да си организирам деня ми",
    read: async () => READERS.todos,
    apiKey: "k",
  });
  assert.deepEqual(shape(plan.requests), [["todos.read", null]]);
  for (const message of ["Провери пощата ми, за да си планирам деня ми", "Покажи ми днешните писма, после ще видя как ми е денят"]) {
    for (const [path, got] of Object.entries(await paths(message, ["null", "none"]))) {
      assert.ok(!got.some(([capability, day]) => capability === "todos.read" || day === today), `${message} [${path}]`);
    }
  }
  // „Какво имам днес да платя?“ asks about the tasks: never the mail, unless
  // the reader takes it for the calendar.
  for (const message of ["Какво имам днес да платя?", "Какво ми предстои днес да купя?", "Покажи ми списъка за деня ми"]) {
    for (const [path, got] of Object.entries(await paths(message, ["null", "none", "todos"]))) {
      assert.ok(!got.some(([capability]) => capability === "mail.read"), `${message} [${path}]`);
    }
  }
});

test("„Използвай инструментите“ before a day question reads the day; a question about the tools does not", async () => {
  for (const message of [
    "Използвай инструментите и ми кажи какво имам днес",
    "Използвай инструментите, какво ми е деня днес?",
    "Използвай инструментите: какво имам днес?",
    "Използвай наличните инструменти и ми направи преглед на деня ми",
    "Използвай инструментите си и ми кажи как изглежда денят ми днес",
    "Използвай инструментите и ми покажи какво имам утре",
    "Пускам ти инструментите: какво имам днес?",
    "Използвай инструментите и провери какво ми предстои днес",
    "Използвай инструментите. Какво имам днес?",
    "Use your tools and tell me what I have today",
  ]) {
    await expectEvery(message, dayOf(message), ["null", "none", "cal"], { reads: true });
  }
  // The calendar's own tools named: its events.
  await expectEvery(
    "Използвай инструментите за календара и ми кажи какво имам днес",
    [["calendar.read", today]],
    ["null", "none", "cal"],
    { reads: true },
  );
  assert.deepEqual(shape(detectCapabilityRequests("Кои инструменти можеш да ползваш за моя ден?", { toolInventory: true })), []);
});

test("the usual questions about the day read it, also with a word around them", async () => {
  for (const message of [
    // Busy questions with „ли“ after the word (F5).
    "Денят ми е натоварен ли днес?",
    "Денят ми е свободен ли утре?",
    "Денят ми е пълен ли?",
    "Моят ден днес е натоварен ли?",
    // Other orders and times of the day (F8).
    "денят ми какъв е днес",
    "деня ми днес какво е",
    "днес как ми е денят",
    "Как изглежда моят ден днес?",
    "Моят ден днес какъв е?",
    "Днес как изглежда денят ми?",
    "Утре какъв ми е денят?",
    "Денят ми утре как изглежда?",
    "Денят ми как е днес?",
    "Какъв е моят ден утре?",
    "Как ще ми е денят утре?",
    "Какво ми е деня днес по-точно?",
    "Какво имам днес до обяд?",
    "Какво имам днес след обяд?",
    "Какво имам утре по обед?",
    "Какво имам днес през деня?",
    "Какво имам днес след работа?",
    "Какво имам днес в офиса?",
    "Какво имам днес по-късно?",
    "Какво имам утре рано сутринта?",
    "Какво ми предстои днес до края на деня?",
    "What do I have today at work?",
    "What do I have today after lunch?",
    "What do I have tomorrow before noon?",
    "How's my day looking for meetings?",
    // A greeting, an address or a laugh around the question (R1, M2).
    "какво имам днес брат",
    "какво имам днес благодаря предварително",
    "Какво ми е денят днес бе човек",
    "какво ми е деня днес xD",
    "какво ми е деня днез",
    "какво имам днес в 15ч",
    "какво имам днес между 2 и 4",
    "може ли да ми кажеш какво имам днес по график",
    "я кажи ми какво имам днес",
    "дай да видим какво имам днес",
    "нека видим какво имам днес",
    "ще ми кажеш ли какво имам днес",
    "би ли проверил какво имам днес",
    "само ми кажи какво имам днес",
    "ок дсаваи какво имам днес",
    "трябва ми да знам какво ми предстои днес",
    "добро утро скъпи какво имам днес",
    "Новариум какво имам днес",
    "Какво ме чака днес брат",
    "имам ли нещо важно за днес",
    "имам ли нещо следобед",
    "здрасти как си какво ме чака днес",
    "искам да знам какво ме чака днес за да се подготвя",
    "имам ли нещо днес следобед защото искам да изляза",
    "whats my day lookin like",
    "could you check my day",
    "what do I have later today",
    "what do i have tmrw",
    // New words (M1) and Latin letters (M4).
    "Какво ме очаква днес?",
    "Какво ме очаква утре?",
    "какво още имам днес",
    "какво важно имам днес",
    "как изглежда утрешният ми ден",
    "кво ше имам утре",
    "what does tomorrow look like",
    "zdravei kakvo imam dnes",
    "kak izglejda denqt mi",
    "pokaji mi denq mi",
    "kakuv mi e denqt dnes",
  ]) {
    await expectEvery(message, dayOf(message), ["null", "none"], { reads: true });
  }
  // Two days in one question (P1rec).
  for (const message of ["какво имам днес и какво утре", "какво имам днес? ами утре?", "днес и утре какво имам"]) {
    await expectEvery(message, sorted([...DAY, ["calendar.read", tomorrow]]), ["null", "none"], { reads: true });
  }
  // Other spellings of tomorrow read tomorrow; a date or a holiday reads the
  // calendar, not today (W1).
  for (const message of ["what's my day like tmrw", "what's my day like tommorow", "what's my day like 2moro"]) {
    await expectEvery(message, TOMORROW, ["null", "none"], { reads: true });
  }
  for (const message of [
    "what's my day like on dec 5",
    "what's my day like on the 5th",
    "what's my day like in 3 days",
    "what's my day like on christmas",
    "what's my day like the day after",
  ]) {
    for (const [path, got] of Object.entries(await paths(message, ["null", "none"], { reads: true }))) {
      assert.deepEqual(got, [["calendar.read", null]], `${message} [${path}]`);
    }
  }
});

test("a day question next to other words or another request still reads the day's events", async () => {
  for (const message of [
    "Какво имам днес? Трябва да довърша превода на договора.",
    "Какво имам днес? Имам среща на тема бюджет.",
    "Какво ми предстои утре? Имам изпит по граматика.",
    "Как ми е денят днес? И как работи функцията за напомняния?",
    "Какво ми е деня днес? Имам среща с преводача.",
    "Какво имам днес? После ми помогни с превода.",
    "Как ми е денят днес? Довечера ще пиша стихотворение.",
  ]) {
    await expectEvery(message, eventsOf(message.split("?")[0]), ["null", "none", "cal"], { reads: true });
  }
  for (const message of [
    "Какво имам днес и колко е часът?",
    "Кажи ми какво имам днес и ми пусни музика",
    "Покажи ми деня ми и ми намери ресторант наблизо",
    "Кажи ми какво имам утре и кога изгрява слънцето",
  ]) {
    const got = shape(detectCapabilityRequests(message, { toolInventory: true }));
    for (const part of eventsOf(message)) assert.ok(got.some((read) => JSON.stringify(read) === JSON.stringify(part)), message);
    assert.ok(!got.some(([capability, day]) => capability === "todos.read" || day === "day"), message);
  }
});

test("questions about something else, answers, conditions and quoted texts read nothing", async () => {
  for (const message of [
    // What to do now (P1).
    "Компютърът ми не се включва, какво трябва да направя сега?",
    "Добре, какво трябва да направя сега?",
    "Изтрих кеша и рестартирах. Какво имам сега?",
    "Обнових приложението, сега какво имам?",
    "Подадох документите за виза, какво ми предстои сега",
    "kakvo tryabva da napravya sega",
    // What awaits the person (P2).
    "Какво ме чака, ако карам без винетка?",
    "Записах се на курс по шофиране, какво ми предстои?",
    "Получих призовка от съда, какво ме чака?",
    "Утре имам интервю. Какво ме чака?",
    "Гледай ми на кафе. Кажи ми какво ме чака.",
    "Ко ме чака",
    "Утре е Никулден, имам ли свободен ден?",
    // An answer to small talk (P5) and their own answer (P9).
    "Денят ми? Добре, мерси. А ти?",
    "Моят ден? Ами добре.",
    "Денят ми? Ок.",
    "Моят ден? Петък!",
    "Моят ден? На 6 декември.",
    "My day? So so.",
    "Denyat mi? Dobre, mersi. A ti?",
    "Как ми е денят? Добре, а ти?",
    "Какъв ми е денят? Тежък.",
    "Какво имам днес? Нищо особено, просто почивка.",
    // How they feel (P6).
    "Не знам какво имам днес, цял ден ми се спи",
    "Пак ме боли главата, не знам какво имам сега.",
    "Знаеш ли какво имам днес? Рожден ден!",
    "Мама е в болница, не знам какво ме чака",
    "ne znam kakvo imam dnes",
    // A condition or a role (P7).
    "Ако ставам в 5 сутринта, как ще изглежда денят ми?",
    "Колко натоварен е денят ми, ако взема още един проект?",
    "Какво трябва да направя днес, за да ми одобрят визата?",
    "Планирай ми деня, все едно съм на почивка в Рим",
    "If I wake up at 5am, what will my day look like?",
    "As a new nurse, what will my day look like?",
    "Walk me through my day, as if I were a CEO.",
    "What will my day-to-day look like?",
    // A quoted text, a text to work on, or a story to sum up (P8).
    "План за деня:\n9:00 закуска\n10:00 разходка в парка\nКак ти се струва?",
    "Програма за деня: 9:00 закуска, 10:00 разходка. Как ти се струва?",
    "Приятелка ми писа:\nКакво ме чака днес?\nКакво да ѝ отговоря?",
    "Песента започва така:\nКакво ме чака днес\nслънце или дъжд\nКой я пее?",
    "Подготвям въпроси за адвоката:\n1. Какво ме чака?\n2. Колко ще струва?",
    "Какво имам днес? Как ще кажеш това на английски?",
    "Summarize my day. I had 3 meetings, then lunch, then the gym.",
    "How does my day look to you? I woke up at 6, worked 10 hours and slept at 2.",
  ]) {
    for (const [path, got] of Object.entries(await paths(message, ["null", "none"]))) {
      assert.deepEqual(got, [], `${message} [${path}]`);
    }
  }
});

async function yesReads(answer, yes = "да") {
  const turns = [
    { role: "user", content: "здравей" },
    { role: "assistant", content: answer },
  ];
  const continuation = shortContinuation(yes, turns);
  const detected = detectCapabilityRequests(continuation.task, { toolInventory: true, trustedContinuation: Boolean(continuation.step) });
  const out = [];
  for (const name of ["none", "null", "cal"]) {
    const plan = await readPlainWordsPlan({
      message: yes,
      task: continuation.task,
      step: continuation.step,
      turns,
      read: async () => READERS[name],
      apiKey: "k",
    });
    out.push([name, readsOnly(withPlainWordsRequests(plan, detected))]);
  }
  return out;
}

test("a short yes to the agent's offer of the day reads the day, in the agent's many words", async () => {
  for (const offer of [
    "Да видим ли деня ти?",
    "Да погледнем ли деня ти?",
    "Да проверим ли деня ти?",
    "Искаш ли да погледнем заедно деня ти?",
    "Да ти покажа ли отново деня ти днес?",
    "Искаш ли да ти покажа деня ти днес още веднъж?",
    "Да ти покажа ли деня ти до обяд?",
    "Искаш ли да ти кажа какъв ти е денят днес?",
    "Да ти кажа ли как ти е денят?",
    "Да ти дам ли обзор на деня ти?",
    "Искаш ли да планираме деня ти?",
    "Искаш ли да прегледаме деня ти заедно?",
    "Искаш ли да ти кажа какво има в деня ти днес?",
    "Да хвърля ли един поглед на деня ти?",
    "Искаш ли подробен преглед на деня ти?",
    "Искаш ли да видиш деня ти по часове?",
    "Искаш ли да ти кажа как ще мине денят ти?",
    "Да започнем ли с преглед на деня ти?",
    "Да ти покажа ли целия ти ден?",
    "Да видим ли какво ти предстои днес?",
    "Да погледна ли какво имаш днес?",
    "Да ти обобщя ли деня?",
    "Искаш ли да ти подредя деня?",
    "Искаш ли да видиш днешния си ден?",
    "Искаш ли да видиш какво те очаква днес?",
    "Да ти пусна ли сутрешния брифинг за днес?",
    "Want me to show you what's on today?",
    "Want a quick rundown of your day?",
    "Would you like a summary of your day?",
    "Want me to brief you on your day?",
  ]) {
    const answer = `Здравей!\n\n${offer}`;
    assert.equal(closingOffer(answer), offer);
    for (const yes of ["да", "добре"]) {
      for (const [name, got] of await yesReads(answer, yes)) assert.deepEqual(got, DAY, `${offer} / ${yes} / ${name}`);
    }
  }
  for (const [name, got] of await yesReads("Здравей!\n\nДа погледна ли деня ти утре?")) {
    assert.deepEqual(got, TOMORROW, name);
  }
  // A day with another day's calendar is one offer.
  for (const offer of ["Да ти покажа ли деня ти днес, а после и седмицата?", "Искаш ли да видиш деня ти днес и програмата за петък?"]) {
    for (const [name, got] of await yesReads(`Здравей!\n\n${offer}`)) {
      assert.deepEqual(got, sorted([...DAY, ["calendar.read", null]]), `${offer} / ${name}`);
    }
  }
  for (const next of ["Следва: да видим какъв ти е денят днес.", "Следва: да проверим деня ти днес."]) {
    for (const [name, got] of await yesReads(`Готово.\n\n${next}`)) assert.deepEqual(got, DAY, `${next} / ${name}`);
  }
});

test("a short yes to an offer to explain, to imagine a day or to tell the agent's own day reads nothing", async () => {
  for (const [answer, yes] of [
    ["Разбирам. Глобата се удвоява след 14 дни.\n\nИскаш ли да ти кажа какво те чака, ако не я платиш до края на месеца?", "да"],
    ["Трябват ти медицинско, курс и два изпита.\n\nИскаш ли да ти разкажа какво ти предстои, стъпка по стъпка?", "добре"],
    ["Поздравления за бременността!\n\nДа ти разкажа ли какво ти предстои?", "да"],
    ["Съжалявам.\n\nДа ти кажа ли какво те чака?", "да"],
    ["Призовката те кани да се явиш в съда.\nСледва: да ти кажа какво те чака, ако не се явиш.", "да"],
    ["Получих снимката.\n\nИскаш ли да ти покажа какво имаш сега, преди да продължим?", "да"],
    ["Добра идея! Ставането в 5 дава повече време.\n\nИскаш ли да ти покажа как ще изглежда денят ти, ако ставаш в 5?", "да"],
    ["Лъвовете са смели и щедри.\n\nИскаш ли кратко резюме на деня ти, според звездите?", "да"],
    ["Congratulations!\n\nWant me to walk you through your day, as a new nurse?", "yes"],
    ["Great idea.\n\nShould I show you your day, if you woke up at 5?", "yes"],
    ["Аз съм аватар, но днес си говорих с много хора.\n\nИскаш ли да ти разкажа за моят ден?", "да"],
    ["Добре, благодаря!\n\nИскаш ли да ти покажа моят ден?", "да"],
  ]) {
    for (const [name, got] of await yesReads(answer, yes)) assert.deepEqual(got, [], `${answer} / ${name}`);
  }
  // The site's „Моят ден“ in quotes is the person's day.
  for (const [name, got] of await yesReads("Здравей!\n\nИскаш ли да ти покажа „Моят ден“?")) assert.deepEqual(got, DAY, name);
});

// The words around a question are read in one pass: no phrase may be made of
// other words of its list, or a long run of them takes exponential time
// (fourth review 04.12: „Моят ден, и и и … x“ held the server for seconds).
test("the word lists around a day question are read in one pass", () => {
  for (const [name, list] of Object.entries(DAY_WORD_LISTS)) {
    const words = new Set(list);
    for (const entry of words) {
      const pieces = entry.split(" ");
      if (pieces.length > 1) assert.ok(!pieces.every((piece) => words.has(piece)), `${name}: „${entry}“`);
    }
  }
  const all = [...new Set(Object.values(DAY_WORD_LISTS).flat())];
  for (const word of all) {
    const run = Array(40).fill(word).join(" ");
    for (const message of [
      `Моят ден, ${run} x`,
      `какво имам днес ${run} x`,
      `${run} какво имам днес x`,
      `Искаш ли да ти покажа деня ти ${run} x?`,
    ]) {
      const started = performance.now();
      detectCapabilityRequests(message, { toolInventory: true });
      detectCapabilityRequests(message, { offer: true });
      const took = performance.now() - started;
      assert.ok(took < 100, `${JSON.stringify(message.slice(0, 40))}: ${Math.round(took)} ms`);
    }
  }
});

// A long run of spaces is split once (fourth review 04.12: 6000 spaces took
// 100 ms in the day words alone).
test("a long run of spaces costs the day words nothing", () => {
  for (const space of [" ", "\t", " ", "　"]) {
    for (const head of ["какво имам днес", "what's my day", "x"]) {
      const message = `${head}${space.repeat(5980)}x`;
      const started = performance.now();
      myDaysAsked(message, today);
      isCalendarReadRequest(message);
      myDaysAsked(message, today, { offer: true });
      const took = performance.now() - started;
      assert.ok(took < 40, `${JSON.stringify(head)} + ${JSON.stringify(space)}: ${Math.round(took)} ms`);
    }
  }
});

// The fifth review of „Моят ден“ (04.12): the whole day (its events, the open
// tasks and today's mail) only when the message is the question about the day
// alone; next to anything else only the asked day's events; and nothing for
// a question the person does not ask of the avatar.

test("a question the person does not ask of the avatar reads nothing", async () => {
  for (const message of [
    // They take it back, or say they know their day.
    "Не ми казвай, какво имам днес!",
    "Не искам да знам, какво ме чака утре.",
    "Знам, какво имам днес, не се притеснявай.",
    "Помня, какво имам днес.",
    "Какво имам днес? Шегувам се.",
    "Какво имам днес? Абе, остави.",
    "Какво имам днес? Не, всъщност знам.",
    "What do I have today? Just kidding.",
    "What's my day like? Never mind.",
    "kakvo imam dnes? zabravi",
    // The question is the object of another verb.
    "Страх ме е, какво ме чака днес.",
    "Нормално ли е да се притеснявам, какво ме чака утре?",
    "Приятелят ми ме пита, какво имам днес. Как да му откажа учтиво?",
    "Има ли приложение, което да ми казва, какво имам днес?",
    "Ще ти разкажа, какво ми предстои утре.",
    "Ето, какво имам днес.",
    "Как да кажа на шефа, какво имам днес?",
    "Откъде знаеш, какво имам днес?",
    "Знаеш ли, какво имам днес? Рожден ден!",
    "Не знам, какво имам днес, цял ден ми се спи.",
    // An exclamation, or what is wrong with them today.
    "Боже, какво ме чака днес!",
    "Какъв ми е денят днес, ужас!",
    "Ох, какво ме чака днес...",
    "Какво имам днес, че толкова ме боли главата?",
    "Какво имам днес че не мога да се събудя",
    // Their own answer or their own list.
    "Как ми е денят? Много добре, благодаря.",
    "Какво имам днес: зъболекар в 10, пазар и фитнес. Помогни ми да си разпределя времето.",
    // What awaits them somewhere is no question to their calendar.
    "Какво ме чака днес в болницата?",
    "Как ще изглежда денят ми в новата работа?",
    "Какво ми предстои утре на интервюто?",
  ]) {
    for (const [path, got] of Object.entries(await paths(message, ["null", "none"]))) {
      assert.deepEqual(got, [], `${message} [${path}]`);
    }
  }
});

test("the day question alone reads the whole day, also after a lead-in, a colon or with a clock time", async () => {
  for (const message of [
    "Кажи ми, какво имам днес.",
    "Не помня, какво имам днес.",
    "Искам да знам, какво имам днес.",
    "Ох, какво имам днес?",
    "Моят ден: какво имам?",
    "Моят ден утре: какво имам?",
    "My day: what do I have?",
    "Какво имам днес след 18:00?",
    "Какво имам днес в 12.30?",
    "Какво имам днес между 10-12?",
  ]) {
    await expectEvery(message, dayOf(message));
  }
});

test("a day question with other words next to it reads the asked day's events", async () => {
  for (const message of [
    "Какво имам днес, че утре заминавам",
    "Какво имам днес, че искам да ходя на фитнес",
    "Какво ме чака утре, че днес съм болен",
    "Какво имам утре в болницата?",
    "What do I have today with John?",
    "Не знам, какво имам днес?",
    "Чудя се, какво имам днес.",
  ]) {
    await expectEvery(message, eventsOf(message.split(",")[0]));
  }
  // Another day's calendar question next to words about today reads that
  // calendar alone.
  for (const message of [
    "Какви срещи имам в петък? Денят ми днес се очертава тежък.",
    "Какво имам в понеделник? Денят ми днес не беше добър.",
  ]) {
    await expectEvery(message, [["calendar.read", null]], ["null", "none", "cal"]);
  }
});

test("the person's choices of the day's parts in their own words", async () => {
  for (const message of [
    "Какво имам днес? Gmail-а после.",
    "Какво имам днес? Пощата ми е ясна.",
    "What's my day today? I've read my emails already.",
    "Какво имам днес? Ни ми чети пощата.",
    "kakvo imam dnes? pochtata ne q pipai",
  ]) {
    await expectEvery(message, DAY_NO_MAIL);
  }
  for (const message of [
    "What do I have today? Never mind my to-dos.",
    "Какво имам днес? Никакви задачи.",
    "Какво имам днес? Задачите не са важни.",
    "Какво имам днес? Задачите ги знам.",
  ]) {
    await expectEvery(message, sorted([["calendar.read", today], ["mail.read", "day"]]));
  }
  // „не я пипай“ after the mail is a „no“ to it.
  for (const [path, got] of Object.entries(await paths("Какво имам днес? Пощата ми е пълна със спам, не я пипай."))) {
    assert.ok(!got.some(([capability]) => capability === "mail.read"), path);
  }
  // „Само пощата ми“ is the person's own ask for their mail: their mail alone.
  await expectEvery("Какво имам днес? Само пощата ми.", [["mail.read", null]]);
  assert.equal(excludesMail("Прочети ми имейлите ми не пропускай нищо"), false);
  assert.equal(asksForOwnMail("Прочети ми имейлите ми не пропускай нищо"), true);
  // A text that names no part of the day is read once, as it is.
  const plain = "Какво имам днес? Само това ли? Без значение.";
  assert.equal(withoutOwnChoices(plain), plain);
  assert.equal(onlyDayParts(plain), null);
  assert.equal(asksForOwnMail("Check my inbox"), true);
  assert.equal(asksForOwnMail("Какво имам днес?"), false);
  assert.equal(isOnlyOwnChoices("Само срещите, моля."), true);
});

test("a yes that picks parts of the offered day reads the day with that choice", async () => {
  const answer = "Здравей!\n\nДа ти покажа ли деня ти днес?";
  for (const [yes, expected] of [
    ["Да, но без пощата", DAY_NO_MAIL],
    ["Yes, but skip the email", DAY_NO_MAIL],
    ["Давай без пощата", DAY_NO_MAIL],
    ["Ок, мерси, без пощата", DAY_NO_MAIL],
    ["Da, bez poshtata", DAY_NO_MAIL],
    ["Да, само срещите", [["calendar.read", today]]],
    ["yes, just the meetings", [["calendar.read", today]]],
    ["Да. Само срещите.", [["calendar.read", today]]],
    ["Да, без поща и задачи", [["calendar.read", today]]],
    ["Да, без задачите", sorted([["calendar.read", today], ["mail.read", "day"]])],
    ["Да, само задачите", [["todos.read", null]]],
    ["Да, само пощата", [["mail.read", "day"]]],
    ["Да, само пощата ми", [["mail.read", null]]],
  ]) {
    for (const [name, got] of await yesReads(answer, yes)) assert.deepEqual(got, expected, `${yes} / ${name}`);
  }
  assert.deepEqual(leftAfterOwnChoices("Да, но без пощата").map((left) => left.trim()), ["Да, но"]);
  assert.equal(isAgreementLeft("Да, но "), true);
  assert.equal(isAgreementLeft("Да, но бързо "), false);
  // A yes with anything else, or a yes to a step that is not the day, is no
  // such choice: the step is the model's to read with it.
  const turns = (text) => [
    { role: "user", content: "здравей" },
    { role: "assistant", content: text },
  ];
  assert.equal(shortContinuation("Да, но на английски", turns(answer)).step, "");
  assert.equal(shortContinuation("Да, но без пощата и прати имейл на Иван", turns(answer)).step, "");
  assert.equal(
    shortContinuation("Да, само срещите", turns("Мога да проверя GitHub и да подготвя промяна. Да продължа ли?")).step,
    "",
  );
});

test("a yes to the agent's offer to tell what awaits the person reads only that day's events", async () => {
  for (const [answer, day] of [
    ["Честито! Това е отговорна професия.\n\nИскаш ли да ти разкажа какво те чака днес?", today],
    ["Рибите са чувствителни и мечтателни.\n\nИскаш ли да ти кажа какво те чака днес?", today],
    ["Успех! Изпитът има две части.\n\nДа ти разкажа ли какво те чака утре?", tomorrow],
  ]) {
    assert.equal(closingOffer(answer), answer.split("\n\n").at(-1));
    for (const [name, got] of await yesReads(answer)) assert.deepEqual(got, [["calendar.read", day]], `${answer} / ${name}`);
  }
});

// V8 stops optimizing a pattern longer than 20 KB, and a test then takes
// about 40 times longer: every pattern of the day questions stays below it,
// and a long message of short lines stays quick (fifth review 04.12: 80 ms).
// The first two reads are not timed: they compile the patterns and the code
// (about 500 ms on a developer's machine). The bound is loose on purpose:
// GitHub's machines, running several test files at once, take up to 6 times
// longer (173 ms where a developer's took 30 ms), and a pattern over 20 KB
// would still take seconds there.
test("the day patterns stay small and a long message of short lines stays quick", () => {
  for (const pattern of DAY_PATTERNS) assert.ok(pattern.source.length < 20 * 1024, `${pattern.source.length}`);
  for (const [head, line] of [
    ["Какво имам днес?\n", "a\n"],
    ["What's my day like today?\n", "a;"],
    ["kakvo imam dnes?\n", "а\n"],
    ["Какво имам днес, а утре?\n", "a;"],
  ]) {
    const message = head + line.repeat(Math.floor((5950 - head.length) / line.length));
    let best = Infinity;
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      detectCapabilityRequests(` ${" ".repeat(run)}${message}`, { toolInventory: true });
      if (run >= 2) best = Math.min(best, performance.now() - started);
    }
    assert.ok(best < 400, `${JSON.stringify(head)}: ${Math.round(best)} ms`);
  }
});
