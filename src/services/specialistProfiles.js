// One project memory for every specialist. The engine is the same as the
// writer's book memory (facts kept only with the person's "да", a check of
// new work against them with word-for-word quotes, a draft from a plan,
// files in and out); each specialist only names things in its own words.
export const SPECIALIST_PROFILES = Object.freeze({
  writer: {
    project: "Книга",
    unit: "Глава",
    memory: "Паметта на книгата",
    kinds: { character: "Герой", place: "Място", rule: "Правило", event: "Събитие" },
    expert: "писател и редактор на книга",
    look: "външност, характер, мъртъв герой, който действа, правило на света, място, събитие",
  },
  editor: {
    project: "Ръкопис",
    unit: "Глава",
    memory: "Паметта на ръкописа",
    kinds: { character: "Име и термин", place: "Правопис", rule: "Стил", event: "Решение" },
    expert: "редактор",
    look: "изписване на имена и термини, приет правопис, стил, вече взети редакторски решения",
  },
  lawyer: {
    project: "Дело",
    unit: "Документ",
    memory: "Паметта на делото",
    kinds: { character: "Страна", place: "Срок", rule: "Клауза", event: "Събитие" },
    expert: "юрист",
    look: "страни, суми, срокове, дати, клаузи и вече установени обстоятелства",
  },
  marketing: {
    project: "Кампания",
    unit: "Текст",
    memory: "Паметта на марката",
    kinds: { character: "Аудитория", place: "Канал", rule: "Правило на марката", event: "Оферта" },
    expert: "маркетолог",
    look: "име и тон на марката, цени и оферти, обещания, аудитория, забранени думи",
  },
  teacher: {
    project: "Курс",
    unit: "Урок",
    memory: "Паметта на курса",
    kinds: { character: "Ученик", place: "Тема", rule: "Правило", event: "Изучено" },
    expert: "учител",
    look: "определения, формули, правила, нивото на ученика и вече изучено",
  },
  translator: {
    project: "Превод",
    unit: "Текст",
    memory: "Речникът на превода",
    kinds: { character: "Термин", place: "Име", rule: "Правило", event: "Решение" },
    expert: "преводач",
    look: "приетите преводи на термини и имена, формата на обръщение, правилата за стил",
  },
  programmer: {
    project: "Проект",
    unit: "Файл",
    memory: "Паметта на проекта",
    kinds: { character: "Компонент", place: "Интерфейс", rule: "Правило", event: "Решение" },
    expert: "опитен програмист и софтуерен архитект",
    look: "компоненти, имена на функции и полета, интерфейси и договори на данните, версии, правила за сигурност и код и вече взети архитектурни решения",
    safety:
      "Никога не вграждай реални API ключове, пароли, токени или тайни в кода или примерите — използвай променливи на средата. Пази обратната съвместимост със записаните интерфейси и правила в Паметта на проекта.",
    first: ["place", "rule", "event"],
  },
  business: {
    project: "Бизнес",
    unit: "Документ",
    memory: "Паметта на бизнеса",
    kinds: { character: "Клиент или партньор", place: "Пазар", rule: "Правило", event: "Решение" },
    expert: "бизнес съветник",
    look: "цени, числа, цели, партньори, срокове и вече взети решения",
  },
  architect: {
    project: "Обект",
    unit: "Описание",
    memory: "Паметта на обекта",
    kinds: { character: "Помещение", place: "Размер", rule: "Норма", event: "Решение" },
    expert: "архитект",
    look: "размери, площи, материали, норми, изисквания на клиента и взети решения",
  },
  doctor: {
    project: "Здравен дневник",
    unit: "Запис",
    memory: "Паметта на дневника",
    kinds: { character: "Лекарство", place: "Алергия", rule: "Указание на лекар", event: "Изследване" },
    expert: "здравен асистент (не лекар)",
    look: "лекарства и дози, алергии, указания на лекуващия лекар, стойности от изследвания",
    // Only for the model: the rules of the doctor preset, and what a draft
    // starts with in an emergency. The note is what the person sees.
    safety:
      "Ти не си лекар: не поставяй диагноза, не назначавай лечение и не добавяй лекарства или дози, които ги няма в паметта или в плана.",
    urgent:
      "Ако планът описва болка в гърдите, затруднено дишане, силно кървене, загуба на съзнание или мисли за самонараняване, започни текста с „Обади се веднага на 112.“",
    note: "Това не е лекарски съвет: лечението решава твоят лекар. При болка в гърдите, задух, силно кървене, припадък или мисли за самонараняване се обади веднага на 112.",
    // Checked first when more than 80 facts hold: allergies, the doctor's instructions, the medicines.
    first: ["place", "rule", "character"],
  },
  accountant: {
    project: "Фирма",
    unit: "Документ",
    memory: "Паметта на фирмата",
    kinds: { character: "Контрагент", place: "Сметка", rule: "Правило", event: "Плащане" },
    expert: "счетоводител",
    look: "суми, ДДС, дати, контрагенти, номера на документи и приети правила",
  },
  coach: {
    project: "План",
    unit: "Тренировка",
    memory: "Паметта на плана",
    kinds: { character: "Цел", place: "Ограничение", rule: "Правило", event: "Резултат" },
    expert: "личен треньор",
    look: "цели, травми и ограничения, тежести, повторения, режим и постигнати резултати",
    safety: "Не давай медицински съвети и не увеличавай натоварването при болка, травма, болест или бременност.",
    urgent: "Ако планът описва болка, травма, болест или бременност, започни текста с „Първо говори с лекар.“",
    note: "При болка, болест или бременност първо говори с лекар.",
    // Checked first when more than 80 facts hold: injuries and limits, the rules.
    first: ["place", "rule"],
  },
  chef: {
    project: "Кухня",
    unit: "Рецепта",
    memory: "Паметта на кухнята",
    kinds: { character: "Продукт", place: "Алергия", rule: "Правило", event: "Меню" },
    expert: "готвач",
    look: "алергии и непоносимости, продукти, количества, порции и правила на дома",
    safety: "Никога не предлагай продукт, към който паметта казва, че има алергия или непоносимост, дори като заместител.",
    note: "Проверката помага, но при алергия винаги чети етикета на всеки продукт.",
    // Checked first when more than 80 facts hold: allergies, the rules of the home.
    first: ["place", "rule"],
  },
  listener: {
    project: "Моят свят",
    unit: "Мисъл",
    memory: "Паметта на разговорите",
    kinds: { character: "Човек", place: "Място", rule: "Важно за мен", event: "Случка" },
    expert: "внимателен събеседник",
    look: "хора, случки и неща, които човекът е казал, че са важни за него",
    safety: "Не си психолог и не поставяш диагнози.",
    urgent: "Ако планът говори за самонараняване или опасност, започни текста с „Обади се веднага на 112 или на близък човек.“",
    note: "Не съм психолог. Ако мислиш да си навредиш или си в опасност, обади се веднага на 112 или на близък човек.",
  },
  artist: {
    project: "Ателие",
    unit: "Картина",
    memory: "Паметта на ателието",
    kinds: { character: "Образ", place: "Палитра", rule: "Художествен стил", event: "Творба" },
    expert: "художник и илюстратор",
    look: "визуален стил, цветови палитри, герои, светлина, композиция и формат на изображенията",
  },
  videographer: {
    project: "Студио",
    unit: "Сцена",
    memory: "Паметта на студиото",
    kinds: { character: "Действащо лице", place: "Локация", rule: "Режисьорско правило", event: "Кадър" },
    expert: "видео оператор и режисьор",
    look: "формат на видеото, кадри, движение на камерата, осветление, звук и музика",
  },
  poet: {
    project: "Стихосбирка",
    unit: "Стихотворение",
    memory: "Паметта на стихосбирката",
    kinds: { character: "Лирически герой", place: "Мотив", rule: "Ритъм и рима", event: "Стих" },
    expert: "поет и лирик",
    look: "ритъм, рима, поетични образи, настроение и повтарящи се мотиви",
  },
  musician: {
    project: "Албум",
    unit: "Парче",
    memory: "Паметта на албума",
    kinds: { character: "Инструмент", place: "Тоналност", rule: "Музикален стил", event: "Аранжимент" },
    expert: "музикант и композитор",
    look: "тоналност, темпо, акордови прогресии, инструменти и структура на песента",
  },
  engineer: {
    project: "Технически проект",
    unit: "Чертеж",
    memory: "Паметта на техническия проект",
    kinds: { character: "Възел", place: "Параметър", rule: "Техническа норма", event: "Изчисление" },
    expert: "технически проектант",
    look: "размери, натоварвания, материали, инсталации и технически норми",
    safety: "Не замествай правоспособен инженер-проектант за конструкции, ел./ВиК проекти и строителни разрешения.",
    note: "За конструкции, инсталации и разрешителни винаги потвърди с правоспособен проектант.",
  },
  designer: {
    project: "Дизайн система",
    unit: "Макет",
    memory: "Паметта на дизайна",
    kinds: { character: "Елемент", place: "Цветова палитра", rule: "Дизайн правило", event: "Вариант" },
    expert: "графичен и продуктов дизайнер",
    look: "цветове, шрифтове, йерархия, отстояния, стил на бранда и носители",
  },
  carpenter: {
    project: "Мебелна поръчка",
    unit: "Детайл",
    memory: "Паметта на поръчката",
    kinds: { character: "Модул", place: "Размери в мм", rule: "Материал и обков", event: "Разкрой" },
    expert: "майстор мебелист",
    look: "точни размери в милиметри, плочи, кантове, обков и разкрой",
  },
  mechanic: {
    project: "Автомобил",
    unit: "Преглед",
    memory: "Сервизната книжка",
    kinds: { character: "Част", place: "Симптом или код", rule: "Сервизно правило", event: "Ремонт" },
    expert: "автомонтьор и диагностик",
    look: "марка, модел, двигател, OBD кодове, симптоми и история на сменените части",
    safety: "При спирачки, кормилна уредба, теч на гориво или прегряване предупреди да не се кара и да се посети сервиз.",
    note: "При проблем със спирачки, управление, теч на гориво или прегряване не карай — посети сервиз.",
  },
  guide: {
    project: "Пътуване",
    unit: "Ден",
    memory: "Паметта на пътуването",
    kinds: { character: "Спътник", place: "Дестинация", rule: "Бюджет и темпо", event: "Маршрут" },
    expert: "екскурзовод",
    look: "дати, дестинации, транспорт, резервации, бюджет и интереси на пътуващите",
  },
  meteorologist: {
    project: "Прогноза",
    unit: "Бюлетин",
    memory: "Паметта на прогнозите",
    kinds: { character: "Град или район", place: "Сезон", rule: "Предупреждение", event: "Прогноза" },
    expert: "синоптик",
    look: "населени места, актуални температури, валежи, вятър и метеорологични предупреждения",
  },
  astrologer: {
    project: "Астрология",
    unit: "Карта",
    memory: "Паметта на хороскопа",
    kinds: { character: "Зодия", place: "Асцендент", rule: "Аспект", event: "Транзит" },
    expert: "астролог",
    look: "зодии, рождени дати, асценденти, аспекти и транзити",
  },
  gardener: {
    project: "Градина",
    unit: "Грижа",
    memory: "Паметта на градината",
    kinds: { character: "Растение", place: "Почва", rule: "Сезонна грижа", event: "Засаждане" },
    expert: "градинар",
    look: "растения, почва, поливане, торене и дати на засаждане",
  },
  photographer: {
    project: "Фотосесия",
    unit: "Кадър",
    memory: "Паметта на фотосесията",
    kinds: { character: "Обект", place: "Осветление", rule: "Настройка", event: "Снимка" },
    expert: "фотограф",
    look: "обекти, светлина, обективи, настройки и идеи за кадри",
  },
  petcare: {
    project: "Любимец",
    unit: "Дневник",
    memory: "Паметта на любимеца",
    kinds: { character: "Любимец", place: "Храна", rule: "Ваксина", event: "Преглед" },
    expert: "консултант по грижа за домашни любимци",
    look: "порода, възраст, храна, ваксини, навици и ветеринарни прегледи",
  },
  hiker: {
    project: "Преход",
    unit: "Етап",
    memory: "Паметта на прехода",
    kinds: { character: "Връх или хижа", place: "Пътека", rule: "Екипировка", event: "Изкачване" },
    expert: "планинар",
    look: "върхове, хижи, маршрути, денивелация и екипировка",
  },
  gamer: {
    project: "Игра",
    unit: "Партия",
    memory: "Паметта на игрите",
    kinds: { character: "Игра", place: "Ниво", rule: "Стратегия", event: "Партия" },
    expert: "треньор по игри и хобита",
    look: "игри, правила, стратегии, нива и изиграни партии",
  },
  secretary: {
    project: "Офис",
    unit: "Ден",
    memory: "Паметта на офиса",
    kinds: { character: "Контакт", place: "Среща", rule: "Процедура", event: "Срок" },
    expert: "офис секретар и организатор",
    look: "срещи, задачи, имейли, срокове, протоколи и ежедневна организация",
  },
  trader: {
    project: "Пазар",
    unit: "Анализ",
    memory: "Паметта на пазарите",
    kinds: { character: "Инструмент", place: "Пазар", rule: "Риск правило", event: "Сделка" },
    expert: "анализатор по пазари и управление на риска",
    look: "валутни курсове, крипто и борсови данни, управление на риска и търговски дневник",
    note: "Това е обща информативна и образователна информация, а не финансов или инвестиционен съвет.",
  },
  sports: {
    project: "Спорт",
    unit: "Мач",
    memory: "Спортната памет",
    kinds: { character: "Отбор или играч", place: "Турнир", rule: "Тактика", event: "Мач" },
    expert: "спортен анализатор и статистик",
    look: "отбори, форма, контузии, тактика и официална спортна статистика",
    note: "Само информативен спортен анализ и статистика — без залагания, прогнози за пари или хазарт.",
  },
});

export const DEFAULT_SPECIALIST = "writer";

// Anything that is not one of the 14 names (an array, an object, a typo)
// is the writer, so a saved project always has a plain name.
export function specialistProfile(id) {
  const key = typeof id === "string" && Object.hasOwn(SPECIALIST_PROFILES, id) ? id : DEFAULT_SPECIALIST;
  return { id: key, ...SPECIALIST_PROFILES[key] };
}

// What the page needs: the words and the note for the person, no prompts.
export function publicSpecialistProfile(id) {
  const { id: key, project, unit, memory, kinds, note } = specialistProfile(id);
  return { id: key, project, unit, memory, kinds, ...(note ? { note } : {}) };
}

export function publicSpecialistProfiles() {
  return Object.fromEntries(
    Object.keys(SPECIALIST_PROFILES).map((id) => {
      const words = publicSpecialistProfile(id);
      delete words.id;
      return [id, words];
    }),
  );
}
