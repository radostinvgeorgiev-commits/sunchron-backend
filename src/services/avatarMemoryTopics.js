import { listAssistantPresets } from "./assistantPresets.js";

const roleTopicIds = { accountant: "finance", doctor: "health", gamer: "hobby", astrologer: "astrology" };
const specialistLabels = Object.fromEntries(listAssistantPresets().map(({ id, label }) => [roleTopicIds[id] || id, label]));
const TOPIC_LABELS = {
  ...specialistLabels,
  photographer: "Фотография", finance: "Счетоводство и финанси", hobby: "Хоби и игри",
  health: "Здраве", astrology: "Астрология", fishing: "Риболов", fiction: "Фантастика",
  work: "Работа", general: "Общи",
};
const TOPICS = {
  fishing: /риболов|въдиц|въдич|примамк|спининг|блесн|fishing/iu,
  astrology: /астролог|натална карта|хороскоп|зодиа|нумеролог|astrology/iu,
  photographer: /фотограф|фотоапарат|обектив|бленда|експозиция|photograph/iu,
  finance: /счетовод|финанс|фактур|касов|заплат|данъ|бюджет|accounting|invoice|payroll|budget/iu,
  health: /здрав|лекар|симптом|лекарств|диагноз|медицинск|health|symptom|doctor/iu,
  fiction: /фантастик|научнофантаст|измислен свят|fiction|fantasy/iu,
  lawyer: /юрист|адвокат|договор|иск в съда|lawyer/iu,
  marketing: /маркетинг|реклам|кампани|marketing/iu,
  teacher: /учител|урок|преподав|teacher/iu, translator: /превод|превежд|translat/iu,
  programmer: /програмист|програмиран|кодира|бекенд|github|backend/iu,
  editor: /редактор|редакция на текст|коректура|proofread/iu,
  business: /бизнес план|бизнес съвет|фирмена стратег|business plan/iu,
  architect: /архитект|етажен план|architect/iu,
  coach: /треньор|тренировъчен|тренировка|coach/iu,
  chef: /готвач|рецепта|съставки|готвен|recipe/iu,
  writer: /писател|роман|писане на книга|novel/iu, listener: /събеседник/iu,
  artist: /художник|рисуване|фреск|живопис|drawing/iu,
  videographer: /видео оператор|видеозаснемане|камера за видео|videograph/iu,
  poet: /поет|стихотворение|поезия|poetry/iu, musician: /музикант|музикална|композиция|music/iu,
  engineer: /проектант|инженер|engineering/iu, designer: /дизайн|типография|дизайнер|design/iu,
  carpenter: /мебелист|мебели|дърводел|carpent/iu,
  mechanic: /автомонтьор|автомобил|скоростна кутия|car repair/iu,
  guide: /екскурзовод|екскурзия|туристически гид/iu,
  meteorologist: /синоптик|метеоролог|прогноза за времето|weather/iu,
  gardener: /градинар|засаждане|разсад|gardening/iu, petcare: /любимц|ветеринар|pet care/iu,
  hiker: /планинар|планински маршрут|хиж|hiking/iu, hobby: /хоби|настолни игри|hobby/iu,
  work: /работа|работен|проект|клиент|project|client/iu,
};
export function avatarMemoryTopicLabel(topic) {
  return Object.hasOwn(TOPIC_LABELS, topic) ? TOPIC_LABELS[topic] : TOPIC_LABELS.general;
}

export function avatarMemoryTopics(value) {
  const clean = String(value).normalize("NFC").toLowerCase();
  const ids = new Set(Object.entries(TOPICS).filter(([id, pattern]) => TOPIC_LABELS[id] && pattern.test(clean))
    .map(([id]) => id));
  for (const [id, label] of Object.entries(specialistLabels)) {
    if (clean.includes(label.toLowerCase())) ids.add(id);
  }
  if (ids.size > 1) ids.delete("work");
  if (ids.has("fishing")) ids.delete("hobby");
  return [...ids].slice(0, 2);
}

export function avatarClassifiedMemoryTopicIds() {
  return Object.keys(TOPICS);
}

export function avatarMemorySectionIds() {
  return [...avatarClassifiedMemoryTopicIds(), "general"];
}
