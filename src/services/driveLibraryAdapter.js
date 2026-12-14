const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/gu;
const MAX_BOOKS = 200;
const MAX_KEYWORDS = 8;
const MAX_FACTS = 5;
const WORD_EDGE = "(?<![\\p{L}\\p{N}])";

const SECTION_RULES = Object.freeze([
  ["people", new RegExp(`(?:колег|контакт|партньор|клиент|семейство|приятел|интервю|екип|срещ|team|colleague|contact|partner|friend|family|interview|meeting|${WORD_EDGE}hr(?![\\p{L}\\p{N}]))`, "iu")],
  ["health", /(?:здрав|лекар|медицин|диет|тренировк|спорт|рецепт|изследван|health|medical|doctor|workout|fitness|diet|nutrition)/iu],
  ["business", /(?:бизнес|фактур|договор|бюджет|приход|разход|цени|продажб|финанс|данък|business|invoice|contract|budget|revenue|sales|finance|tax)/iu],
  ["project", /(?:проект|задач|спринт|архитектур|спецификаци|roadmap|план|project|task|sprint|backlog|milestone|feature|specification)/iu],
  ["identity", new RegExp(`(?:биографи|за мен|профил|ценност|автобиограф|аватар|resume|bio(?![\\p{L}\\p{N}])|about me|persona|identity|values|${WORD_EDGE}cv(?![\\p{L}\\p{N}]))`, "iu")],
]);

function clean(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, " ").replace(/\s+/gu, " ").trim().slice(0, max);
}

export function inferLibrarySection(text) {
  const value = clean(text, 4000);
  if (!value) return "general";
  for (const [section, pattern] of SECTION_RULES) {
    if (pattern.test(value)) return section;
  }
  return "general";
}

function keywordsOf(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,29}/gu) || [];
  return [...new Set(words)].slice(0, MAX_KEYWORDS);
}

function factsOf(text) {
  return (text.match(/[^.!?]+[.!?]*/gu) || [])
    .map((sentence) => sentence.trim().slice(0, 240))
    .filter((sentence) => sentence.length >= 12)
    .slice(0, MAX_FACTS);
}

// A search score (0–1) that already chose this file by meaning.
function relevanceField(value) {
  const score = Number(value);
  return Number.isFinite(score) && score > 0 ? { relevance: Math.min(score, 1) } : {};
}

export function adaptDriveFilesToLibrary(files, { sourceType = "drive" } = {}) {
  if (!Array.isArray(files)) return [];
  const type = sourceType === "files" ? "files" : "drive";
  const books = [];
  for (const [index, file] of files.slice(0, MAX_BOOKS).entries()) {
    if (!file || typeof file !== "object") continue;
    const ref = clean(String(file.id ?? ""), 120) || `file-${index}`;
    const title = clean(file.title || file.name, 140) || "Без заглавие";
    const body = clean(file.summary || file.snippet || file.text, 2000);
    const summary = body.slice(0, 400) || title;
    const factSource = clean(file.text || file.snippet || file.summary, 2000);
    books.push({
      id: `${type}:${ref}`,
      section: inferLibrarySection(`${title} ${body} ${clean(file.mimeType, 80)}`),
      title,
      summary,
      keywords: keywordsOf(`${title} ${body}`),
      facts: factsOf(factSource),
      sourceType: type,
      sourceRef: ref,
      ...relevanceField(file.relevance),
    });
  }
  return books;
}
