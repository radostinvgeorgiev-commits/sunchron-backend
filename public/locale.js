(() => {
  const normalizeCode = (code) => (code === "ns" ? "nso" : code);
  const supported = new Set((window.NovariumLanguages || ["bg", "en"]).map(normalizeCode));
  const preferenceKey = "novarium-language";
  const url = new URL(window.location.href);
  const requested = normalizeCode(url.searchParams.get("lang"));
  const english = new Map(window.NovariumEnglish);
  english.set("Сървър онлайн", "Server online");
  english.set("Сървър офлайн", "Server offline");
  english.set("Действия за разговора", "Conversation actions");
  english.set("Хора", "People");
  english.set("Изтегли разговора", "Download conversation");
  english.set("Свързани приложения", "Connected apps");
  english.set("Инструменти и разрешения", "Tools and permissions");
  english.set("Свързани AI асистенти", "Connected AI assistants");
  english.set("Настройки на профила", "Account settings");
  english.set("Календар", "Calendar");
  english.set("Работно пространство на собственика", "Owner workspace");
  english.set("Управлявай проектите", "Manage projects");
  english.set("Работа и контролен център", "Work and control center");
  english.set("Проекти и задачи", "Projects and tasks");
  english.set("Връзки и разрешения", "Connections and permissions");
  english.set("Аватар и настройки", "Avatar and settings");
  english.set("Покажи деня ми", "Show my day");
  english.set("Обнови задачите", "Refresh tasks");
  english.set("Лични умения и резултати", "Personal skills and results");
  english.set("Помощ и връзки", "Help and links");
  english.set("Работа / Чат", "Work / Chat");
  english.set("Провери връзките", "Check connections");
  english.set("Зареждам…", "Loading…");
  english.set("Зареждам задачите…", "Loading tasks…");
  english.set("Не можах да прочета списъка", "Could not read the list");
  english.set("Нищо за момента", "Nothing for now");
  english.set("отворена", "open");
  english.set("отворени", "open");
  english.set("предстоящо", "upcoming");
  english.set("предстоящи", "upcoming");
  english.set("рутина", "routine");
  english.set("рутини", "routines");
  english.set("Фоновият работник е конфигуриран; изпълнението се доказва от резултатите.", "The background worker is configured; results verify execution.");
  english.set("Фоновото изпълнение още не е конфигурирано.", "Background execution is not yet configured.");
  english.set("Личните изпълними умения не са достъпни или още не са свързани.", "Personal executable skills are unavailable or not yet connected.");
  english.set("Списъкът не можа да се зареди. Обнови или опитай отново.", "The list could not be loaded. Refresh or try again.");
  english.set("Няма задачи в този списък.", "There are no tasks in this list.");
  english.set("Текущи и чакащи", "Current and pending");
  english.set("Насрочени", "Scheduled");
  english.set("Завършени и спрени", "Completed and stopped");
  english.set("AI задачи и резултати в „Проекти“", "AI tasks and results in Projects");
  english.set("Агентът иска да отвори нещо вдясно", "The agent wants to open something on the right");
  english.set("Агентът предлага да отвори вдясно:", "The agent suggests opening on the right:");
  english.set("Не сега", "Not now");
  english.set("Отвори проектите", "Open projects");
  english.set("Отвори свързаните приложения", "Open connected apps");
  const shortcutPhrases = [
    ["Отвори общността", "Open the community"],
    ["Отвори чата с хора", "Open the people chat"],
    ["Отвори профила на аватара", "Open the avatar profile"],
  ];
  for (const [label, fallback] of shortcutPhrases) english.set(label, fallback);
  let saved;
  try {
    if (supported.has(requested))
      localStorage.setItem(preferenceKey, requested);
    saved = normalizeCode(localStorage.getItem(preferenceKey));
  } catch {
    // The URL preference also works when storage is unavailable.
  }
  const browserLanguage = navigator.language?.toLowerCase().split("-")[0];
  let language = [requested, saved, browserLanguage, "en"].find((code) =>
    supported.has(code),
  );
  // A language the person chose here is not translated again by the
  // browser (Chrome's "always translate" would turn English back into
  // Bulgarian, for example).
  let noTranslateMeta = null;
  if (language === requested || language === saved) {
    document.documentElement.setAttribute("translate", "no");
    if (!document.querySelector('meta[name="google"][content="notranslate"]')) {
      noTranslateMeta = document.createElement("meta");
      noTranslateMeta.name = "google";
      noTranslateMeta.content = "notranslate";
      document.head.append(noTranslateMeta);
    }
  }
  let catalog = english;
  const normalize = (value) => value.replace(/\s+/gu, " ").trim();
  const attributes = [
    "aria-label",
    "title",
    "placeholder",
    "alt",
    "content",
    "data-starter",
  ];
  const rtl = new Set(["ar", "fa", "he", "ps", "sd", "ur", "yi"]);

  const currentLabels = {
    de: ["Server ist online", "Server ist offline", "Unterhaltungsaktionen", "Unterhaltung herunterladen"],
    es: ["Servidor en línea", "Servidor sin conexión", "Acciones de conversación", "Descargar conversación"],
    fr: ["Serveur en ligne", "Serveur hors ligne", "Actions de la conversation", "Télécharger la conversation"],
  };
  // The new four-section navigation must not mix a Bulgarian label into an
  // otherwise translated rail, even for compact locale catalogs.
  const navigationKeys = ["Chat", "My day", "People", "More", "Community", "Projects", "Account"];
  const navigationLabels = {
    ar: ["الدردشة", "يومي", "الأشخاص", "المزيد", "المجتمع", "المشاريع", "الحساب"],
    de: ["Chat", "Mein Tag", "Personen", "Mehr", "Gemeinschaft", "Projekte", "Konto"],
    el: ["Συνομιλία", "Η μέρα μου", "Άνθρωποι", "Περισσότερα", "Κοινότητα", "Έργα", "Λογαριασμός"],
    es: ["Chat", "Mi día", "Personas", "Más", "Comunidad", "Proyectos", "Cuenta"],
    fr: ["Chat", "Ma journée", "Personnes", "Plus", "Communauté", "Projets", "Compte"],
    hi: ["चैट", "मेरा दिन", "लोग", "और", "समुदाय", "प्रोजेक्ट", "खाता"],
    it: ["Chat", "La mia giornata", "Persone", "Altro", "Comunità", "Progetti", "Account"],
    nl: ["Chat", "Mijn dag", "Mensen", "Meer", "Gemeenschap", "Projecten", "Account"],
    pl: ["Czat", "Mój dzień", "Ludzie", "Więcej", "Społeczność", "Projekty", "Konto"],
    pt: ["Chat", "Meu dia", "Pessoas", "Mais", "Comunidade", "Projetos", "Conta"],
    ro: ["Chat", "Ziua mea", "Persoane", "Mai multe", "Comunitate", "Proiecte", "Cont"],
    sr: ["Чет", "Мој дан", "Људи", "Више", "Заједница", "Пројекти", "Налог"],
    tr: ["Sohbet", "Günüm", "Kişiler", "Daha fazla", "Topluluk", "Projeler", "Hesap"],
    uk: ["Чат", "Мій день", "Люди", "Більше", "Спільнота", "Проєкти", "Обліковий запис"],
    ur: ["چیٹ", "میرا دن", "لوگ", "مزید", "برادری", "منصوبے", "اکاؤنٹ"],
    zh: ["聊天", "我的一天", "联系人", "更多", "社区", "项目", "账户"],
  };
  const currentLabelKeys = [
    "Server online",
    "Server offline",
    "Conversation actions",
    "Download conversation",
  ];

  const shortcutLabels = {
    ar: ["افتح المجتمع", "افتح الدردشة مع الآخرين", "افتح ملف الأفاتار"],
    de: ["Öffne die Community", "Öffne den Chat mit anderen", "Öffne das Avatarprofil"],
    el: ["Άνοιξε την κοινότητα", "Άνοιξε τη συνομιλία με άλλους", "Άνοιξε το προφίλ του avatar"],
    es: ["Abre la comunidad", "Abre el chat con otras personas", "Abre el perfil del avatar"],
    fr: ["Ouvre la communauté", "Ouvre le chat avec les autres", "Ouvre le profil de l’avatar"],
    hi: ["समुदाय खोलें", "लोगों के साथ चैट खोलें", "अवतार की प्रोफ़ाइल खोलें"],
    it: ["Apri la community", "Apri la chat con altre persone", "Apri il profilo dell’avatar"],
    nl: ["Open de community", "Open de chat met anderen", "Open het avatarprofiel"],
    pl: ["Otwórz społeczność", "Otwórz czat z innymi", "Otwórz profil awatara"],
    pt: ["Abre a comunidade", "Abre o chat com outras pessoas", "Abre o perfil do avatar"],
    ro: ["Deschide comunitatea", "Deschide chatul cu alte persoane", "Deschide profilul avatarului"],
    sr: ["Отвори заједницу", "Отвори чет са другим људима", "Отвори профил аватара"],
    tr: ["Topluluğu aç", "İnsanlarla sohbeti aç", "Avatar profilini aç"],
    uk: ["Відкрий спільноту", "Відкрий чат з іншими людьми", "Відкрий профіль аватара"],
    ur: ["کمیونٹی کھولیں", "لوگوں سے چیٹ کھولیں", "اوتار کا پروفائل کھولیں"],
    zh: ["打开社区", "打开与他人的聊天", "打开头像资料"],
  };

  async function load() {
    if (language !== "en" && language !== "bg") {
      try {
        const response = await fetch(`/locales/${language}.json`);
        if (!response.ok) throw new Error("Language catalog is unavailable.");
        const translated = await response.json();
        navigationLabels[language]?.forEach((label, index) => {
          translated[navigationKeys[index]] = label;
        });
        currentLabels[language]?.forEach((label, index) => {
          translated[currentLabelKeys[index]] = label;
        });
        shortcutLabels[language]?.forEach((label, index) => {
          translated[shortcutPhrases[index][1]] = label;
        });
        catalog = new Map(
          Array.from(english, ([key, fallback]) => [
            key,
            Object.hasOwn(translated, fallback)
              ? translated[fallback]
              : fallback,
          ]),
        );
      } catch {
        language = "en";
        // The chosen language did not load, so the page is English the person
        // did not choose: the browser may offer to translate it again.
        document.documentElement.removeAttribute("translate");
        noTranslateMeta?.remove();
      }
    }
    document.documentElement.lang = language;
    document.documentElement.dir = rtl.has(language) ? "rtl" : "ltr";
    // "Свържи Google" opens Google's screens in the same language.
    try {
      document.cookie = `novarium_language=${language}; Path=/api/google; Max-Age=31536000; SameSite=Lax${
        location.protocol === "https:" ? "; Secure" : ""
      }`;
    } catch {
      // Without it, Google shows its screens in the account's language.
    }
  }

  function text(value, values = {}) {
    const translated =
      language === "bg" ? value : (catalog.get(normalize(value)) ?? value);
    return translated.replace(/\{(\w+)\}/gu, (match, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : match,
    );
  }

  function makeSwitch() {
    const select = document.createElement("select");
    select.className = "language-select";
    select.setAttribute("aria-label", text("Език на интерфейса"));
    const names = new Intl.DisplayNames(["en"], { type: "language" });
    const prettyName = (code) =>
      code === "nso" ? "Northern Sotho" : names.of(code);
    for (const code of [...supported].sort((a, b) =>
      prettyName(a).localeCompare(prettyName(b), "en"),
    )) {
      const nativeName =
        code === "nso"
          ? "Sesotho sa Leboa"
          : new Intl.DisplayNames([code], { type: "language" }).of(code);
      const label = nativeName
        ? nativeName.charAt(0).toLocaleUpperCase(code) + nativeName.slice(1)
        : prettyName(code);
      const option = new Option(
        label,
        code,
        false,
        code === language,
      );
      option.lang = code;
      select.add(option);
    }
    select.addEventListener("change", () => {
      const destination = new URL(window.location.href);
      destination.searchParams.set("lang", select.value);
      window.location.assign(destination.href);
    });
    return select;
  }

  function applyDocumentLanguage() {
    // The authored document is translated before loading chat history or other
    // user data. Runtime UI strings opt in through text().
    if (language !== "bg") {
      const walker = document.createTreeWalker(
        document.documentElement,
        NodeFilter.SHOW_TEXT,
      );
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (
          node.parentElement?.closest(
            "script, style, pre, code, [data-user-content]",
          )
        )
          continue;
        const translated = catalog.get(normalize(node.data));
        if (translated) {
          const [, leading, trailing] = /^(\s*)[\s\S]*?(\s*)$/u.exec(node.data);
          node.data = leading + translated + trailing;
        }
      }
      const selector = attributes
        .map((attr) => (attr === "content" ? "meta[content]" : `[${attr}]`))
        .join(",");
      for (const element of document.querySelectorAll(selector)) {
        for (const attr of attributes) {
          if (element.hasAttribute(attr))
            element.setAttribute(attr, text(element.getAttribute(attr)));
        }
      }
      document
        .querySelector('meta[property="og:locale"]')
        ?.setAttribute("content", language === "en" ? "en_US" : language);
    }
    for (const slot of document.querySelectorAll("[data-language-switch]"))
      slot.append(makeSwitch());

    // Preserve shareable language URLs even when storage is unavailable.
    if (supported.has(requested)) {
      for (const link of document.querySelectorAll("a[href]")) {
        const target = new URL(link.href, location.href);
        if (
          target.origin !== location.origin ||
          !["/", "/plans", "/register", "/help", "/developers"].includes(
            target.pathname,
          ) ||
          link.getAttribute("href").startsWith("#")
        )
          continue;
        target.searchParams.set("lang", language);
        link.href = target.href;
      }
    }
  }

  const documentReady = new Promise((resolve) =>
    document.addEventListener("DOMContentLoaded", resolve, { once: true }),
  );
  const ready = Promise.all([load(), documentReady]).then(
    applyDocumentLanguage,
  );
  window.NovariumLocale = Object.freeze({
    get language() {
      return language;
    },
    get browserLocale() {
      return language === "bg" ? "bg-BG" : language;
    },
    text,
    ready,
  });
})();
