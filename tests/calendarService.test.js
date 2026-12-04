import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmCalendarEvent,
  extractCalendarConfirmationId,
  formatCalendarEventResult,
  isCalendarReadRequest,
  isCalendarWriteRequest,
  myDayAsked,
  myDayAlsoAsksCalendar,
  myDaysAsked,
  parseCalendarEventDraft,
  prepareCalendarEvent,
} from "../src/services/calendarService.js";

test("recognizes calendar questions without owning a second OAuth flow", () => {
  assert.equal(isCalendarReadRequest("Какво имам в календара?"), true);
  assert.equal(isCalendarReadRequest("Покажи срещите ми."), true);
  assert.equal(isCalendarReadRequest("Как работи GitHub?"), false);
});

// Item 3, fix 3 (Team 2's live probe 28.11: „какво ми е деня днес“ got „нямам
// актуална проверка на календара“): the person's day in their own words.
test("the person's day in their own words reads the calendar; other things and greetings do not", () => {
  for (const words of [
    "какво ми е деня днес",
    "КАКВО МИ Е ДЕНЯ ДНЕС",
    "Какво ми е денят утре?",
    "как ми е денят",
    "моят ден",
    "какво имам днес",
    "каво имам утре",
    "кво ми предстои тази седмица",
    "какво имам в петък",
    "what's my day",
    "What do I have today?",
    "моят ден днес",
    "покажи ми деня ми",
    // More ways to ask (review 04.12): a verb, a plan, a greeting or „моля“
    // with the bare words, Latin letters.
    "провери деня ми днес",
    "план за деня ми",
    "ок моят ден днес",
    "моят ден за утре",
    "Добро утро, моят ден",
    "Добро утро! Моят ден днес",
    "моят ден днес моля",
    "искам да видя деня ми",
    "деня ми за днес",
    "moyat den dnes molya",
    "kakvo mi e denya dnes",
    // Second review 04.12: more bare words, a request word, a time of day.
    "Направи ми преглед на деня ми",
    "Подготви ме за деня ми",
    "Искам деня ми за днес",
    "к'во ми е деня днес",
    "Моят ден 🙂",
    "Добро утро ☀️ моят ден",
    "Хайде моят ден",
    "моят ден днес благодаря",
    "деня ми днес ако обичаш",
    "Моят ден: днес",
    "моят ден днес накратко",
    "моят ден утре сутринта",
    "моят ден днес и утре",
    // A week, a weekday or a date in English too (the calendar, not one day).
    "What do I have this week?",
    "what do I have on monday",
    "What's my day like on Friday?",
    "What's my day been like?",
    "How is my day shaping up?",
  ]) {
    assert.equal(isCalendarReadRequest(words), true, words);
  }
  for (const words of [
    "каво имам в пошата днес покажи ми последните мейли",
    "какво имам днес в пощата",
    "какви задачи имам днес",
    "какво ми е денят днес със задачите",
    "добър ден",
    "Добър ден ми е днес",
    "денят беше дълъг",
    // How the day goes, not a question about it (04.12).
    "денят ми беше тежък",
    "моят ден мина добре",
    "днес ми е ден за почивка",
    "my day was long",
    "денят ми мина",
    "денят ми е тежък, какво да правя",
    // Small talk to the agent, not the person's day (review 04.12: it read
    // the person's mail).
    "Как ти е денят?",
    "Здравей! Как ти е денят?",
    "What's my day rate?",
    // How the day goes, with no comma before the question (second review
    // 04.12: these read the whole day with the mail).
    "денят ми е тежък какво да правя",
    "кажи ми нещо хубаво денят ми е тежък",
    "денят ми беше тежък разкажи ми виц",
    "моят ден започна зле как да се успокоя",
    "днес ми е ден за почивка нали?",
    "Моят ден беше дълъг а твоят?",
    "Кога ми е денят за отпуск?",
    "denyat mi beshe tezhak kakvo da pravya",
    "моят ден мина добре как си",
    "денят ми беше супер а твоят?",
    // Another of the person's things, also in Latin letters.
    "какво имам днес в Google Drive",
    "kakvo imam dnes v drive",
    "kakvo imam dnes v inbox-a ot ivan",
    "какво имам да кажа",
    "запиши ми среща утре в 10 с иван в календара",
  ]) {
    assert.equal(isCalendarReadRequest(words), false, words);
  }
});

// The day each question asks for, and the agent's own offer, whose „ти“ is
// the person („Да ти покажа ли деня ти днес?“): read as the day only when it
// is the agent's offer or step.
test("the day asked for, and the agent's offer of the day", () => {
  const today = "2026-12-04";
  assert.equal(myDayAsked("какво ми е деня днес", today), today);
  assert.equal(myDayAsked("kakvo mi e denya dnes", today), today);
  assert.equal(myDayAsked("моят ден за утре", today), "2026-12-05");
  assert.equal(myDayAsked("какво имам вдругиден", today), "2026-12-06");
  assert.equal(myDayAsked("Добро утро! Моят ден днес", today), today);
  assert.equal(myDayAsked("какво ми е деня днес", "днес"), "");
  for (const offer of ["Да ти покажа ли деня ти днес?", "да ти покажа деня ти днес.", "Искаш ли да видиш какво ти предстои утре?"]) {
    assert.equal(myDayAsked(offer, today), "", offer);
    assert.notEqual(myDayAsked(offer, today, { offer: true }), "", offer);
  }
  assert.equal(myDayAsked("Искаш ли да видиш какво ти предстои утре?", today, { offer: true }), "2026-12-05");
  // The agent's small talk offers nothing (second review 04.12: a „Добре“
  // after it read the person's mail).
  for (const talk of [
    "Как ти е денят?",
    "Как мина денят ти?",
    "Какъв е твоят ден?",
    "Как е твоят ден?",
    "Какво ти предстои днес?",
    "кажи ми как мина денят ти.",
    "How's your day going?",
    "What's your day like?",
  ]) {
    assert.equal(myDayAsked(talk, today, { offer: true }), "", talk);
  }
  assert.equal(myDayAsked("Want me to go over your day?", today, { offer: true }), today);
  // Every day asked for: „днес и утре“ both, „другиден“ and „след утре“ the
  // day after tomorrow; a date or a weekday is the calendar, not one day.
  assert.deepEqual(myDaysAsked("какво имам днес и утре", today), [today, "2026-12-05"]);
  assert.deepEqual(myDaysAsked("kakvo imam dnes i utre", today), [today, "2026-12-05"]);
  assert.deepEqual(myDaysAsked("какво имам утре и вдругиден", today), ["2026-12-05", "2026-12-06"]);
  assert.deepEqual(myDaysAsked("какво ми е деня другиден", today), ["2026-12-06"]);
  assert.deepEqual(myDaysAsked("какво ми е деня след утре", today), ["2026-12-06"]);
  assert.deepEqual(myDaysAsked("What's my day the day after tomorrow?", today), ["2026-12-06"]);
  assert.deepEqual(myDaysAsked("Какъв ми е денят на 10 декември?", today), []);
  assert.deepEqual(myDaysAsked("какво ми е деня в петък", today), []);
  // „Сутрешен“ holds no „утре“; „утрешния“ and „днеска“ are whole day words.
  assert.deepEqual(myDaysAsked("Сутрешен преглед: моят ден", today, { asked: true }), [today]);
  assert.deepEqual(myDaysAsked("Сутрешен преглед: моят ден днес", today, { asked: true }), [today]);
  assert.deepEqual(myDaysAsked("Моят ден утре сутринта", today), ["2026-12-05"]);
  assert.deepEqual(myDaysAsked("Моят ден днеска", today), [today]);
  // Every part that asks, and a list of days after a comma (Codex review 04.12).
  assert.deepEqual(myDaysAsked("какво имам днес, утре и вдругиден", today), [today, "2026-12-05", "2026-12-06"]);
  assert.deepEqual(myDaysAsked("какво ми е деня днес? а утре?", today), [today, "2026-12-05"]);
  assert.deepEqual(myDaysAsked("какво имам днес. какво имам утре", today), [today, "2026-12-05"]);
  assert.deepEqual(myDaysAsked("what do I have today, tomorrow?", today), [today, "2026-12-05"]);
  assert.deepEqual(myDaysAsked("какво имам днес, пощата и утре", today), [today]);
  // „Без поща“ names no other thing: the day is still asked.
  assert.deepEqual(myDaysAsked("какво ми е деня днес без поща", today), [today]);
  assert.equal(myDayAlsoAsksCalendar("Какво имам днес, а в петък?"), true);
  assert.equal(myDayAlsoAsksCalendar("моят ден днес, 4 декември"), true);
  assert.equal(myDayAlsoAsksCalendar("какво имам днес, утре и вдругиден"), false);
  assert.equal(myDayAlsoAsksCalendar("какво имам в петък"), false);
  // A past day is the calendar's, never today's whole day.
  assert.deepEqual(myDaysAsked("моят ден вчера", today, { asked: true }), []);
  assert.deepEqual(myDaysAsked("какво ми беше деня вчера?", today, { asked: true }), []);
  assert.deepEqual(myDaysAsked("What's my day yesterday?", today, { asked: true }), []);
  assert.equal(isCalendarReadRequest("моят ден вчера"), true);
  assert.equal(isCalendarReadRequest("денят ми вчера беше тежък"), false);
  // With the plain-words reader's request the day words need no question.
  assert.equal(myDayAsked("моят ден днес 🙂", today), today);
  assert.equal(myDayAsked("денят ми беше тежък", today, { asked: true }), "");
  // A question about the tools reads only the calendar's own words.
  assert.equal(isCalendarReadRequest("Кои инструменти можеш да ползваш за моя ден?", { day: false }), false);
  assert.equal(isCalendarReadRequest("Използвай инструментите за календара", { day: false }), true);
});

// Second review 04.12: the greeting words before „моят ден“ took 2^k tries
// (a 4000-character message held the server for over a second).
test("a long message of greetings and day words is read at once", () => {
  const part = "окей".repeat(17) + " моят ден x";
  let message = part;
  while ((message + ", " + part).length <= 6000) message += ", " + part;
  const started = performance.now();
  myDayAsked(message, "2026-12-04");
  isCalendarReadRequest(message);
  myDayAsked(`${"окей ".repeat(1100)}моят ден x`, "2026-12-04");
  assert.ok(performance.now() - started < 200, `${Math.round(performance.now() - started)} ms`);
});

// Third review 04.12: day words anywhere with a question word anywhere read
// the whole day and today's mail for a statement, a text or a question about
// something else, while the usual short questions read nothing. A part now
// asks about the day only in one of the usual ways, from its first word to
// its last.
test("only a question or a request about the day reads it; statements, texts and other questions do not", () => {
  const today = "2026-12-04";
  for (const words of [
    "какво имам за днес",
    "днес какво имам",
    "какво ме чака днес",
    "имам ли нещо днес",
    "какво имам довечера",
    "какво ми предстои",
    "Какво имам днес да правя?",
    "Какво трябва да свърша днес?",
    "Какво е планирано за днес?",
    "моят ден — какво имам?",
    "Обобщи ми деня",
    "Подготви ми деня",
    "подреди деня ми",
    "Брифинг за деня",
    "Как ми изглежда денят?",
    "Колко натоварен е денят ми днес?",
    "Имам ли свободно време в деня ми днес?",
    "Натоварен ли е денят ми днес?",
    "денят ми днес пълен ли е",
    "кфо ми е деня днес",
    "kakvo imam za dnes",
    "show me my day",
    "whats my day like",
    "my day",
  ]) {
    assert.deepEqual(myDaysAsked(words, today), [today], words);
    assert.equal(isCalendarReadRequest(words), true, words);
  }
  for (const words of [
    "Денят ми утре ще бъде ли натоварен?",
    "Ще бъде ли натоварен денят ми утре?",
    "Какво имам утре за работа?",
    "Какво имам утре на работа?",
  ]) {
    assert.deepEqual(myDaysAsked(words, today), ["2026-12-05"], words);
  }
  for (const words of [
    "Денят ми, честно казано, беше ужасен.",
    "Денят ми... пълен провал.",
    "Моят ден? Ужасен.",
    "Моят ден, накратко: работа, работа, работа.",
    "Лека нощ моят ден",
    "Поправи ми съчинението:\n\nМоят ден\n\nСтавам в 7 часа. Закусвам и отивам на училище.",
    "Поправи ми есето: Моят ден започва рано. Ставам в 6:30. Какво ми предстои днес? Училище, тренировка и домашни.",
    "Кофти ми е денят какво да правя",
    "Защо денят ми винаги е толкова тежък?",
    "Как да направя деня ми по-продуктивен?",
    "Какво да облека за деня ми днес?",
    "Дай ми мотивационен цитат за деня ми",
    "кажи ми как да започна деня ми",
    "какво имам днес да облека",
    "Можеш ли да ми напишеш съчинение на тема „Моят ден“?",
    "Кое е правилно – „деня ми“ или „денят ми“?",
    "Преведи на английски:\nкакво ми е деня днес",
    "Translate 'what's my day like' into Bulgarian",
    "What do I have today for dinner?",
    "what do i have today for lunch",
    "Какво имам днес в хладилника?",
    // The person's mail in their own spellings is the mail's, not the day's.
    "какво имам днес в майла",
    "какво имам днес в мела",
    "какво имам днес в ел. пощата",
    "какво имам днес като съобщения",
  ]) {
    assert.deepEqual(myDaysAsked(words, today), [], words);
    assert.equal(isCalendarReadRequest(words), false, words);
  }
  // The agent's offer of the day in its other words, and its offers of
  // something else for the day, which offer nothing (a „да“ to them read the
  // person's mail).
  for (const [offer, day] of [
    ["Искаш ли да ти кажа как изглежда денят ти днес?", today],
    ["Да ти направя ли кратък преглед на деня ти днес?", today],
    ["Искаш ли кратко резюме на деня ти?", today],
    ["Искаш ли да видиш деня си?", today],
    ["Следва: кратък преглед на деня ти днес.", today],
    ["Да ти подготвя ли деня ти за утре?", "2026-12-05"],
  ]) {
    assert.equal(myDayAsked(offer, today, { offer: true }), day, offer);
  }
  for (const offer of [
    "Искаш ли да видиш няколко идеи как да направиш деня ти по-лек?",
    "Да ти покажа ли кратка дихателна техника за деня ти?",
    "да ти покажа как да завършиш деня ти с почивка.",
    "Искаш ли да видиш как мина моят ден?",
    "Want me to read your day's horoscope?",
  ]) {
    assert.equal(myDayAsked(offer, today, { offer: true }), "", offer);
  }
});

test("recognizes a calendar write without also routing it as a read", () => {
  const message =
    "Създай събитие: Среща с Иван | 2026-08-05 14:30 | 60 минути | Варна";
  assert.equal(isCalendarWriteRequest(message), true);
  assert.equal(isCalendarReadRequest(message), false);
});

test("recognizes an exact reminder as a protected calendar write", () => {
  const message =
    "Напомни ми: Плащане на ток | 2026-08-05 14:30 | 30 минути преди";
  assert.equal(isCalendarWriteRequest(message), true);
  assert.equal(isCalendarReadRequest(message), false);
  assert.equal(
    isCalendarWriteRequest(
      "Това е пример: Напомни ми: тест | дата | 30 минути преди",
    ),
    false,
  );
  assert.equal(isCalendarWriteRequest("Не ми напомняй за това."), false);
});

test("parses and validates an exact Sofia calendar draft", () => {
  const draft = parseCalendarEventDraft(
    "Създай събитие: Среща с Иван | 2026-08-05 14:30 | 60 минути | Варна | Подготовка",
  );
  assert.deepEqual(draft, {
    title: "Среща с Иван",
    start: "2026-08-05T14:30:00",
    end: "2026-08-05T15:30:00",
    durationMinutes: 60,
    timeZone: "Europe/Sofia",
    location: "Варна",
    description: "Подготовка",
  });
});

test("parses a reminder into a short event with one popup offset", () => {
  const draft = parseCalendarEventDraft(
    "Напомни ми: Плащане на ток | 2026-08-05 14:30 | 30 минути преди",
  );
  assert.deepEqual(draft, {
    title: "Плащане на ток",
    start: "2026-08-05T14:30:00",
    end: "2026-08-05T14:35:00",
    durationMinutes: 5,
    timeZone: "Europe/Sofia",
    location: "",
    description: "",
    reminderMinutes: 30,
  });
});

test("rejects a reminder outside the safe Google Calendar range", () => {
  assert.throws(
    () =>
      parseCalendarEventDraft(
        "Напомни ми: Твърде рано | 2026-08-05 14:30 | 40321 минути преди",
      ),
    (error) => error.code === "CALENDAR_REMINDER_OFFSET_INVALID",
  );
});

test("rejects an impossible date before creating a confirmation", () => {
  assert.throws(
    () =>
      parseCalendarEventDraft(
        "Създай събитие: Невалидно | 2026-02-30 14:30 | 60",
      ),
    (error) => error.code === "CALENDAR_EVENT_DATE_INVALID",
  );
});

test("prepares an exact one-time confirmation without creating an event", async () => {
  const confirmations = [];
  const prepared = await prepareCalendarEvent({
    sessionId: "chat-session",
    googleSessionId: "google-session",
    message: "Създай събитие: Среща | 2026-08-05 14:30 | 45",
    checkSession: async () => true,
    createConfirmation: async (input) => {
      confirmations.push(input);
      return { id: "confirmation-calendar", expiresAt: Date.now() + 60_000 };
    },
  });

  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].action, "calendar.write:create_event");
  assert.equal(confirmations[0].resource.title, "Среща");
  assert.match(
    confirmations[0].resource.googleSessionFingerprint,
    /^[0-9a-f]{64}$/u,
  );
  assert.doesNotMatch(JSON.stringify(confirmations[0]), /google-session/u);
  assert.match(prepared.output, /още не съм го записал/u);
  assert.match(prepared.output, /Календар: основен \(primary\)/u);
  assert.match(prepared.output, /confirmation-calendar/u);
});

test("prepares a reminder without writing and binds its popup offset", async () => {
  const confirmations = [];
  const prepared = await prepareCalendarEvent({
    sessionId: "chat-session",
    googleSessionId: "google-session",
    message: "Напомни ми: Плащане на ток | 2026-08-05 14:30 | 30 минути преди",
    checkSession: async () => true,
    createConfirmation: async (input) => {
      confirmations.push(input);
      return { id: "confirmation-reminder", expiresAt: Date.now() + 60_000 };
    },
  });

  assert.equal(confirmations.length, 1);
  assert.equal(confirmations[0].resource.reminderMinutes, 30);
  assert.match(prepared.output, /още не съм го записал/u);
  assert.match(prepared.output, /Потвърждавам календарно напомняне/u);
});

test("consumes the exact confirmation before one external calendar write", async () => {
  const order = [];
  const result = await confirmCalendarEvent({
    confirmationId: "confirmation-calendar",
    sessionId: "chat-session",
    googleSessionId: "google-session",
    validateConfirmation: async (id, sessionId) => {
      order.push(`validate:${id}:${sessionId}`);
      return {
        action: "calendar.write:create_event",
        resource: {
          title: "Среща",
          start: "2026-08-05T14:30:00",
          end: "2026-08-05T15:15:00",
          timeZone: "Europe/Sofia",
          googleSessionFingerprint:
            "1a92e8a09da51712cb71a8aadd4eed42670e26db5c6ae6ced63bce130d6a307f",
        },
        params: { location: "Варна", description: "" },
      };
    },
    consumeConfirmation: async (id) => order.push(`consume:${id}`),
    executeWrite: async ({ execute, action, confirmationId }) => {
      order.push(`audit-intent:${action}:${confirmationId}`);
      const value = await execute();
      order.push("audit-outcome:succeeded");
      return value;
    },
    createEvent: async (googleSessionId, event) => {
      order.push(`create:${googleSessionId}:${event.title}`);
      return {
        id: "event-1",
        title: event.title,
        start: event.start,
        url: "https://calendar.google.com/event?eid=safe",
      };
    },
  });

  assert.deepEqual(order, [
    "validate:confirmation-calendar:chat-session",
    "consume:confirmation-calendar",
    "audit-intent:calendar.write:confirmation-calendar",
    "create:google-session:Среща",
    "audit-outcome:succeeded",
  ]);
  assert.match(formatCalendarEventResult(result), /event\?eid=safe/u);
});

test("passes a confirmed reminder offset to exactly one calendar write", async () => {
  let createdEvent;
  const result = await confirmCalendarEvent({
    confirmationId: "confirmation-reminder",
    sessionId: "chat-session",
    googleSessionId: "google-session",
    validateConfirmation: async () => ({
      action: "calendar.write:create_event",
      resource: {
        title: "Плащане на ток",
        start: "2026-08-05T14:30:00",
        end: "2026-08-05T14:35:00",
        timeZone: "Europe/Sofia",
        reminderMinutes: 30,
        googleSessionFingerprint:
          "1a92e8a09da51712cb71a8aadd4eed42670e26db5c6ae6ced63bce130d6a307f",
      },
      params: {},
    }),
    consumeConfirmation: async () => {},
    executeWrite: async ({ execute }) => execute(),
    createEvent: async (_googleSessionId, event) => {
      createdEvent = event;
      return { id: "reminder-1", ...event };
    },
  });

  assert.equal(createdEvent.reminderMinutes, 30);
  assert.match(formatCalendarEventResult(result), /Напомнянето е записано/u);
  assert.match(formatCalendarEventResult(result), /30 минути преди/u);
});

test("blocks a different Google session before consuming the confirmation", async () => {
  let consumed = false;
  await assert.rejects(
    () =>
      confirmCalendarEvent({
        confirmationId: "confirmation-calendar",
        sessionId: "chat-session",
        googleSessionId: "different-google-session",
        validateConfirmation: async () => ({
          action: "calendar.write:create_event",
          resource: {
            title: "Среща",
            start: "2026-08-05T14:30:00",
            end: "2026-08-05T15:15:00",
            timeZone: "Europe/Sofia",
            googleSessionFingerprint:
              "c5418bc21387d3d090e6de01ac1d267a936a8f8adf901777becab580c1dbfb42",
          },
          params: {},
        }),
        consumeConfirmation: async () => {
          consumed = true;
        },
        createEvent: async () => assert.fail("must not write"),
      }),
    (error) => error.code === "GOOGLE_SESSION_MISMATCH",
  );
  assert.equal(consumed, false);
});

test("extracts only the dedicated calendar confirmation phrase", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";
  assert.equal(
    extractCalendarConfirmationId(`Потвърждавам календарно събитие: ${id}`),
    id,
  );
  assert.equal(extractCalendarConfirmationId(`Да ${id}`), null);
  assert.equal(
    extractCalendarConfirmationId(`Потвърждавам календарно напомняне: ${id}`),
    id,
  );
});

test("calendar adapter is not called when the audited write guard blocks", async () => {
  let created = false;
  await assert.rejects(
    () =>
      confirmCalendarEvent({
        confirmationId: "confirmation-calendar",
        sessionId: "chat-session",
        googleSessionId: "google-session",
        validateConfirmation: async () => ({
          action: "calendar.write:create_event",
          resource: {
            title: "Среща",
            start: "2026-08-05T14:30:00",
            end: "2026-08-05T15:15:00",
            timeZone: "Europe/Sofia",
            googleSessionFingerprint:
              "1a92e8a09da51712cb71a8aadd4eed42670e26db5c6ae6ced63bce130d6a307f",
          },
          params: {},
        }),
        consumeConfirmation: async () => {},
        executeWrite: async () => {
          const error = new Error("audit blocked");
          error.code = "AUDIT_UNAVAILABLE";
          throw error;
        },
        createEvent: async () => {
          created = true;
        },
      }),
    (error) => error.code === "AUDIT_UNAVAILABLE",
  );
  assert.equal(created, false);
});

test("recognizes the same calendar requests in English", () => {
  const message = "Create a calendar event: NovariumAI demo | 2026-08-05 14:30 | 30";
  assert.equal(isCalendarWriteRequest(message), true);
  assert.equal(isCalendarReadRequest(message), false);
  assert.equal(parseCalendarEventDraft(message).title, "NovariumAI demo");
  assert.equal(
    parseCalendarEventDraft("Add an event to my calendar: Team call | 2026-08-05 15:00 | 45").title,
    "Team call",
  );
  assert.equal(isCalendarReadRequest("What is on my calendar this week?"), true);
  assert.equal(isCalendarReadRequest("What is the Gregorian calendar?"), false);
  assert.equal(isCalendarWriteRequest("What is the Gregorian calendar?"), false);
});
