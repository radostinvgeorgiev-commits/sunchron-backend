import { AVATAR_PROFILE_FIELDS, AvatarProfileError } from "./avatarProfileService.js";

// Continuous Avatar Learning (100% user-controlled):
// Detects clear personal facts, style preferences, goals, habits, or limits
// in the person's message and proposes saving them to "Моят аватар" with one
// explicit "Да, запомни" click. Never saves anything automatically.

const FIELD_MAP = new Map(AVATAR_PROFILE_FIELDS.map((field) => [field.id, field]));

const PATTERNS = Object.freeze([
  {
    field: "style",
    regex:
      /(?:^|[.,!?\n]\s*)((?:отговаряй|пиши|говори)\s+ми\s+[^.!?\n]{4,140}|(?:предпочитам|обичам)\s+(?:кратки|подробни|директни|ясни)[^.!?\n]{2,120})/iu,
  },
  {
    field: "goals",
    regex:
      /(?:^|[.,!?\n]\s*)((?:целта\s+ми\s+е|искам\s+да\s+(?:постигна|отворя|науча|създам|започна)|планирам\s+да)[^.!?\n]{4,160})/iu,
  },
  {
    field: "habits",
    regex:
      /(?:^|[.,!?\n]\s*)((?:ставам\s+в|лягам\s+в|тренирам\s+|работя\s+(?:сутрин|вечер|от\s+вкъщи|всеки\s+ден)|всеки\s+ден\s+[^.!?\n]{4,120})[^.!?\n]{0,120})/iu,
  },
  {
    field: "limits",
    regex:
      /(?:^|[.,!?\n]\s*)((?:никога\s+не\s+(?:изпращай|пращай|предлагай|пиши|прави)|не\s+искам\s+аватарът\s+да)[^.!?\n]{4,140})/iu,
  },
  {
    field: "about",
    regex:
      /(?:^|[.,!?\n]\s*)((?:казвам\s+се|живея\s+в|работя\s+като|по\s+професия\s+съм|занимавам\s+се\s+с)[^.!?\n]{3,140})/iu,
  },
]);

function cleanFact(value) {
  return String(value || "")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^[,;:\-–—\s]+|[,;:\s]+$/gu, "")
    .slice(0, 180);
}

export function detectAvatarLearningSuggestion(message, currentProfile = {}) {
  const text = typeof message === "string" ? message.trim() : "";
  if (text.length < 8 || text.length > 1500) return null;
  // Never propose learning from questions or commands with secrets/URLs.
  if (/https?:\/\/|sk-[a-z0-9]|AIza[a-z0-9_-]{10}/iu.test(text)) return null;

  for (const { field, regex } of PATTERNS) {
    const match = text.match(regex);
    if (!match?.[1]) continue;
    const fact = cleanFact(match[1]);
    if (fact.length < 8 || fact.endsWith("?")) continue;

    const existing = String(currentProfile?.[field] || "").toLowerCase();
    if (existing.includes(fact.toLowerCase())) continue;

    const meta = FIELD_MAP.get(field);
    if (!meta) continue;
    return {
      field,
      fieldLabel: meta.label,
      fact,
    };
  }
  return null;
}

export function detectRepeatedAvatarCorrectionSuggestion(
  message,
  history = [],
  currentProfile = {},
) {
  const text = typeof message === "string" ? message.trim() : "";
  const correction = text.match(
    /^(?:поправка|не\s+така|неправилно|казах\s+ти|correction)\s*[:,-]\s*([\s\S]+)$/iu,
  );
  if (!correction?.[1]) return null;
  const candidate = detectAvatarLearningSuggestion(
    correction[1],
    currentProfile,
  );
  if (!candidate || !["style", "habits", "limits"].includes(candidate.field)) {
    return null;
  }
  const normalizedFact = candidate.fact.toLocaleLowerCase("bg-BG");
  const repeated = (Array.isArray(history) ? history : []).some(
    (item) =>
      item?.role === "user" &&
      String(item.content || "")
        .toLocaleLowerCase("bg-BG")
        .includes(normalizedFact),
  );
  return repeated ? { ...candidate, repeatedCorrection: true } : null;
}

export function appendAvatarProfileFact(currentProfile = {}, { field, fact } = {}) {
  const meta = FIELD_MAP.get(typeof field === "string" ? field.trim() : "");
  if (!meta) {
    throw new AvatarProfileError("Невалидно поле за профила.", 400, "AVATAR_LEARN_FIELD_INVALID");
  }
  const cleaned = cleanFact(fact);
  if (cleaned.length < 3) {
    throw new AvatarProfileError("Липсва факт за запазване.", 400, "AVATAR_LEARN_FACT_EMPTY");
  }
  const existing = String(currentProfile?.[meta.id] || "").trim();
  if (existing.toLowerCase().includes(cleaned.toLowerCase())) {
    return { ...currentProfile };
  }
  const combined = existing ? `${existing}\n${cleaned}` : cleaned;
  return {
    ...currentProfile,
    [meta.id]: combined.slice(0, meta.max),
  };
}
