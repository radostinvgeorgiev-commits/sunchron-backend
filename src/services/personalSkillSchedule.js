import { PersonalSkillError } from "./personalSkillRegistry.js";

const DAY = 86_400_000;
const bad = (message) => new PersonalSkillError(message);
function parts(timestamp, timezone) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(timestamp))
      .filter((part) => part.type !== "literal")
      .map(({ type, value }) => [type, Number(value)]),
  );
}
const asUtc = (p) =>
  Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour || 0,
    p.minute || 0,
    p.second || 0,
  );
const dayIso = (p) =>
  new Date(Date.UTC(p.year, p.month - 1, p.day)).toISOString().slice(0, 10);
export function dateInZone(timestamp, timezone) {
  return dayIso(parts(timestamp, timezone));
}

// A timezone offset is sampled around the local time to recognize both
// offsets of a DST overlap. An ambiguous time runs once (earliest), a wall
// clock time that does not exist is skipped. Never schedules in UTC silently.
function localTimestamp(day, time, timezone) {
  const target = Date.parse(`${day}T${time}:00Z`);
  const candidates = new Set();
  for (let h = -36; h <= 36; h += 6) {
    const sample = target + h * 3_600_000;
    const offset = asUtc(parts(sample, timezone)) - sample;
    const candidate = target - offset;
    if (asUtc(parts(candidate, timezone)) === target) candidates.add(candidate);
  }
  return candidates.size ? Math.min(...candidates) : null;
}
export function validateSchedule(
  {
    schedule = "manual",
    timezone = "Europe/Sofia",
    localTime = "08:00",
    weekday = 1,
  } = {},
  skill,
) {
  if (!["manual", "daily", "weekdays", "weekly"].includes(schedule))
    throw bad("Неподдържан график.");
  if (schedule !== "manual" && !skill.recurring)
    throw bad(
      "Това умение е само по заявка; нов вход е необходим за всяко изпълнение.",
    );
  if (typeof timezone !== "string" || timezone.length > 80)
    throw bad("Невалидна часова зона.");
  try {
    parts(0, timezone);
  } catch {
    throw bad("Невалидна часова зона.");
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(localTime))
    throw bad("Часът трябва да е ЧЧ:ММ.");
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7)
    throw bad("Денят от седмицата трябва да е 1–7 (понеделник–неделя).");
  return { schedule, timezone, localTime, weekday };
}
export function nextScheduledAt(
  { schedule, timezone, localTime, weekday },
  after,
) {
  if (schedule === "manual") return null;
  const first = dateInZone(after, timezone);
  for (let offset = 0; offset < 16; offset++) {
    const date = new Date(Date.parse(`${first}T00:00:00Z`) + offset * DAY);
    const day = date.toISOString().slice(0, 10);
    const dow = date.getUTCDay() || 7;
    if (
      (schedule === "weekdays" && dow > 5) ||
      (schedule === "weekly" && dow !== weekday)
    )
      continue;
    const candidate = localTimestamp(day, localTime, timezone);
    if (candidate !== null && candidate > after) return candidate;
  }
  throw bad("Не може да се определи следващото изпълнение.");
}
export function calendarWindow(day, timezone) {
  const next = new Date(Date.parse(`${day}T12:00:00Z`) + DAY)
    .toISOString()
    .slice(0, 10);
  // Some locales shift the clock at midnight. The first representable minute
  // of each date is the safe boundary, rather than silently using UTC.
  const boundary = (date) => {
    for (let minutes = 0; minutes < 180; minutes++) {
      const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
      const candidate = localTimestamp(date, time, timezone);
      if (candidate !== null) return new Date(candidate).toISOString();
    }
    throw bad("Началото на този календарен ден не е налично.");
  };
  return { timeMin: boundary(day), timeMax: boundary(next) };
}
