import { createHash } from "node:crypto";

import { createFirestoreDocumentStore } from "./firestoreDocumentStore.js";

// "Дневна викторина за Звезди": 3 daily trivia questions (zero AI cost).
// Awards closed-loop internal Stars ("Звезди") — non-transferable, zero
// monetary value, strictly per docs/MANIFESTO.md.

export const DAILY_QUIZ_COLLECTION = "synchron-daily-quiz-v1";

export const QUIZ_BANK = Object.freeze([
  {
    id: "q1",
    question: "Кой е най-високият връх на Балканския полуостров?",
    options: ["Вихрен", "Мусала", "Олимп", "Ботев"],
    correct: 1,
    fact: "Мусала в Рила е висок 2925 метра.",
  },
  {
    id: "q2",
    question: "Какво означава съкращението AI?",
    options: ["Автоматичен интернет", "Изкуствен интелект", "Активен интерфейс", "Адаптивна информация"],
    correct: 1,
    fact: "AI идва от Artificial Intelligence (Изкуствен интелект).",
  },
  {
    id: "q3",
    question: "Коя планета е известна като „Червената планета“?",
    options: ["Венера", "Юпитер", "Марс", "Сатурн"],
    correct: 2,
    fact: "Железният оксид на повърхността придава на Марс червеникавия цвят.",
  },
  {
    id: "q4",
    question: "Колко процента от чистата печалба на NovariumAI отиват за каузи?",
    options: ["20%", "50%", "80%", "10%"],
    correct: 2,
    fact: "По манифеста на NovariumAI 80% отиват за каузи с публичен отчет.",
  },
  {
    id: "q5",
    question: "Коя е най-дългата река, която тече изцяло на територията на България?",
    options: ["Марица", "Искър", "Струма", "Янтра"],
    correct: 1,
    fact: "Искър е дълга 368 км и е най-дългата река изцяло в България.",
  },
  {
    id: "q6",
    question: "Кой химичен елемент има символ O?",
    options: ["Злато", "Кислород", "Осмий", "Олово"],
    correct: 1,
    fact: "O е символът на кислорода (Oxygenium).",
  },
  {
    id: "q7",
    question: "Колко минути има в един ден (24 часа)?",
    options: ["1200", "1440", "1680", "2400"],
    correct: 1,
    fact: "24 часа × 60 минути = 1440 минути.",
  },
  {
    id: "q8",
    question: "Кой е най-големият океан на Земята?",
    options: ["Атлантически", "Индийски", "Тихи", "Северен ледовит"],
    correct: 2,
    fact: "Тихият океан покрива около една трета от земната повърхност.",
  },
  {
    id: "q9",
    question: "Коя е най-добрата практика за сигурна парола?",
    options: ["12345678", "Името и рождената година", "Дълга и уникална комбинация", "Една и съща навсякъде"],
    correct: 2,
    fact: "Дългата и уникална парола предпазва профилите от пробив.",
  },
  {
    id: "q10",
    question: "Колко струни има стандартната класическа китара?",
    options: ["4", "5", "6", "8"],
    correct: 2,
    fact: "Стандартната китара има 6 струни (E, A, D, G, B, E).",
  },
  {
    id: "q11",
    question: "Кой сезон е най-подходящ за засаждане на повечето овощни дръвчета в България?",
    options: ["Късна есен или ранна пролет", "Средата на юли", "Януари при замръзнала почва", "Август"],
    correct: 0,
    fact: "Късната есен (ноември) и ранната пролет дават най-добро прихващане.",
  },
  {
    id: "q12",
    question: "Коя е столицата на Япония?",
    options: ["Киото", "Осака", "Токио", "Нагоя"],
    correct: 2,
    fact: "Токио е столицата на Япония от 1868 г.",
  },
]);

export class DailyQuizError extends Error {
  constructor(message, status = 400, code = "QUIZ_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function sofiaDayKey(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Sofia",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
}

export function questionsForDay(dayKey) {
  const hash = createHash("sha256").update(`quiz:${dayKey}`).digest();
  const start = hash.readUInt16BE(0) % QUIZ_BANK.length;
  const picked = [];
  for (let i = 0; i < 3; i += 1) {
    picked.push(QUIZ_BANK[(start + i * 3) % QUIZ_BANK.length]);
  }
  return picked;
}

const docId = (ownerId) => {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    throw new DailyQuizError("Липсва профил.", 401, "QUIZ_AUTH_REQUIRED");
  }
  return createHash("sha256").update(`daily-quiz:${ownerId}`).digest("hex").slice(0, 48);
};

export function createDailyQuizService({
  store,
  env = process.env,
  now = () => Date.now(),
} = {}) {
  let runtimeStore = store;
  const db = () => (runtimeStore ||= createFirestoreDocumentStore({ env }));

  async function readState(ownerId) {
    const row = await db().get(DAILY_QUIZ_COLLECTION, docId(ownerId));
    return row?.data || { totalQuizStars: 0, streakDays: 0, lastPlayedDay: "" };
  }

  async function getToday(ownerId) {
    const day = sofiaDayKey(now());
    const state = await readState(ownerId);
    const questions = questionsForDay(day);
    const playedToday = state.lastPlayedDay === day;
    return {
      day,
      playedToday,
      totalQuizStars: Number(state.totalQuizStars) || 0,
      streakDays: Number(state.streakDays) || 0,
      questions: questions.map(({ id, question, options }) => ({ id, question, options })),
    };
  }

  async function submitToday(ownerId, answers = {}) {
    const day = sofiaDayKey(now());
    const state = await readState(ownerId);
    if (state.lastPlayedDay === day) {
      throw new DailyQuizError("Вече изигра днешната викторина! Ела отново утре.", 409, "QUIZ_ALREADY_PLAYED");
    }
    const questions = questionsForDay(day);
    let correctCount = 0;
    const review = questions.map((q) => {
      const chosen = Number(answers?.[q.id]);
      const isCorrect = Number.isInteger(chosen) && chosen === q.correct;
      if (isCorrect) correctCount += 1;
      return {
        id: q.id,
        correct: q.correct,
        isCorrect,
        fact: q.fact,
      };
    });

    const earnedStars = correctCount * 10 + (correctCount === questions.length ? 10 : 0);
    const yesterday = sofiaDayKey(now() - 24 * 60 * 60 * 1000);
    const nextStreak = state.lastPlayedDay === yesterday ? (Number(state.streakDays) || 0) + 1 : 1;
    const nextTotal = (Number(state.totalQuizStars) || 0) + earnedStars;

    await db().commitOperations([
      {
        type: "set",
        collection: DAILY_QUIZ_COLLECTION,
        id: docId(ownerId),
        data: {
          totalQuizStars: nextTotal,
          streakDays: nextStreak,
          lastPlayedDay: day,
          updatedAt: now(),
        },
      },
    ]);

    return {
      day,
      correctCount,
      totalQuestions: questions.length,
      earnedStars,
      totalQuizStars: nextTotal,
      streakDays: nextStreak,
      review,
    };
  }

  // The person's data download: the stored stars, streak and last day
  // played, or null when they never played.
  async function exportAll(ownerId) {
    const row = await db().get(DAILY_QUIZ_COLLECTION, docId(ownerId));
    return row?.data || null;
  }

  // Account deletion: the person's quiz stars and streak go.
  async function clear(ownerId) {
    await db().commitOperations([
      { type: "delete", collection: DAILY_QUIZ_COLLECTION, id: docId(ownerId) },
    ]);
    return true;
  }

  return { getToday, submitToday, exportAll, clear };
}

let defaultService;
export function getDailyQuizService() {
  return (defaultService ||= createDailyQuizService());
}
