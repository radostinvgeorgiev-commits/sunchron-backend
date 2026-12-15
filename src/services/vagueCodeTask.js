import { latinToCyrillic } from "./latinCyrillic.js";

// A code task with no „what“ in it („napravi zadacha v github da opravim
// neshto na saita“, live 15.12.2026: it became GitHub Issue #876 with only
// these words). Such an ask gets one or two short questions in the answer
// (#865), not a task for Copilot. A named thing, a quote, a number or a
// path is enough to make it clear.
const VAGUE_WORD = /(?<!\p{L})(?:нещо|нещата|някакво|някаква|някакъв|something|stuff)(?!\p{L})/iu;
const CONCRETE_MARK = /["„“”'`#/\\\d]/u;
const MAX_VAGUE_WORDS = 14;

export function isVagueCodeTask(message) {
  const raw = typeof message === "string" ? message.trim() : "";
  if (!raw || CONCRETE_MARK.test(raw)) return false;
  const text = /[a-z]{3}/iu.test(raw) ? `${raw} ${latinToCyrillic(raw)}` : raw;
  if (!VAGUE_WORD.test(text)) return false;
  return raw.split(/\s+/u).length <= MAX_VAGUE_WORDS;
}

// A vague ask to change the code („napravi zadacha … da opravim neshto“),
// not a check („провери в GitHub дали нещо е поправено“): only such an ask
// skips every GitHub tool and gets a question.
const CHANGE_WORD = /(?<!\p{L})(?:задача|задачата|оправи|оправим|оправете|поправи|поправим|поправете|направи|направим|fix)(?!\p{L})/iu;
const CHECK_WORD = /(?<!\p{L})(?:провери|проверим|виж|покажи|дали|кажи|check|show)(?!\p{L})/iu;
export function isVagueCodeChangeAsk(message) {
  const raw = typeof message === "string" ? message.trim() : "";
  if (!isVagueCodeTask(raw)) return false;
  const text = /[a-z]{3}/iu.test(raw) ? `${raw} ${latinToCyrillic(raw)}` : raw;
  return CHANGE_WORD.test(text) && !CHECK_WORD.test(text);
}
