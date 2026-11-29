// "Игра за добро" (Game for Good): closed-loop internal Stars ("Звезди"),
// avatar levels, missions, and personal cause impact for every user.
// Strictly follows docs/MANIFESTO.md: Stars are non-transferable, non-cashable
// internal progress points with zero monetary value (outside EU MiCA).

export const DEFAULT_CAUSE_OPTIONS = Object.freeze([
  { id: "education-children", title: "Образование и деца" },
  { id: "health-medicine", title: "Здраве и медицина" },
  { id: "nature-animals", title: "Природа и животни" },
  { id: "elderly-care", title: "Помощ за възрастни хора" },
]);

export const AVATAR_LEVELS = Object.freeze([
  { level: 1, minStars: 0, title: "Нов аватар" },
  { level: 2, minStars: 40, title: "Ученик" },
  { level: 3, minStars: 80, title: "Личен помощник" },
  { level: 4, minStars: 120, title: "Специалист" },
  { level: 5, minStars: 160, title: "Дигитален партньор" },
]);

export const AVATAR_MISSIONS = Object.freeze([
  {
    id: "profile_intro",
    title: "Разкажи на аватара за себе си",
    stars: 20,
    check: (p) => Boolean(p?.about?.trim()),
  },
  {
    id: "profile_style",
    title: "Настрой стила или целите си",
    stars: 15,
    check: (p) => Boolean(p?.style?.trim() || p?.goals?.trim()),
  },
  {
    id: "pick_base_role",
    title: "Избери основна роля на аватара",
    stars: 30,
    check: (p) => Boolean(p?.baseRole?.trim()),
  },
  {
    id: "add_first_module",
    title: "Добави първи модул / умение",
    stars: 25,
    check: (p) => Array.isArray(p?.addedRoles) && p.addedRoles.length >= 1,
  },
  {
    id: "add_three_modules",
    title: "Сглоби мулти-аватар (3+ модула)",
    stars: 35,
    check: (p) => Array.isArray(p?.addedRoles) && p.addedRoles.length >= 3,
  },
  {
    id: "set_boundaries",
    title: "Задай ясни граници на аватара",
    stars: 15,
    check: (p) => Boolean(p?.limits?.trim()),
  },
  {
    id: "choose_cause",
    title: "Избери кауза, която подкрепяш",
    stars: 30,
    check: (p) => Boolean(p?.preferredCauseId?.trim() || p?.preferredCauseTitle?.trim()),
  },
]);

export function computeAvatarGameState(profile = {}) {
  const missions = AVATAR_MISSIONS.map(({ id, title, stars, check }) => ({
    id,
    title,
    stars,
    done: Boolean(check(profile)),
  }));

  const stars = missions.reduce((sum, item) => sum + (item.done ? item.stars : 0), 0);
  const completedCount = missions.filter((item) => item.done).length;

  let current = AVATAR_LEVELS[0];
  let next = null;
  for (let i = 0; i < AVATAR_LEVELS.length; i += 1) {
    if (stars >= AVATAR_LEVELS[i].minStars) {
      current = AVATAR_LEVELS[i];
      next = AVATAR_LEVELS[i + 1] || null;
    }
  }

  const progressPercent = next
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(((stars - current.minStars) / (next.minStars - current.minStars)) * 100),
        ),
      )
    : 100;

  return {
    closedLoopOnly: true,
    stars,
    level: current.level,
    levelTitle: current.title,
    nextLevelStars: next ? next.minStars : null,
    progressPercent,
    completedCount,
    totalMissions: missions.length,
    missions,
    cause: {
      id: typeof profile?.preferredCauseId === "string" ? profile.preferredCauseId : "",
      title: typeof profile?.preferredCauseTitle === "string" ? profile.preferredCauseTitle : "",
    },
  };
}
