// Browser robot: opens the real page in Chromium and presses the buttons a
// person would, on a phone-sized and a desktop-sized screen.
//   node tests/ui/robot.mjs            → against the local stub server
//   node tests/ui/robot.mjs --public https://novariumai.com
//                                      → signed-out checks on the live site
import { communityCalls } from "./community-calls.mjs";
import { webPanel } from "./web-panel.mjs";
import { visibleBrowserEntry } from "./browser-entry-flow.mjs";
import { television } from "./television.mjs";
import { makeZip } from "./make-zip.mjs";
import { FULL_DESCRIPTIONS, MEDIA_DESCRIPTIONS, WEB_SEARCH_FIXTURE_QUERY, startStubServer } from "./stub-server.mjs";
import { appV2 } from "./app-v2.mjs";
import { ownerConsole } from "./owner-console.mjs";
import { dmComposer } from "./dm-composer.mjs";
import { avatarChatMobile } from "./avatar-chat-mobile.mjs";
import { modelPicker } from "./model-picker.mjs";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const publicIndex = process.argv.indexOf("--public");
const publicOrigin = publicIndex > 0 ? process.argv[publicIndex + 1] : "";
const results = [];
let failed = 0;

async function step(name, run) {
  try {
    await run();
    results.push(`✅ ${name}`);
  } catch (error) {
    failed += 1;
    const site = String(error.stack || "").split("\n").find((line) => /tests[\\/]ui[\\/].*:\d+:\d+/u.test(line));
    const reason = [String(error.message).split("\n").slice(0, 12).join(" | "), site?.trim()].filter(Boolean).join(" | ").slice(0, 900);
    results.push(`❌ ${name} — ${reason}`);
    // Shows up as an annotation on the GitHub check.
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=UI robot::${name} — ${reason}`);
  }
}
function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const NAV_GROUPS = [
  "module-avatar-specialists",
  "module-tasks-day",
  "module-memory-files",
  "module-network-calls",
  "module-media",
  "module-store-causes",
  "module-projects-code-terminal",
  "module-browser-links",
];
const NAV_ACTIONS = {
  addons: ["module-store-causes", "#sidebarPluginsBtn"],
  causes: ["module-store-causes", '[data-plus="causes"]'],
  knowledge: ["module-memory-files", '[data-nav-event="novarium:knowledge-files"]'],
  meeting: ["module-media", '[data-nav-event="novarium:meeting"]'],
  search: ["module-browser-links", '[data-nav-event="novarium:web-search"]'],
  compare: ["module-network-calls", '[data-nav-event="novarium:blind-compare"]'],
};
const CHAT_SHORTCUTS = {
  day: "Моят ден", week: "Моята седмица", todos: "Моите задачи",
  google: "Моят Google", addons: "Добавки", dm: "Отвори чата с хора",
  avatar: "Отвори профила на аватара",
};

async function sendShortcut(page, key) {
  await page.locator("#chatInput").fill(CHAT_SHORTCUTS[key]);
  await page.locator("#sendBtn").click();
}
const AVATAR_FIELDS = ["about", "style", "goals", "habits", "limits"];

async function showSidebar(page) {
  // Sidebar drawer is intentionally hidden in the unified single-bar layout;
  // navigation actions are dispatched directly or via the composer bar.
  return page.locator("#sidebar");
}

async function openNavigationGroup(page, id) {
  return page.locator(`#${id}`);
}

async function clickNavigationAction(page, key) {
  const name = { addons: "Добавки", causes: "Каузи (80%)", knowledge: "Библиотека", meeting: "Запис от среща", search: "Търси в интернет", compare: "Сравни модели" }[key];
  if (!name) throw new Error(`Unknown navigation action: ${key}`);
  if (key === "meeting") {
    await page.locator("#attachBtn").click();
    await page.locator('.plus-menu [data-plus="meeting"]').click();
    return;
  }
  await page.locator("#nvRailMore").click();
  const sheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
  if (key === "addons" || key === "causes") {
    await sheet.getByRole("button",{name:"Аватар",exact:true}).click();
    await sheet.getByRole("button",{name:key==="addons"?"Добавки и плъгини":"Каузи (80%)",exact:true}).click();
  } else if (key === "knowledge") {
    if(await page.locator("#nvRailMemory").isVisible()) { await sheet.locator(".v2-sheet-close").click(); await page.locator("#nvRailMemory").click(); }
    else await sheet.getByRole("button",{name:"Памет",exact:true}).click();
    await sheet.getByRole("button",{name:"Библиотека",exact:true}).click();
  } else await sheet.getByRole("button", { name, exact: true }).click();
}

async function checkAvatarMenu(page) {
  const group = page.locator("#sidebarMore");
  expect(
    JSON.stringify(await group.locator(":scope > details").evaluateAll((items) => items.map((item) => item.id))) === JSON.stringify(NAV_GROUPS),
    "менюто няма точно осемте раздела в очаквания ред",
  );
  expect((await group.locator("#memoryBtn").count()) === 1, "„Памет“ не е в „Памет & Файлове“");
  expect((await group.locator('#module-store-causes [data-plus="causes"]').count()) === 1, "липсва единичен вход към каузите");
  expect((await group.locator("#assistantPickerBtn").count()) === 1, "специалистите не са в навигацията");
  expect((await group.locator("#focusBtn").count()) === 1, "липсват задачи");
  expect((await group.locator("#workCenterBtn").count()) === 1, "липсва работният център");
  expect((await page.locator("#communityToolbarBtn").count()) === 0, "има стар бутон за общността");
}

async function waitForAvatarFields(dialog) {
  await dialog.waitFor({ state: "visible", timeout: 5000 });
  // The optional wellness textarea exists even before consent; verify the
  // five named profile fields instead of counting every textarea in the form.
  try {
    await dialog.locator(".avatar-form textarea[name=about]").waitFor({ state: "visible", timeout: 10000 });
  } catch {
    const status = (await dialog.locator(".share-status").innerText()).trim();
    throw new Error(`не се зареди полето „Кой съм“${status ? `: ${status}` : ""}`);
  }
  const fields = await dialog.locator(".avatar-form textarea:not([name=wellnessNotes])").evaluateAll((areas) =>
    areas.map((area) => area.name),
  );
  expect(
    fields.length === AVATAR_FIELDS.length && AVATAR_FIELDS.every((name) => fields.includes(name)),
    `неочаквани полета в профила: ${fields.join(", ")}`,
  );
}

async function withAvatarProfile(page, openMine, testProfile) {
  const dialog = page.locator(".avatar-dialog");
  try {
    await openMine("avatar");
    await waitForAvatarFields(dialog);
    await testProfile(dialog);
  } finally {
    // A failed check must not leave the modal intercepting later clicks.
    if (await dialog.isVisible()) await dialog.locator(".share-close").click({ timeout: 5000 });
  }
}

async function openToolsFromSidebar(page) {
  await page.locator("#brandAccountBtn").click();
  await page.locator("#profileToolsBtn").click();
}

process.on("unhandledRejection", (error) => {
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=UI robot crashed::${String(error?.message || error).split("\n")[0].slice(0, 300)}`);
  console.error(error);
  process.exit(1);
});

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--allow-loopback-in-peer-connection"],
});

async function openPage(origin, viewport, path = "/") {
  const page = await browser.newPage({ viewport, locale: "bg-BG" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  return { page, errors };
}

async function openConversationActions(page) {
  const menu = page.locator("#nvChatActions #chatOptions");
  await menu.locator("summary").waitFor({ state: "visible" });
  if (await menu.getAttribute("open") === null) await menu.locator("summary").click();
  await menu.locator(".chat-options-menu").waitFor({ state: "visible" });
}

async function signedInFlows(origin, requests, label, viewport, feedback, media, memoryWrites = []) {
  const { page, errors } = await openPage(origin, viewport);
  const last = () => page.locator(".assistant-turn").last();
  const openMine = async (key) => {
    if (NAV_ACTIONS[key]) return clickNavigationAction(page, key);
    if (CHAT_SHORTCUTS[key]) return sendShortcut(page, key);
    throw new Error(`Unknown menu action: ${key}`);
  };
  const send = async (text) => {
    await page.fill("#chatInput", text);
    await page.click("#sendBtn");
  };
  const domClick = (selector) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (el) el.click();
    }, selector);
  const assistantSheet = () => page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first();
  const toggleWorkFromMore = async () => {
    if (await page.locator("#nvRailControl").isVisible()) await page.locator("#nvRailControl").click();
    else {
      await page.locator("#nvRailMore").click();
      await assistantSheet().getByRole("button", { name: "Работа", exact: true }).click();
    }
    await assistantSheet().getByRole("button", { name: "Работа / Чат", exact: true }).click();
  };
  const pickSpecialist = async (id) => {
    await page.locator("#composerPluginsBtn").click();
    const sheet = assistantSheet();
    await sheet.locator("[data-v2-specialist-category]").selectOption("all");
    await sheet.locator(`[data-v2-specialist="${id}"]`).click();
  };
  const pickNone = async () => {
    await page.locator("#composerPluginsBtn").click();
    await assistantSheet().locator("[data-v2-assistant-reset]").click();
  };

  await step(`${label}: страницата зарежда без грешки`, async () => {
    expect(await page.locator("#chatInput").isVisible(), "няма поле за писане");
    expect(await page.locator("#sendBtn").isVisible(), "бутонът за изпращане е извън екрана");
    expect(!errors.length, errors[0]);
  });
  await step(`${label}: историята показва последните 5 разговора, другите са в „Още разговори“`, async () => {
    await page.evaluate(() => fetch("/__robot/many-chats?on=1"));
    await page.reload();
    try {
      await page.locator("#nvRailAll").waitFor({ state: "visible", timeout: 10000 });
      await page.click("#nvRailAll");
      await page.locator("#conversationList .conversation-more").waitFor({ state: "visible", timeout: 10000 });
      const shown = await page.locator("#conversationList > .conversation").allTextContents();
      expect(shown.join("|") === "Разговор 1|Разговор 2|Разговор 3|Разговор 4|Разговор 5", `видими са други: ${shown}`);
      const more = page.locator("#conversationList .conversation-more");
      const moreText = (await more.textContent()).trim();
      expect(moreText === "Още разговори", `бутонът е: ${moreText}`);
      expect(await page.locator("#olderConversations").isHidden(), "старите разговори не са скрити");
      await more.click();
      await page.locator("#olderConversations").waitFor({ state: "visible", timeout: 5000 });
      expect((await page.locator("#olderConversations .conversation").count()) === 7, "падащото меню няма 7 разговора");
      expect((await more.getAttribute("aria-expanded")) === "true", "бутонът не казва, че е отворен");
      await more.click();
      expect(await page.locator("#olderConversations").isHidden(), "менюто не се затвори");
      await page.fill("#conversationSearch", "Разговор 12");
      expect((await page.locator("#conversationList .conversation").allTextContents()).join("|") === "Разговор 12", "търсенето не намира стар разговор");
      await page.fill("#conversationSearch", "");
    } finally {
      await page.keyboard.press("Escape").catch(() => {});
      await page.evaluate(() => document.querySelector(".v2-panel:not([hidden]) .share-close")?.click()).catch(() => {});
      await page.evaluate(() => fetch("/__robot/many-chats?on=0")).catch(() => {});
      await page.reload().catch(() => {});
      await page.waitForTimeout(1200);
    }
  });
  await step(`${label}: избор на модел`, async () => {
    await page.click("#modelPickerBtn");
    await page.locator("#modelPickerMenu button", { hasText: "Gemini 3.5 Flash Lite" }).click();
    expect((await page.textContent("#modelPickerLabel")).includes("Gemini"), "етикетът не се смени");
    expect(await page.locator("#modelPickerMenu button", { hasText: "Grok" }).isDisabled(), "несвързан модел може да се избере");
  });
  await step(`${label}: съобщение и отговор от избрания модел`, async () => {
    await send("Здравей");
    await page.waitForTimeout(900);
    expect((await last().innerText()).includes("gemini-2.5-flash-lite"), "отговорът не е от избрания модел");
    expect(requests.at(-1).model === "gemini-2.5-flash-lite", "моделът не е изпратен");
  });
  await step(`${label}: неработещите и излишни бутони под отговора са скрити`, async () => {
    for (const action of ["retry", "retry-model", "speak", "like", "dislike"]) {
      expect(await last().locator(`[data-action="${action}"]`).isHidden(), `бутонът ${action} не е скрит`);
    }
    expect(await page.locator("#voiceBtn").isHidden(), "микрофонът не е скрит");
    expect(await page.locator("#talkBtn").isHidden(), "гласовият бутон не е скрит");
  });
  await step(`${label}: „Запази в Google“ прави Google документ от отговора`, async () => {
    await last().locator('[data-action="save-google"]').click();
    const kinds = await page.locator(".save-google-menu button").allInnerTexts();
    expect(kinds.join("|") === "Google документ", `менюто е ${kinds.join("|")}`);
    await page.locator(".save-google-menu button", { hasText: "Google документ" }).click();
    const note = last().locator(".save-google-note");
    await note.locator("a").waitFor({ timeout: 5000 });
    expect((await note.innerText()).includes("Запазено като Google документ"), "няма потвърждение");
    expect((await note.locator("a").getAttribute("href")).startsWith("https://docs.google.com/document/"), "няма линк към документа");
  });
  await step(`${label}: „Запомни“ под отговора записва и споделя с „Питай моя аватар“`, async () => {
    const before = memoryWrites.length;
    await last().locator('[data-action="remember"]').click();
    const form = last().locator(".remember-form");
    await form.waitFor({ state: "visible", timeout: 5000 });
    await form.locator("textarea").fill("Обичам чай без захар");
    await form.locator(".remember-share input").check();
    await form.locator(".message-edit-buttons .primary").click();
    await page
      .waitForFunction(() => /Запомних/u.test(document.querySelector(".remember-note")?.textContent || ""), null, { timeout: 5000 })
      .catch(() => {});
    const note = await last().locator(".remember-note").innerText();
    expect(note.includes("Запомних: Обичам чай без захар"), `бележката е „${note}“`);
    expect(/Споделих|Добавих/u.test(note), `няма ред за споделянето: „${note}“`);
    const calls = memoryWrites.slice(before).map(({ kind }) => kind).join(",");
    expect(calls === "prepare,confirm,share", `извиквания: ${calls}`);
  });
  await step(`${label}: редакция на изпратено съобщение`, async () => {
    await page.locator(".user-turn").first().locator('[data-action="edit"]').click();
    await page.fill(".message-edit textarea", "Здравей, редактирано");
    await page.click(".message-edit-buttons .primary");
    await page.waitForTimeout(900);
    expect(requests.at(-1).message === "Здравей, редактирано", "редакцията не е изпратена");
    expect((requests.at(-1).recentHistory || []).length === 0, "старата история не е изчистена");
  });
  await step(`${label}: приложена снимка се редактира в чата и се изтегля`, async () => {
    await page.setInputFiles("#imageInput", {
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgYPgPRmAKABf2A/1+6zfzAAAAAElFTkSuQmCC", "base64"),
    });
    await page.locator("#attachmentPreview").waitFor({ state: "visible", timeout: 5000 });
    await send("Направи снимката по-празнична");
    const figure = last().locator(".generated-image");
    await figure.locator("img").waitFor({ state: "visible", timeout: 10000 });
    await page.waitForFunction(() => document.querySelector(".assistant-turn:last-of-type .generated-image img")?.naturalWidth === 48);
    expect((await last().innerText()).includes("Редактирах снимката"), "няма ред за редакцията");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      figure.locator("a[download]").click(),
    ]);
    expect(download.suggestedFilename() === "novarium-kartinka.png", `име: ${download.suggestedFilename()}`);
    // A picture the browser cannot decode is a failure, never a success.
    await page.setInputFiles("#imageInput", {
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgo=", "base64"),
    });
    await page.locator("#attachmentPreview").waitFor({ state: "visible", timeout: 5000 });
    await send("Направи снимката по-празнична (счупена)");
    await page.waitForFunction(() => [...document.querySelectorAll(".assistant-turn")].at(-1)?.innerText.includes("❌"));
    const failedText = await last().innerText();
    expect(!failedText.includes("Редактирах"), `успех при счупена картинка: ${failedText}`);
    expect((await last().locator(".generated-image").count()) === 0, "показана е счупена картинка");
  });
  await step(`${label}: две видеа в чата се слепват в едно с бутона`, async () => {
    const before = await page.locator("figure.generated-video").count();
    for (const [index, prompt] of ["Робот видео 1", "Робот видео 2"].entries()) {
      await page.evaluate((value) => document.dispatchEvent(new CustomEvent("novarium:make-video", { detail: { prompt: value } })), prompt);
      await page.waitForFunction((count) => document.querySelectorAll("figure.generated-video").length >= count, before + index + 1, { timeout: 10000 });
    }
    const join = page.locator(".video-join");
    await join.waitFor({ state: "visible", timeout: 5000 });
    expect((await join.count()) === 1, "бутонът за слепване е повече от един");
    expect((await join.innerText()).includes("Слепи"), `бутонът е: ${await join.innerText()}`);
    await join.click();
    await page.locator("figure.joined-video video").waitFor({ state: "attached", timeout: 10000 });
    const sent = await page.evaluate(() => fetch("/__robot/media").then((r) => r.json()));
    const joined = sent.media.filter((item) => item.path === "/api/videos/join").at(-1);
    expect(joined && joined.lengths.length === 2 && joined.lengths.every((n) => n > 0), "клиповете не стигнаха до сървъра");
  });
  await step(`${label}: бутон „Спри“`, async () => {
    await send("бавно моля");
    await page.waitForTimeout(900);
    expect((await page.locator("#sendBtn i").getAttribute("class")).includes("fa-stop"), "няма бутон Спри");
    await page.click("#sendBtn");
    await page.waitForTimeout(400);
    expect((await page.locator("#sendBtn i").getAttribute("class")).includes("fa-arrow-up"), "бутонът не се върна");
    expect(!(await page.locator("#chatInput").isDisabled()), "полето остана заключено");
    await pickNone();
  });
  await step(`${label}: асистент и подсказка с „/“`, async () => {
    await pickSpecialist("lawyer");
    expect((await page.textContent("#assistantPickerBtn")).includes("Юрист"), "горе не пише избрания специалист");
    await page.type("#chatInput", "/об");
    await page.waitForTimeout(200);
    expect(await page.locator(".slash-menu").isVisible(), "няма меню с подсказки");
    await page.keyboard.press("Enter");
    expect((await page.inputValue("#chatInput")).length > 5, "подсказката не попълни полето");
    await page.type("#chatInput", "договор");
    await page.click("#sendBtn");
    await page.waitForTimeout(900);
    expect(requests.at(-1).assistant === "lawyer", "асистентът не е изпратен");
  });
  await step(`${label}: менюто „+“ има само новите действия, личното е в навигацията`, async () => {
    await page.click("#attachBtn");
    const keys = await page.locator(".plus-menu > button:visible").evaluateAll((buttons) => buttons.map((button) => button.dataset.plus));
    const expected = ["file", "task", "reminder", "compare-documents", "draft", "draw", "video", "meeting", "open-panel"];
    expect(JSON.stringify(keys) === JSON.stringify(expected), `неочаквани действия в „+“: ${keys.join(", ")}`);
    expect(!(await page.locator('.plus-menu [data-plus="assistant"]').count()), "специалистът е и в „+“ (двоен бутон)");
    await page.keyboard.press("Escape");
    await checkAvatarMenu(page);
  });
  await step(`${label}: „Чат“ показва моделите за чат, „Работа“ — моделите за работа`, async () => {
    await toggleWorkFromMore();
    await page.waitForTimeout(300);
    await page.click("#modelPickerBtn");
    let menu = await page.locator("#modelPickerMenu").innerText();
    expect(menu.includes("Vertex Gemini") && !menu.includes("Gemini 3.5 Flash Lite"), `в „Работа“ се виждат чат модели: ${menu}`);
    expect(await page.locator("#composerAvatarTaskBtn + #councilModeBtn").isVisible(), "Съветът е изгубен в Работен режим");
    await page.locator("#modelPickerMenu button", { hasText: "Vertex Gemini" }).click();
    expect((await page.textContent("#modelPickerLabel")).includes("Vertex Gemini"), "моделът за работа не се избра");
    await toggleWorkFromMore();
    await page.waitForTimeout(300);
    await page.click("#modelPickerBtn");
    menu = await page.locator("#modelPickerMenu").innerText();
    expect(menu.includes("Gemini 3.5 Flash Lite") && !menu.includes("Vertex Gemini"), `в „Чат“ се виждат модели за работа: ${menu}`);
    await page.keyboard.press("Escape");
  });
  await step(`${label}: обикновен акаунт няма превключвател „Чат/Работа“`, async () => {
    expect(await page.locator("#interactionModeBar").isHidden(), "старият превключвател още е видим");
    await toggleWorkFromMore();
    await page.evaluate(() => (document.body.dataset.userRole = "member"));
    await page.waitForTimeout(200);
    expect(!(await page.locator("#workModeToolbarBtn").isVisible()), "превключвателят се вижда на член");
    expect((await page.evaluate(() => document.body.dataset.interactionMode)) === "chat", "членът остана в Работа");
    await page.evaluate(() => (document.body.dataset.userRole = "owner"));
  });
  await step(`${label}: началните карти са лични`, async () => {
    await page.click("#nvRailNew");
    await page.waitForTimeout(400);
    const cards = await page.locator("#quickStart").innerText();
    expect(cards.includes("Моят ден") && cards.includes("Помогни ми да реша") && cards.includes("Какво знаеш за мен"), "картите не са новите");
    await page.click('#quickStart [data-starter*="Решението остава мое"]');
    expect((await page.inputValue("#chatInput")).includes("Решението остава мое"), "картата не попълни полето");
    await page.fill("#chatInput", "");
  });
  await step(`${label}: плъгин от единния ред и бутон „Нов чат“`, async () => {
    await page.click("#nvRailNew");
    await page.waitForTimeout(400);
    expect(await page.locator("#nvRailNew").isVisible(), "липсва бутон „Нов чат“ в реда");
    expect(!(await page.locator("#quickStart .assistant-row").count()), "плъгините са и на началния екран (двойни бутони)");
    await pickSpecialist("doctor");
    expect((await page.textContent("#assistantPickerBtn")).includes("Лекар"), "плъгинът не е избран");
    await send("Какво значи висок холестерол?");
    await page.waitForTimeout(900);
    expect(requests.at(-1).assistant === "doctor", "плъгинът не е изпратен");
    await pickNone();
  });
  await step(`${label}: специалистът показва инструментите си, а списък става задачи`, async () => {
    await page.click("#nvRailNew");
    await page.waitForTimeout(400);
    await pickSpecialist("accountant");
    await page.locator(".assistant-tools .assistant-tool").first().waitFor({ timeout: 5000 });
    const tools = await page.locator(".assistant-tools").innerText();
    expect(tools.includes("Gmail") && tools.includes("Търсене в интернет"), `няма инструменти: ${tools}`);
    expect(!(await page.locator(".assistant-tools .assistant-tool-connect").count()), "не трябва да показва „Свържи Google“");
    expect(await page.locator('.assistant-tools [data-tool="gmail"]').isDisabled(), "Gmail работи без връзка");
    await pickNone();
    expect(await page.locator(".assistant-tools").isHidden(), "инструментите останаха без асистент");
    await pickSpecialist("chef");
    await page.locator(".assistant-tools .assistant-tool").first().waitFor({ timeout: 5000 });
    expect(!(await page.locator(".assistant-tools .assistant-tool-connect").count()), "готвачът не иска Google");
    await page.click('.assistant-tools [data-tool="youtube"]');
    const prefilled = await page.inputValue("#chatInput");
    expect(prefilled.startsWith("Обобщи това видео:"), `YouTube не подготви въпроса: ${prefilled}`);
    expect(await page.evaluate(() => document.activeElement?.id === "chatInput"), "полето не е на фокус");
    await page.fill("#chatInput", "");
    expect(await page.locator('.assistant-tools [data-tool="maps"]').isVisible(), "готвачът няма Карти");
    await page.click('.assistant-tools [data-tool="todos"]');
    await page.locator(".todo-dialog").waitFor({ state: "visible", timeout: 5000 });
    await page.locator(".todo-dialog .share-close").click();
    const before = await page.evaluate(async () => (await (await fetch("/api/todos")).json()).items.length);
    await send("Направи ми списък за пазар");
    await last().locator(".answer-todos").waitFor({ timeout: 5000 });
    expect((await last().locator(".answer-todos").innerText()).includes("(3)"), "бутонът не брои 3 точки");
    await last().locator(".answer-todos").click();
    await page.waitForTimeout(400);
    const after = await page.evaluate(async () => (await (await fetch("/api/todos")).json()).items);
    expect(after.length === before + 3, `задачите не се добавиха (${before} → ${after.length})`);
    expect(after.some((item) => item.text === "Яйца"), "звездичките не бяха махнати");
    // Leave the list as it was, so the later "Моите задачи" step starts clean.
    await page.evaluate(async (ids) => {
      for (const id of ids) await fetch(`/api/todos/${id}`, { method: "DELETE" });
    }, after.slice(0, 3).map((item) => item.id));
    await pickNone();
  });
  await step(`${label}: „Писател“ пази книгата и проверява главата`, async () => {
    await pickSpecialist("writer");
    await page.locator('.assistant-tools [data-tool="book"]').waitFor({ timeout: 5000 });
    await page.click('.assistant-tools [data-tool="book"]');
    const panel = page.locator(".book-dialog");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await panel.locator(".book-new-title").fill("Робот книга");
    await panel.locator(".book-new button").click();
    await panel.locator(".book-body").waitFor({ state: "visible", timeout: 5000 });
    await panel.locator(".book-add-kind").selectOption("character");
    await panel.locator(".book-add-name").fill("Мила");
    await panel.locator(".book-add-text").fill("Мила има зелени очи.");
    await panel.locator(".book-add button").click();
    await panel.locator(".book-fact").first().waitFor({ timeout: 5000 });
    expect((await panel.locator(".book-facts").innerText()).includes("зелени очи"), "фактът не се запази");
    // Suggested facts are not kept until the person saves them.
    await panel.locator(".book-extract summary").click();
    await panel.locator(".book-extract-text").fill("Видя кулата на хълма.");
    await panel.locator(".book-extract-run").click();
    await panel.locator(".book-suggestions").waitFor({ state: "visible", timeout: 5000 });
    expect((await panel.locator(".book-fact").count()) === 1, "предложението се запази без „да“");
    await panel.locator(".book-keep").click();
    await page.waitForFunction(() => document.querySelectorAll(".book-dialog .book-fact").length === 2, null, { timeout: 5000 });
    await panel.locator('[data-tab="check"]').click();
    await panel.locator(".book-check-chapter").fill("4");
    await panel.locator(".book-check-text").fill("Сутринта Мила погледна с кафявите си очи към морето.");
    await panel.locator(".book-check-run").click();
    await panel.locator(".book-issue").first().waitFor({ timeout: 5000 });
    const score = await panel.locator(".book-score").innerText();
    expect(score.includes("88/100"), `оценката не е 88: ${score}`);
    const issue = await panel.locator(".book-issue").first().innerText();
    expect(issue.includes("зелени очи") && issue.includes("кафявите си очи"), `няма двата реда: ${issue}`);
    await panel.locator(".book-issue button.primary").click();
    await panel.locator(".book-change input").fill("Мила има кафяви очи.");
    await panel.locator(".book-change button").click();
    await panel.locator(".book-issue-done").waitFor({ timeout: 5000 });
    const facts = await page.evaluate(async () => (await (await fetch("/api/books")).json()).books[0].facts);
    expect(facts.length === 3 && facts[0].untilChapter === 3 && facts[2].fromChapter === 4, "промяната не важи от глава 4");
    // Chapters: a draft from a plan is checked and shown, saved only on "Запази".
    await panel.locator('[data-tab="chapters"]').click();
    await panel.locator(".book-chapter-number").fill("5");
    await panel.locator(".book-draft summary").click();
    await panel.locator(".book-draft-plan").fill("Мила влиза в кулата.");
    await panel.locator(".book-draft-run").click();
    await page.waitForFunction(() => document.querySelector(".book-dialog .book-chapter-text").value.includes("кулата"), null, { timeout: 5000 });
    expect((await panel.locator(".book-chapter").count()) === 0, "черновата се запази без „Запази“");
    await panel.locator(".book-chapter-save").click();
    await panel.locator(".book-chapter").first().waitFor({ timeout: 5000 });
    expect(await panel.locator(".book-export").isVisible(), "няма бутони за изтегляне");
    const exported = await page.evaluate(async (href) => {
      const reply = await fetch(href);
      return { type: reply.headers.get("content-type"), size: (await reply.arrayBuffer()).byteLength };
    }, await panel.locator(".book-export-epub").getAttribute("href"));
    expect(exported.type === "application/epub+zip" && exported.size > 500, "EPUB не се изтегли");
    await page.evaluate(async () => {
      for (const book of (await (await fetch("/api/books")).json()).books) await fetch(`/api/books/${book.id}`, { method: "DELETE" });
    });
    await panel.locator(".share-close").click();
    await pickNone();
  });
  await step(`${label}: всеки специалист има своя памет по проекта (юрист: „Паметта на делото“)`, async () => {
    await pickSpecialist("lawyer");
    await page.locator('.assistant-tools [data-tool="book"]').waitFor({ timeout: 5000 });
    const toolName = await page.locator('.assistant-tools [data-tool="book"]').innerText();
    expect(toolName.includes("Паметта на делото"), `инструментът не е на юриста: ${toolName}`);
    // A book the writer keeps must not show up in the case.
    await page.evaluate(async () => {
      await fetch("/api/books", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Книга на писателя", domain: "writer" }) });
    });
    await page.click('.assistant-tools [data-tool="book"]');
    const panel = page.locator(".book-dialog");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForFunction(() => document.querySelector(".book-dialog h2").textContent === "Паметта на делото", null, { timeout: 5000 });
    // The writer left the panel on "Глави"; another specialist starts clean on "Факти".
    expect((await panel.locator('[data-tab="facts"]').getAttribute("aria-selected")) === "true", "не започва от „Факти“");
    expect((await panel.locator(".book-new button").innerText()).includes("Нов проект"), "бутонът не е за проект");
    await panel.locator(".book-new-title").fill("Иванов срещу Петров");
    await panel.locator(".book-new button").click();
    await panel.locator(".book-body").waitFor({ state: "visible", timeout: 5000 });
    const projects = await panel.locator(".book-select option").allInnerTexts();
    expect(projects.join("|") === "Иванов срещу Петров", `делото вижда и други проекти: ${projects}`);
    const kinds = await panel.locator(".book-add-kind option").allInnerTexts();
    expect(kinds.join(",") === "Страна,Срок,Клауза,Събитие", `видовете не са на юриста: ${kinds}`);
    expect((await panel.locator('[data-tab="chapters"]').innerText()).includes("Части"), "разделът не е „Части“");
    await panel.locator(".book-add-kind").selectOption("place");
    await panel.locator(".book-add-name").fill("Плащане");
    await panel.locator(".book-add-text").fill("Срокът за плащане е 30 дни.");
    await panel.locator(".book-add button").click();
    await panel.locator(".book-fact").first().waitFor({ timeout: 5000 });
    const kindLabel = await panel.locator(".book-fact .book-kind").first().innerText();
    expect(kindLabel.startsWith("Срок"), `видът на факта не е „Срок“: ${kindLabel}`);
    // A file splits at the case's parts with the page's shared splitter; a
    // sentence that starts with „Част 2“ stays text.
    await panel.locator('[data-tab="chapters"]').click();
    await panel.locator(".book-upload summary").click();
    await panel.locator(".book-upload-file").setInputFiles({
      name: "delo.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Част 1 Увод\nИщецът е Иванов.\nРаздел 2\nОтветникът е Петров.\nЧаст 2 от наема се плаща авансово.\nНаемът е 900 лв.\n"),
    });
    await panel.locator(".book-upload-preview").waitFor({ state: "visible", timeout: 5000 });
    const found = await panel.locator(".book-upload-count").innerText();
    expect(found === "Намерих части: 2 · 1. Увод, 2. Част", `файлът не се раздели на две части: ${found}`);
    // Saved, the sentence is in the second part, not a third one.
    await panel.locator(".book-upload-save").click();
    await panel.locator(".book-chapter").nth(1).waitFor({ timeout: 5000 });
    const saved = await page.evaluate(async () => {
      const [lawsuit] = (await (await fetch("/api/books?domain=lawyer")).json()).books;
      const second = (await (await fetch(`/api/books/${lawsuit.id}/chapters/2`)).json()).chapter;
      return { parts: lawsuit.chapters.length, second: second.text };
    });
    expect(
      saved.parts === 2 && saved.second === "Ответникът е Петров.\nЧаст 2 от наема се плаща авансово.\nНаемът е 900 лв.",
      `частите не са като във файла: ${JSON.stringify(saved)}`,
    );
    // The writer does not see the case, and the case does not see the book.
    const lists = await page.evaluate(async () => ({
      writer: (await (await fetch("/api/books?domain=writer")).json()).books.length,
      lawyer: (await (await fetch("/api/books?domain=lawyer")).json()).books.map((book) => book.domain),
    }));
    expect(lists.writer === 1 && lists.lawyer.join() === "lawyer", `паметите се смесиха: ${JSON.stringify(lists)}`);
    await page.evaluate(async () => {
      for (const book of (await (await fetch("/api/books")).json()).books) await fetch(`/api/books/${book.id}`, { method: "DELETE" });
    });
    await panel.locator(".share-close").click();
    await pickNone();
  });
  if (await page.locator(".book-dialog").isVisible()) await page.locator(".book-dialog .share-close").click();
  await step(`${label}: здравният асистент казва за 112 в паметта на дневника`, async () => {
    await pickSpecialist("doctor");
    await page.locator('.assistant-tools [data-tool="book"]').waitFor({ timeout: 5000 });
    await page.click('.assistant-tools [data-tool="book"]');
    const panel = page.locator(".book-dialog");
    await panel.waitFor({ state: "visible", timeout: 5000 });
    await page.waitForFunction(() => document.querySelector(".book-dialog h2").textContent === "Паметта на дневника", null, { timeout: 5000 });
    const note = await panel.locator(".book-safety").innerText();
    expect(note.includes("112"), `няма бележката за 112: ${note}`);
    await panel.locator(".share-close").click();
    await pickNone();
  });
  // Close the panel even when a check above failed, so the next steps can click.
  if (await page.locator(".book-dialog").isVisible()) await page.locator(".book-dialog .share-close").click();
  await step(`${label}: навигацията, профилното меню и изчистеният композитор`, async () => {
    await page.click("#brandAccountBtn");
    const menu = page.locator("#brandAccountMenu");
    await menu.waitFor({ state: "visible", timeout: 5000 });
    expect(await menu.locator("#profileActions:not([hidden]) #profileStatusBtn").isVisible(), "няма „Профил“ в менюто");
    expect(await menu.locator("#profileActions:not([hidden]) .profile-menu-link[href='/plans']").isVisible(), "няма „Планове“ в менюто");
    expect(await menu.locator("#profileActions:not([hidden]) .profile-menu-link[href='/privacy']").isVisible(), "няма „Поверителност“ в менюто");
    expect(await menu.locator("#profileActions:not([hidden]) #sidebarLogoutBtn").isVisible(), "няма „Изход“ в менюто");
    const look = () => page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.seniorMode || ""]);
    expect((await menu.locator("#themeSwitcher [data-theme-choice]").count()) === 4, "няма 4-те теми в менюто");
    try {
      await menu.locator('#themeSwitcher [data-theme-choice="gold"]').click();
      expect((await look())[0] === "gold", `„Златен Премиум“ не смени вида: ${await look()}`);
      const [gold, goldBg] = await page.locator("#appShell").evaluate((node) => {
        const style = getComputedStyle(node);
        return [style.getPropertyValue("--nv-night").trim(), style.getPropertyValue("--v2-bg").trim()];
      });
      expect(gold === "#12100b" && gold === goldBg, `приложението не стана златно: ${gold} / ${goldBg}`);
      await menu.locator("#seniorModeBtn").click();
      expect((await look())[1] === "true", "„Режим за възрастни“ не се включи");
      expect(await menu.locator("#seniorModeBtn").getAttribute("aria-pressed") === "true", "бутонът не показва, че режимът е включен");
      await menu.locator("#seniorModeBtn").click();
      await menu.locator('#themeSwitcher [data-theme-choice="cosmos"]').click();
    } finally {
      await page.evaluate(() => {
        globalThis.NovariumTheme?.setSeniorMode(false);
        globalThis.NovariumTheme?.setTheme("cosmos");
      });
    }
    expect(JSON.stringify(await look()) === JSON.stringify(["cosmos", ""]), `видът не се върна: ${await look()}`);
    expect(await menu.locator("#profileActions").isVisible(), "менюто се затвори при избор на тема");
    await page.keyboard.press("Escape");
    expect(await page.locator(".chat-input-area #liveVoiceMenuBtn").isVisible(), "микрофонът не е долу");
    expect(await page.locator("#brandAccountBar #nvRailNew").isVisible(), "няма единствен вход за нов чат");
    expect(await page.locator("#brandAccountBar #nvRailAll").isVisible(), "няма единствен вход за история");
    expect(await page.locator(".chat-input-area .composer-pickers #modelPickerBtn").isVisible(), "няма избор на модел в композитора");
    expect(await page.locator(".chat-input-area .composer-pickers #composerPluginsBtn").isVisible(), "няма избор на асистент в композитора");
    expect(await page.locator("#nvRailMore").isVisible(), "няма „Още“ в навигацията");
    await page.click("#modelPickerBtn");
    expect(await page.locator("#composerAvatarTaskBtn + #councilModeBtn").isVisible(), "Съветът не е в стратегията");
    await page.keyboard.press("Escape");
    expect(await page.locator("#composerAvatarBtn, #composerNewChatBtn, #composerHistoryBtn, #composerServicesBtn").count() === 0, "дублирани навигационни бутони");
    expect(await page.locator(".chat-input-area #sendBtn").isVisible(), "няма изпращане в композитора");
    expect(await page.locator(".chat-input-area #assistantPickerBtn, .chat-input-area #workModeToolbarBtn").count() === 0, "има дублирани навигационни действия в композитора");
    await page.waitForTimeout(200);
  });
  await step(`${label}: кодът се отваря в десния панел, не като модален слой`, async () => {
    if ((await page.getAttribute("body", "data-user-role")) !== "owner") return;
    await domClick("#codeMenuBtn");
    await page.waitForFunction(() => document.getElementById("codeWorkspace")?.open, null, { timeout: 5000 });
    const state = await page.evaluate(() => {
      const dialog = document.getElementById("codeWorkspace");
      return {
        inWorkspace: dialog.parentElement.id === "workspacePanel",
        modal: dialog.matches(":modal"),
        chatPresent: Boolean(document.getElementById("chatInput")?.isConnected),
        panelVisible: !document.getElementById("workspacePanel").hidden,
        background: getComputedStyle(dialog).backgroundColor,
      };
    });
    const backgroundChannels = state.background.match(/\d+/gu)?.slice(0, 3).map(Number) || [];
    expect(
      state.inWorkspace && !state.modal && state.chatPresent && state.panelVisible && backgroundChannels.reduce((sum, channel) => sum + channel, 0) < 300,
      `кодът покрива чата или не спазва тъмната тема: ${JSON.stringify(state)}`,
    );
    await page.locator("#codeWorkspace form[method=dialog] button").click();
    await page.waitForFunction(() => !document.getElementById("codeWorkspace")?.open, null, { timeout: 5000 });
  });
  await step(`${label}: кодът в отговора се чете`, async () => {
    await send("Покажи команда за инсталиране");
    // The answer comes in parts and the page draws it again with each part,
    // so the code is read once the whole answer is in (the box is free
    // again), from the page as it is at that moment.
    const read = await page
      .waitForFunction(
        () => {
          const element = [...document.querySelectorAll(".assistant-turn")].at(-1)?.querySelector("pre");
          const code = element?.querySelector("code") || element;
          if (!code?.isConnected || document.getElementById("chatInput").disabled) return null;
          if (!code.textContent.includes("npm install")) return null;
          const rgb = (value) => (value.match(/\d+(\.\d+)?/gu) || []).slice(0, 3).map(Number);
          const light = (value) => {
            const [r = 0, g = 0, b = 0] = rgb(value).map((part) => {
              const x = part / 255;
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const [text, back] = [light(getComputedStyle(code).color), light(getComputedStyle(element).backgroundColor)];
          return {
            contrast: (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05),
            left: parseFloat(getComputedStyle(element).paddingLeft),
            text: code.textContent,
          };
        },
        null,
        { timeout: 8000 },
      )
      .catch(() => null);
    const look = read ? await read.jsonValue() : null;
    expect(look, `няма кода в целия отговор: ${(await last().innerText().catch(() => "")).slice(0, 160)}`);
    expect(look.contrast >= 4.5, `кодът не се чете, контраст ${look.contrast.toFixed(1)}`);
    expect(look.left >= 8, `няма отстъп отляво (${look.left}px), първата буква се реже`);
  });
  await step(`${label}: „Добавки“: пиша код, пробвам го, одобрявам го и всеки го пуска`, async () => {
    await openMine("addons");
    const box = page.locator(".addon-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.locator('[data-tab="mine"]').click();
    const name = `Времето ${label}`;
    await box.locator('.addon-editor [name="name"]').fill(name);
    await box.locator(".addon-test").click();
    await box.locator(".addon-editor + .addon-output").waitFor({ state: "visible", timeout: 8000 });
    const tried = await box.locator(".addon-editor + .addon-output").innerText();
    expect(tried.includes("7.5°C"), `пробата не върна времето: ${tried}`);
    await box.locator(".addon-save").click();
    const mineRow = box.locator(".addon-mine .addon-item", { hasText: name });
    await mineRow.waitFor({ timeout: 5000 });
    expect((await mineRow.innerText()).includes("Само за мен"), "новата добавка не е лична");
    await mineRow.locator('[data-action="submit"]').click();
    await mineRow.locator(".addon-pending").waitFor({ timeout: 5000 });
    await box.locator('[data-tab="review"]').click();
    const reviewRow = box.locator(".addon-review .addon-item", { hasText: name });
    await reviewRow.waitFor({ timeout: 5000 });
    expect((await reviewRow.locator(".addon-code").textContent()).includes("function run"), "прегледът не показва кода");
    await reviewRow.locator('[data-action="approve"]').click();
    await reviewRow.waitFor({ state: "detached", timeout: 5000 });
    await box.locator('[data-tab="store"]').click();
    const storeRow = box.locator('[data-pane="store"] .addon-item', { hasText: name });
    await storeRow.waitFor({ timeout: 5000 });
    await storeRow.locator('[data-action="run-store"]').click();
    await storeRow.locator(".addon-output").waitFor({ state: "visible", timeout: 8000 });
    expect((await storeRow.locator(".addon-output").innerText()).includes("7.5°C"), "добавката от магазина не работи");
    await storeRow.locator('[data-action="to-chat"]').click();
    expect((await page.inputValue("#chatInput")).includes("7.5°C"), "резултатът не стигна до чата");
    expect(await box.isHidden(), "прозорецът не се затвори");
    await page.fill("#chatInput", "");
  });
  await step(`${label}: „Работа с Claude“ връща текст и файл за изтегляне`, async () => {
    await page.locator("#composerAvatarTaskBtn").click();
    await assistantSheet().getByRole("button",{name:"Специална задача с Claude · 10 единици",exact:true}).click();
    const box = page.locator(".addon-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    const pane = box.locator('[data-pane="claude"]');
    await pane.waitFor({ state: "visible", timeout: 5000 });
    await pane.locator('input[name="skill"][value="pptx"]').check();
    await pane.locator('[name="task"]').fill("Реклама за NovariumAI");
    page.once("dialog", dialog=>dialog.accept());
    await pane.locator(".claude-work-run").click();
    await pane.locator(".claude-work-output").waitFor({ state: "visible", timeout: 8000 });
    expect((await pane.locator(".claude-work-output").innerText()).includes("Реклама за NovariumAI (pptx)"), "Claude не върна текста");
    const link = pane.locator(':scope > .claude-work-files a', { hasText: "reklama.pptx" });
    await link.waitFor({ timeout: 5000 });
    expect((await link.getAttribute("href")) === "/api/claude-work/files/file_robot", "връзката към файла е грешна");
    await box.locator(".share-close").click();
  });
  await step(`${label}: умение за Claude се прави в „Добавки“ и се ползва в „Работа с Claude“`, async () => {
    await openMine("addons");
    const box = page.locator(".addon-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.locator('[data-tab="mine"]').click();
    await box.locator('.addon-editor [name="kind"]').selectOption("skill");
    expect(await box.locator('.addon-editor [name="code"]').isHidden(), "кодът се вижда при умение");
    const name = `Реклами ${label}`;
    await box.locator('.addon-editor [name="name"]').fill(name);
    await box.locator('.addon-editor [name="instructions"]').fill("Пиши кратки и весели реклами.");
    await box.locator(".addon-save").click();
    const row = box.locator(".addon-mine .addon-item", { hasText: name });
    await row.waitFor({ timeout: 5000 });
    await row.locator('[data-action="use-claude"]').click();
    const pane = box.locator('[data-pane="claude"]');
    await pane.waitFor({ state: "visible", timeout: 5000 });
    const choice = pane.locator(".claude-work-addons label", { hasText: name }).locator("input");
    await choice.waitFor({ timeout: 5000 });
    expect(await choice.isChecked(), "умението не е избрано");
    await pane.locator('[name="task"]').fill("Реклама");
    page.once("dialog", dialog=>dialog.accept());
    await pane.locator(".claude-work-run").click();
    await pane.locator(".claude-work-output").waitFor({ state: "visible", timeout: 8000 });
    await page.waitForFunction(() => document.querySelector(".claude-work-output")?.textContent.startsWith("Умения:"), null, { timeout: 8000 });
    expect((await pane.locator(".claude-work-output").innerText()).includes(name), "умението не стигна до Claude");
    await box.locator(".share-close").click();
    await openMine("addons");
    await box.locator('[data-tab="mine"]').click();
    await row.locator('[data-action="delete"]').click().catch(() => null);
    await box.locator(".share-close").click();
  });
  await step(`${label}: запис от среща става обобщение и задачи`, async () => {
    const chooser = page.waitForEvent("filechooser", { timeout: 5000 });
    await openMine("meeting");
    await (await chooser).setFiles({ name: "среща.m4a", mimeType: "audio/mp4", buffer: Buffer.alloc(4096, 1) });
    await last().locator(".answer-todos").waitFor({ timeout: 8000 });
    const sent = requests.find((item) => item.meeting);
    expect(sent?.type === "audio/mp4" && sent.name === "среща.m4a" && sent.size === 4096, `записът не стигна: ${JSON.stringify(sent)}`);
    const answer = await last().innerText();
    expect(answer.includes("Среща за бюджета") && answer.includes("Моите файлове"), `няма обобщение: ${answer.slice(0, 200)}`);
    expect((await last().locator(".answer-todos").innerText()).includes("(2)"), "бутонът не брои 2 задачи");
    const before = await page.evaluate(async () => (await (await fetch("/api/todos")).json()).items.length);
    await last().locator(".answer-todos").click();
    await page.waitForTimeout(400);
    const after = await page.evaluate(async () => (await (await fetch("/api/todos")).json()).items);
    expect(after.length === before + 2, "задачите от срещата не се добавиха");
    await page.evaluate(async (ids) => {
      for (const id of ids) await fetch(`/api/todos/${id}`, { method: "DELETE" });
    }, after.slice(0, 2).map((item) => item.id));
  });
  await step(`${label}: собствен асистент`, async () => {
    await page.locator("#composerPluginsBtn").click();
    await assistantSheet().locator("[data-v2-specialist-category]").selectOption("custom");
    await assistantSheet().locator("[data-v2-custom-new]").click();
    await page.fill(".library-form input", "Моят счетоводител");
    await page.fill(".library-form textarea", "Отговаряй като счетоводител.");
    await page.click(".library-form .primary");
    await page.waitForTimeout(400);
    expect((await page.textContent("#assistantPickerBtn")).includes("Моят счетоводител"), "асистентът не е избран");
    await send("Въпрос към моя асистент");
    await page.waitForTimeout(900);
    expect(String(requests.at(-1).assistant).startsWith("custom:"), "собственият асистент не е изпратен");
    await pickNone();
  });
  await step(`${label}: собствена подсказка`, async () => {
    await page.type("#chatInput", "/зап");
    await page.waitForTimeout(200);
    await page.keyboard.press("Enter");
    await page.fill(".library-form input", "оферта");
    await page.fill(".library-form textarea", "Напиши оферта за ");
    await page.click(".library-form .primary");
    await page.waitForTimeout(400);
    await page.type("#chatInput", "/оф");
    await page.waitForTimeout(200);
    await page.keyboard.press("Enter");
    expect((await page.inputValue("#chatInput")).startsWith("Напиши оферта за"), "подсказката не попълни полето");
    await page.fill("#chatInput", "");
    await page.locator("#chatInput").dispatchEvent("input");
  });
  await step(`${label}: „Моите файлове“ — добави и изтрий`, async () => {
    await openMine("knowledge");
    await page.waitForTimeout(300);
    await page.setInputFiles(".knowledge-input", {
      name: "ceni.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Цената на услугата е 120 лева на месец."),
    });
    await page.waitForTimeout(500);
    expect((await page.locator(".knowledge-list").innerText()).includes("ceni.txt"), "файлът не се появи");
    await page.locator(".knowledge-list li button").first().click();
    await page.waitForTimeout(500);
    expect(!(await page.locator(".knowledge-list").innerText()).includes("ceni.txt"), "файлът не се изтри");
    await page.click(".knowledge-dialog .share-close");
  });
  await step(`${label}: архив от Google Takeout влиза в „Моите файлове“`, async () => {
    const zip = makeZip([
      ["Takeout/Keep/Идея.json", JSON.stringify({ title: "Идея", textContent: "Аватар за всеки човек, безплатно.", userEditedTimestampUsec: 1.7e15 })],
    ]);
    await openMine("knowledge");
    await page.waitForTimeout(300);
    await page.setInputFiles(".archive-input", {
      name: "takeout.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(await zip.arrayBuffer()),
    });
    await page.waitForTimeout(1200);
    expect((await page.locator(".knowledge-list").innerText()).includes("Google Keep"), "архивът не се добави");
    await page.locator(".knowledge-list li button").first().click();
    await page.waitForTimeout(400);
    await page.click(".knowledge-dialog .share-close");
  });
  await step(`${label}: „Моят аватар“ — запиши, отвори пак, изтрий`, async () => {
    await withAvatarProfile(page, openMine, async (dialog) => {
      expect(await dialog.locator('textarea[name="wellnessNotes"]').isHidden(), "бележките за здраве се виждат без съгласие");
      await dialog.locator('textarea[name="about"]').fill("Казвам се Робот и проверявам сайта.");
      await dialog.locator(".avatar-save").click();
      await dialog.getByText("Записано. Аватарът и Звездите ти са обновени.").waitFor({ timeout: 5000 });
    });
    await withAvatarProfile(page, openMine, async (dialog) => {
      const about = dialog.locator('textarea[name="about"]');
      expect((await about.inputValue()).includes("Робот"), "профилът не се запази");
      await dialog.locator(".avatar-clear").click();
      await dialog.getByText("Профилът е изтрит.").waitFor({ timeout: 5000 });
      expect((await about.inputValue()) === "", "профилът не се изтри");
    });
  });
  await step(`${label}: неуспешен тест на профила не блокира „Инструменти“`, async () => {
    const simulatedFailure = new Error("симулирана неуспешна проверка");
    try {
      await withAvatarProfile(page, openMine, async () => { throw simulatedFailure; });
      throw new Error("симулираният отказ не стигна до теста");
    } catch (error) {
      if (error !== simulatedFailure) throw error;
    }
    expect(await page.locator(".avatar-dialog").isHidden(), "профилът остана отворен след грешка");
    await openToolsFromSidebar(page);
    await page.locator("#dataDrawerBody .tool-status-card").first().waitFor({ timeout: 5000 });
    await page.locator("#closeDataDrawerBtn").click({ timeout: 5000 });
    expect(await page.locator("#sidebarBackdrop").isHidden(), "подложката на страничното меню блокира чата");
    if (await page.locator("#mobileMenuBtn").isVisible()) {
      expect((await page.locator("#mobileMenuBtn").getAttribute("aria-expanded")) === "false", "страничното меню остана отчетено като отворено");
    }
  });
  await step(`${label}: „Моят Google“ показва бутона за свързване`, async () => {
    await openMine("google");
    await page.waitForTimeout(500);
    expect(await page.locator("#connectGoogleDrive").isVisible(), "няма бутон за свързване");
    expect((await page.locator("#restoreGoogleDrive").count()) === 0, "бутонът за възстановяване се вижда");
    await page.click("#closeDataDrawerBtn");
    await page.waitForTimeout(200);
  });
  await step(`${label}: „Моят Google“ след свързване казва какво работи, без грешка`, async () => {
    await page.evaluate(() => fetch("/__robot/google-light"));
    await openMine("google");
    await page.waitForTimeout(500);
    const drawerText = await page.locator("#dataDrawerBody").innerText();
    expect(drawerText.includes("Google е свързан"), `няма „Google е свързан“: ${drawerText.slice(0, 80)}`);
    expect((await page.locator('#dataDrawerBody a[href*="add=drive"]').count()) === 0, "предлага целия Drive");
    expect(await page.locator("#disconnectGoogleDrive").isVisible(), "няма „Прекъсни връзката“");
    await page.evaluate(() => fetch("/__robot/google-disconnected"));
    await page.click("#closeDataDrawerBtn");
    await page.waitForTimeout(200);
  });
  await step(`${label}: „Чернова от мое име“ записва отговор като чернова`, async () => {
    await page.evaluate(() => fetch("/__robot/google-connected"));
    await openMine("google");
    await page.waitForTimeout(500);
    await page.click("#openMyMail");
    await page.waitForTimeout(500);
    await page.click(".reply-draft");
    await page.waitForTimeout(500);
    const result = await page.locator(".reply-draft-result").innerText();
    expect(result.includes("Здравей, Иване!"), "черновата не се показа");
    expect(result.includes("изпрати сам"), "липсва връзката към черновата");
    await page.evaluate(() => fetch("/__robot/google-disconnected"));
    await page.click("#closeDataDrawerBtn");
    await page.waitForTimeout(200);
  });
  await step(`${label}: „Инструменти“ показва „Работи“ само след истинска проверка`, async () => {
    await page.evaluate(() => fetch("/__robot/google-connected"));
    await openToolsFromSidebar(page);
    await page.locator('[data-live-check="google:gmail"].allow').waitFor({ timeout: 5000 });
    const gmail = await page.locator('[data-live-check="google:gmail"]').innerText();
    expect(gmail.startsWith("Работи · проверено"), `Gmail: ${gmail}`);
    const contacts = page.locator('[data-live-check="google:contacts"]');
    expect((await contacts.innerText()) === "Не отговаря", "отказалите Contacts светят зелено");
    expect((await page.locator(".tool-live-reason", { hasText: "контактите" }).count()) === 1, "няма причина за отказа");
    const youtube = page.locator('[data-live-check="google:youtube"]');
    expect((await youtube.innerText()) === "Още не е разрешен", "неразрешеният YouTube е показан като повреден");
    expect((await page.locator('a.tool-connect-btn[href="/api/google/connect?add=youtube"]').count()) === 1, "няма бутон „Разреши“ за YouTube");
    // A real AI probe must be an explicit, confirmed owner action.
    expect((await page.locator('[data-live-check="core:openai-web-search"]').innerText()).includes("без жива проверка"), "проверката е започнала без избор");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("[data-confirm-core-probe]").click();
    await page.locator('[data-live-check="core:openai-web-search"].allow').waitFor({ timeout: 5000 });
    const photos = await page.locator(".tool-status-card", { hasText: "Снимки" }).innerText();
    expect(photos.includes("Не отговаря") && photos.includes("претоварен"), `снимките светят без проверка: ${photos}`);
    await page.evaluate(() => fetch("/__robot/google-disconnected"));
    await page.click("#closeDataDrawerBtn");
    await page.waitForTimeout(200);
  });
  await step(`${label}: „Активност“ показва хората, съобщенията и рекламите`, async () => {
    await page.evaluate(() => document.getElementById("activityBtn").click());
    await page.locator(".activity-table tbody tr").first().waitFor({ timeout: 5000 });
    const totals = await page.locator(".activity-totals").innerText();
    expect(totals.includes("41") && totals.includes("9"), `сборовете са грешни: ${totals}`);
    expect(totals.includes("регистрирани общо") && totals.includes("7"), `няма всички регистрирани: ${totals}`);
    expect((await page.locator(".activity-table tbody tr").count()) === 2, "липсват дни");
    expect((await page.locator(".activity-table tbody tr").first().innerText()).includes("5 / 1 / 0"), "рекламата не е по варианти");
    await page.click("#closeDataDrawerBtn");
    await page.waitForTimeout(200);
  });
  await step(`${label}: „Моят ден“ показва плана в разговора`, async () => {
    await openMine("day");
    await page.waitForTimeout(600);
    const reply = await last().innerText();
    expect(reply.includes("Най-важното днес"), "планът не се показа");
    expect(reply.includes("Моят Google"), "липсва подсказката за свързване");
    await last().locator(".morning-toggle").click();
    expect(
      (await last().locator(".morning-toggle").getAttribute("aria-pressed")) === "true",
      "бутонът „всяка сутрин“ не се включи",
    );
    expect((await page.evaluate(() => localStorage.getItem("novarium-morning-plan"))) === "on", "изборът не се запази");
  });
  await step(`${label}: „Моята седмица“ показва прегледа и може да идва сама всеки понеделник`, async () => {
    await openMine("week");
    await page.waitForTimeout(600);
    expect((await last().innerText()).includes("Трите най-важни за седмицата"), "прегледът не се показа");
    await last().locator('.morning-toggle[data-period="week"]').click();
    expect((await page.evaluate(() => localStorage.getItem("novarium-weekly-plan"))) === "on", "изборът не се запази");
  });
  await step(`${label}: „Моите задачи“: бележка става на задачи, отмятане и изтриване`, async () => {
    await openMine("todos");
    await page.waitForTimeout(400);
    const box = page.locator(".todo-dialog");
    expect(await box.isVisible(), "прозорецът не се отвори");
    await box.locator("#todoNote").fill("утре да се обадя на счетоводителя и да платя тока до петък");
    await box.locator(".todo-make").click();
    await page.waitForTimeout(400);
    expect((await box.locator(".todo-suggestions input:checked").count()) === 2, "няма две предложени задачи");
    await box.locator(".todo-suggestions input").nth(1).uncheck();
    await box.locator(".todo-keep").click();
    await page.waitForTimeout(400);
    expect((await box.locator(".todo-list .todo-check").count()) === 1, "не се запази само избраната");
    await box.locator("#todoAdd").fill("Купи подарък");
    await box.locator(".todo-add button").click();
    await page.waitForTimeout(400);
    expect((await box.locator(".todo-list .todo-check").count()) === 2, "ръчната задача не се добави");
    const doneBefore = Number((await box.locator(".todo-done-count").innerText()).replace(/\D/gu, "") || 0);
    await box.locator(".todo-list .todo-check").first().check();
    await page.waitForTimeout(400);
    const doneAfter = Number((await box.locator(".todo-done-count").innerText()).replace(/\D/gu, "") || 0);
    expect(doneAfter === doneBefore + 1, "отметнатата не отиде в готови");
    await box.locator(".todo-remove").first().click();
    await page.waitForTimeout(400);
    expect((await box.locator(".todo-list .todo-check").count()) === 0, "задачата не се изтри");
  });
  // Close the window even when a check above failed, so the next steps can click.
  if (await page.locator(".todo-dialog").isVisible()) await page.locator(".todo-dialog .share-close").click();
  await step(`${label}: „Питай моя аватар“: линк, въпрос от посетител и спиране`, async () => {
    expect(await page.locator('#sidebarMore [data-plus="link"]').count() === 0, "има отделен таб за разговор с аватара");
    await openMine("avatar");
    await page.locator(".avatar-dialog .avatar-visitor-link").click();
    const box = page.locator(".avatar-link-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.locator("#avatarLinkName").fill("Мария");
    await box.locator("#avatarLinkKnowledge").fill("Работя от 9 до 17 ч.");
    await box.locator(".avatar-link-save").click();
    await page.waitForFunction(() => document.querySelector(".avatar-link-url input")?.value.includes("/a/"), null, { timeout: 5000 }).catch(() => {});
    const url = await box.locator(".avatar-link-url input").inputValue();
    expect(url.includes("/a/"), "няма линк");
    const visitor = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "bg-BG" });
    // Wait for the card to load instead of a fixed pause; the CI machine is slower than a laptop.
    const nameShown = (want) => visitor.waitForFunction((text) => document.getElementById("avatarName")?.textContent.includes(text), want, { timeout: 8000 }).catch(() => {});
    await visitor.goto(url, { waitUntil: "domcontentloaded" });
    await nameShown("Мария");
    const shownName = await visitor.textContent("#avatarName");
    expect(shownName.includes("Мария"), `посетителят не вижда името (вижда: ${shownName.trim().slice(0, 80)})`);
    await visitor.fill("#avatarQuestion", "Кога работиш?");
    await visitor.click("#avatarAsk button");
    await visitor.waitForFunction(() => document.querySelectorAll(".shared-message.agent").length >= 2 && !document.getElementById("avatarAsk")?.dataset.busy, null, { timeout: 8000 }).catch(() => {});
    expect((await visitor.locator(".shared-message.agent").last().innerText()).includes("9 до 17"), "няма отговор за посетителя");
    await box.locator(".avatar-link-stop").click();
    await page.waitForTimeout(400);
    await visitor.reload();
    await nameShown("не е достъпен");
    expect((await visitor.textContent("#avatarName")).includes("не е достъпен"), "спреният линк още работи");
    await visitor.close();
  });
  if (await page.locator(".avatar-link-dialog").isVisible()) await page.locator(".avatar-link-dialog .share-close").click();
  await step(`${label}: „Нарисувай картинка“ показва картинката`, async () => {
    const before = media.length;
    await page.fill("#chatInput", "котка на луната");
    await page.click("#attachBtn");
    await page.click('[data-plus="draw"]');
    await page.waitForTimeout(600);
    expect((await last().locator(".generated-image img").count()) === 1, "няма картинка");
    expect((await last().locator(".generated-image a[download]").count()) === 1, "няма бутон за изтегляне");
    const asked = media.slice(before);
    expect(asked.length === 1 && asked[0].path === "/api/images" && asked[0].prompt === "котка на луната", `менюто „+“ не изпрати текста от полето: ${JSON.stringify(asked)}`);
    expect((await page.inputValue("#chatInput")) === "", "полето не се изчисти");
  });
  const chatFree = () => page.waitForFunction(() => !document.getElementById("chatInput").disabled, null, { timeout: 10000 });
  // Waits until the page has asked for this many pictures, clips and joins.
  const made = async (total, message) => {
    for (let tries = 0; media.length < total && tries < 100; tries += 1) await page.waitForTimeout(100);
    expect(media.length === total, `${message}: ${media.length} вместо ${total}`);
    await page.waitForTimeout(400);
    await chatFree();
  };
  await step(`${label}: белите карти са скрити, а „Да, направи го“ прави картинките и видеото`, async () => {
    const before = media.length;
    await send("Напиши реклама за кафене с картинки и видео");
    await page.waitForFunction(() => !document.getElementById("chatInput").disabled, null, { timeout: 8000 });
    await page.waitForTimeout(300);
    for (const selector of [".next-step-card:not(.next-step-yes)", ".media-proposals"]) {
      const locator = page.locator(selector);
      if (await locator.count()) {
        expect(await locator.last().isHidden(), `картата ${selector} не е скрита`);
      }
    }
    expect(media.length === before, "направи медия без „ДА ДАВАЙ“");
    const yes = last().locator(".next-step-confirm");
    expect((await yes.innerText()).trim() === "Да, направи го", `бутонът е: ${await yes.innerText()}`);
    // What the person is writing stays in the box.
    await page.fill("#chatInput", "недописано");
    await yes.click();
    await made(before + 3, "бутонът не направи двете картинки и видеото");
    expect(requests.at(-1).message === "да", `бутонът изпрати: ${requests.at(-1).message}`);
    expect((await page.inputValue("#chatInput")) === "недописано", "бутонът изтри написаното в полето");
    await page.fill("#chatInput", "");
    expect((await page.locator(".next-step-yes").count()) === 0, "старият бутон остана");
  });
  await step(`${label}: копираният ред „Следва: напиши „да“…“ също е „да“`, async () => {
    const before = media.length;
    await send("Идея за пост с картинка и бележка");
    await last().locator(".next-step-confirm, .message").first().waitFor();
    await chatFree();
    await send("Следва: напиши „да“ и правя картинката.");
    await made(before + 1, "копираният ред не направи картинката");
  });
  await step(`${label}: клип от 24 секунди — три сцени, после едно видео`, async () => {
    const before = media.length;
    await send("Направи 24-секунден клип за кафене");
    await made(before + 4, "сцените не се направиха и слепиха");
    const asked = media.slice(before);
    expect(asked.slice(0, 3).every((item, at) => item.path === "/api/videos" && item.prompt.startsWith(`Сцена ${at + 1} `) && item.durationSeconds === 8 && item.aspectRatio === "9:16"), `сцените са: ${JSON.stringify(asked)}`);
    expect(asked[3].path === "/api/videos/join" && asked[3].lengths.length === 3, "трите сцени не се слепиха");
    expect((await page.locator(".joined-video").count()) === 1, "няма едно общо видео");
    expect((await page.locator(".messages, #chatMessages").first().innerText()).includes("3 сцени по 8 секунди"), "не пише колко сцени се правят");
  });
  await step(`${label}: „Съвет“ + видео — бутон „Изключи Съвет и направи видеото“`, async () => {
    await page.locator("#councilModeBtn").click();
    await page.locator('input[name="councilProvider"]').first().check();
    await send("Направи ми видео с куче");
    await chatFree();
    expect(requests.at(-1).council === true, "Съветът не е включен в заявката");
    const button = last().locator(".next-step-confirm");
    expect((await button.innerText()).trim() === "Изключи Съвет и направи видеото", "няма бутон");
    await button.click();
    await page.waitForTimeout(300);
    await chatFree();
    const sent = requests.at(-1);
    expect(sent.message === "Направи ми видео с куче" && sent.council === false && sent.withoutCouncil === true, "бутонът не изпрати същото без Съвет");
  });
  await step(`${label}: „Отвори отстрани“ показва документа и графика от таблица`, async () => {
    await page.evaluate(() =>
      globalThis.SynchronChat.append(
        "agent",
        "## Разходи\n\n| Месец | Сума |\n|---|---|\n| Януари | 120 |\n| Февруари | 80,50 |\n| Март | 200 |",
      ),
    );
    await last().locator('button[data-action="open-panel"]').click();
    await page.waitForTimeout(300);
    expect(await page.locator(".doc-panel").isVisible(), "панелът не се отвори");
    expect((await page.locator(".doc-panel-body").innerText()).includes("Разходи"), "липсва текстът");
    await page.click(".doc-chart-button");
    expect((await page.locator(".doc-panel .doc-chart rect").count()) === 3, "графиката няма три стълба");
    await page.click('.doc-panel [data-doc="close"]');
    expect(!(await page.locator(".doc-panel").isVisible()), "панелът не се затвори");
  });
  await step(`${label}: „Каузи“ — предложи, харесай, изтрий`, async () => {
    await openMine("causes");
    await page.waitForTimeout(400);
    await page.fill(".causes-form input", "Детска площадка");
    await page.fill(".causes-form textarea", "Нова площадка за децата в квартала.");
    await page.click(".causes-form button");
    await page.waitForTimeout(400);
    expect((await page.locator(".causes-list").innerText()).includes("Детска площадка"), "каузата не се появи");
    await page.click(".cause-prepare");
    await page.waitForTimeout(400);
    await page.click(".cause-project summary");
    expect((await page.locator(".cause-project-text").innerText()).includes("Цел"), "проектът не се показа");
    await page.click(".cause-like");
    await page.waitForTimeout(300);
    expect((await page.locator(".cause-like").innerText()).includes("0"), "харесването не се смени");
    await page.click(".cause-remove");
    await page.waitForTimeout(300);
    expect(!(await page.locator(".causes-list").innerText()).includes("Детска площадка"), "каузата не се изтри");
    await page.click(".causes-dialog .share-close");
  });
  await step(`${label}: търсене в интернет с източници`, async () => {
    await pickSpecialist("secretary");
    expect(!(await page.locator('.assistant-tools [data-tool="web"]').isVisible()), "има отделен дублиращ бутон за търсене");
    await page.locator("#nvRailMore").click();
    const more = assistantSheet();
    expect((await more.getByRole("button", { name: "Търси в интернет", exact: true }).count()) === 0, "има повторно търсене в Още");
    await more.locator(".v2-sheet-close").click();
    const before = requests.length;
    await send(WEB_SEARCH_FIXTURE_QUERY);
    const source = last().getByRole("link", { name: "Източник едно", exact: true });
    await source.waitFor({ state: "visible" });
    await page.waitForFunction(() => !document.getElementById("chatInput").disabled);
    expect(requests.length === before + 1 && requests.at(-1).message === WEB_SEARCH_FIXTURE_QUERY, "точната заявка не е изпратена веднъж през чата");
    expect((await last().innerText()).includes("Намерен отговор."), "няма отговор от търсенето");
    expect((await source.getAttribute("href")) === "https://example.com/a", "липсва точният линк към източника");
  });
  await step(`${label}: „Потвърди“ изпълнява подготвеното събитие`, async () => {
    await send("Създай събитие в календара: Демо | 2026-11-28 10:00 | 30");
    await page.waitForTimeout(900);
    const reply = await last().innerText();
    expect(reply.includes("Подготвих, но още нищо не е направено"), "няма подготвеното действие");
    const confirm = last().locator(".next-step-confirm");
    expect(await confirm.isVisible(), "няма бутон „Потвърди“");
    await confirm.click();
    await page.waitForTimeout(900);
    expect(
      (await page.locator(".user-turn").last().innerText()).includes("Потвърждавам NovariumAI задача: 11111111-2222-3333-4444-555555555555"),
      "бутонът не изпрати точната команда",
    );
    expect((await last().innerText()).includes("Календарното събитие е създадено: Демо"), "събитието не е потвърдено");
  });
  await step(`${label}: „Откъде знам това“ под отговора`, async () => {
    await send("Откъде знаеш рождения ми ден?");
    await page.waitForTimeout(1200);
    const chips = last().locator(".answer-source");
    expect((await chips.count()) === 2, "няма двата източника под отговора");
    expect((await chips.first().innerText()).includes("Бележки.pdf"), "липсва името на файла");
    await send("Здравей пак");
    await page.waitForTimeout(1200);
    expect((await last().locator(".answer-sources").count()) === 0, "има източници там, където няма такива");
  });
  await step(`${label}: Съвет в колони`, async () => {
    await page.locator("#councilModeBtn").click();
    await page.locator('input[name="councilProvider"][value="vertex-open"]').check();
    await send("Въпрос за Съвета");
    await page.waitForTimeout(900);
    expect(requests.at(-1).council === true, "Съветът не е включен в заявката");
    expect(requests.at(-1).councilProviders?.join(",") === "vertex-gemini,vertex-open", "двата двигателя не са изпратени");
    expect((await page.locator(".council-card").count()) === 2, "няма две колони");
  });
  await step(`${label}: лайковете под отговора са скрити`, async () => {
    const like = page.locator('.assistant-turn[data-provider] [data-action="like"]').last();
    expect(await like.isHidden(), "лайк бутонът не е скрит");
  });
  await step(`${label}: сляпо сравнение`, async () => {
    await page.fill("#chatInput", "Кое е по-добро?");
    await page.locator("#councilModeBtn").click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#councilBlindCompareBtn").click();
    await page.waitForTimeout(500);
    const box = page.locator(".compare-box").last();
    expect(!(await box.innerText()).includes("Claude"), "имената се виждат преди гласуване");
    await box.locator(".compare-votes button").first().click();
    await page.waitForTimeout(300);
    expect((await box.innerText()).includes("Claude Haiku 5.5"), "имената не се показаха след гласуване");
    expect(feedback.at(-1).votes?.[0]?.kind === "win", "гласът не е изпратен");
  });
  await step(`${label}: видимо меню за търсене и изтегляне на разговора`, async () => {
    await openConversationActions(page);
    await page.locator("#conversationFindBtn").click();
    await page.locator("#conversationQuery").fill("договор");
    expect(await page.locator("#conversationFindCount").isVisible(), "няма резултат за търсене");
    await page.locator("#conversationFindClose").click();
    await openConversationActions(page);
    page.once("dialog", (dialog) => dialog.accept());
    const download = page.waitForEvent("download");
    await page.locator("#conversationExportBtn").click();
    expect((await download).suggestedFilename().startsWith("novarium-razgovor-"), "няма текстов експорт");
  });
  await step(`${label}: „Сподели разговора“`, async () => {
    await openConversationActions(page);
    await page.locator("#conversationShareBtn").click();
    await page.click(".share-create");
    await page.waitForTimeout(400);
    expect((await page.inputValue(".share-link input")).includes("/s/"), "няма линк");
    await page.click(".share-close");
  });
  await step(`${label}: „всяка сутрин“ и „всеки понеделник“ идват сами при първото отваряне`, async () => {
    await page.evaluate(() => {
      localStorage.setItem("novarium-morning-plan-day", "2000-01-01");
      localStorage.setItem("novarium-weekly-plan-day", "2000-01-03");
    });
    await page.reload();
    await page.waitForTimeout(3500);
    const turns = await page.locator(".assistant-turn").allInnerTexts();
    expect(turns.some((turn) => turn.includes("Трите най-важни за седмицата")), "седмицата не дойде сама");
    expect((await last().innerText()).includes("Най-важното днес"), "планът не дойде сам");
    await page.reload();
    await page.waitForTimeout(2000);
    expect(!(await page.locator(".assistant-turn").last().innerText().catch(() => "")).includes("Най-важното днес"), "планът дойде втори път в същия ден");
    await page.evaluate(() => {
      localStorage.removeItem("novarium-morning-plan");
      localStorage.removeItem("novarium-weekly-plan");
    });
  });
  await step(`${label}: без грешки в страницата накрая`, async () => expect(!errors.length, errors[0]));
  await page.close();
}

// On narrow phones the buttons under an answer fit in their row and nothing
// scrolls sideways (the „Запомни“ button had pushed the row out at 360px).
async function narrowPhoneRow(origin) {
  for (const width of [320, 360]) {
    await step(`Телефон ${width}px: бутоните под отговора се събират`, async () => {
      const { page, errors } = await openPage(origin, { width, height: 740 });
      try {
        await page.fill("#chatInput", "Здравей");
        await page.click("#sendBtn");
        const row = page.locator(".assistant-turn").last().locator(".message-actions");
        await row.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForTimeout(400);
        const layout = await row.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const chat = document.getElementById("chatMessages");
          const buttons = [...node.querySelectorAll("button")]
            .filter((button) => button.offsetParent)
            .map((button) => button.getBoundingClientRect());
          return {
            buttons: buttons.length,
            rowScroll: node.scrollWidth - node.clientWidth,
            outside: buttons.filter((rect) => rect.left < box.left - 0.5 || rect.right > box.right + 0.5 || rect.right > window.innerWidth).length,
            chatScroll: chat.scrollWidth - chat.clientWidth,
            pageScroll: document.documentElement.scrollWidth - window.innerWidth,
          };
        });
        expect(layout.buttons > 3, `под отговора има ${layout.buttons} бутона`);
        expect(layout.rowScroll <= 0 && layout.outside === 0, `бутоните излизат от реда: ${JSON.stringify(layout)}`);
        expect(layout.chatScroll <= 0 && layout.pageScroll <= 0, `страницата се превърта настрани: ${JSON.stringify(layout)}`);
        expect(!errors.length, errors.join("; "));
      } finally {
        await page.close();
      }
    });
  }
}

async function sharedPage(origin) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 }, "/s/AbCdEfGhIjKlMnOpQrStUvWxYz012345");
  await step("Споделен разговор: страницата показва съобщенията", async () => {
    expect((await page.locator(".shared-message").count()) === 2, "няма две съобщения");
    expect(!errors.length, errors[0]);
  });
  await page.close();
}

// The browser's microphone and voice are replaced by a script: the person
// "says" each line of it in turn and hears the answers.
async function openTalkPage(origin, script) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "bg-BG" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.addInitScript((lines) => {
    window.__talkScript = lines;
    window.__listens = 0;
    window.__spoken = [];
    class FakeRecognition {
      start() {
        window.__listens += 1;
        const said = window.__talkScript.shift() || "";
        setTimeout(() => {
          this.onstart?.();
          if (said) {
            const result = [{ transcript: said }];
            result.isFinal = true;
            this.onresult?.({ resultIndex: 0, results: [result] });
          }
          setTimeout(() => this.onend?.(), 60);
        }, 60);
      }
      stop() {}
      abort() {}
    }
    window.SpeechRecognition = FakeRecognition;
    window.webkitSpeechRecognition = FakeRecognition;
    window.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text;
      }
    };
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speaking: false,
        cancel() {},
        speak(utterance) {
          if (utterance.text) window.__spoken.push(utterance.text);
          setTimeout(() => utterance.onend?.(), 40);
        },
      },
    });
  }, script);
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  return { page, errors };
}

async function talkFlow(origin, requests, media) {
  // The person says Здравей, hears the answer, then says "стоп".
  const { page, errors } = await openTalkPage(origin, ["Здравей", "стоп"]);
  await step("Разговор с глас: слуша, праща сам, чете отговора и спира на „стоп“", async () => {
    const before = requests.length;
    expect(await page.locator("#talkBtn").isVisible(), "няма бутон за разговор с глас");
    expect(await page.locator("#sendBtn").isVisible(), "бутонът за изпращане излезе от екрана");
    await page.click("#talkBtn");
    await page.waitForTimeout(3500);
    expect(requests.length === before + 1, "съобщението не се изпрати само");
    expect((await page.locator(".user-message, .message.user").last().innerText()).includes("Здравей"), "не виждам „Здравей“ в разговора");
    const spoken = await page.evaluate(() => window.__spoken.join(" "));
    expect(spoken.length > 3, "отговорът не беше прочетен на глас");
    expect((await page.evaluate(() => window.__listens)) === 2, "не започна да слуша отново след отговора");
    expect(!(await page.evaluate(() => document.body.classList.contains("talk-mode"))), "„стоп“ не спря разговора");
    expect((await page.locator("#talkBtn").getAttribute("aria-pressed")) === "false", "бутонът остана включен");
    expect(!errors.length, errors[0]);
  });
  await page.close();

  // A spoken „да“ to an answer with pictures and a clip makes them after the
  // reply, and talk mode keeps listening until "стоп". Each one takes a while
  // here, so talk mode finds the chat busy and must wait instead of stopping.
  const yes = await openTalkPage(origin, ["Напиши реклама за кафене с картинки и видео", "да", "стоп"]);
  await step("Разговор с глас: казано „да“ прави картинките и видеото и продължава да слуша", async () => {
    const before = requests.length;
    const madeBefore = media.length;
    await yes.page.evaluate(() => fetch("/__robot/slow-media"));
    try {
      await yes.page.click("#talkBtn");
      await yes.page.waitForFunction(() => !document.body.classList.contains("talk-mode"), null, { timeout: 20000 });
    } finally {
      await yes.page.evaluate(() => fetch("/__robot/fast-media"));
    }
    for (let tries = 0; tries < 50 && media.length < madeBefore + 3; tries += 1) await yes.page.waitForTimeout(100);
    const sent = requests.slice(before).map((request) => request.message);
    expect(sent.join("|") === "Напиши реклама за кафене с картинки и видео|да", `изпратено: ${sent.join("|")}`);
    const asked = media.slice(madeBefore);
    expect(asked.length === 3, `направени са ${asked.length} от 3`);
    expect(asked.every((item) => item.at >= requests.at(-1).doneAt), "започна преди края на отговора");
    const spoken = await yes.page.evaluate(() => window.__spoken.join(" "));
    expect(spoken.includes("Правя 2 картинки и видеото"), "отговорът на „да“ не беше прочетен на глас");
    expect((await yes.page.evaluate(() => window.__listens)) === 3, "не слуша отново след „да“");
    expect((await yes.page.locator("#talkBtn").getAttribute("aria-pressed")) === "false", "бутонът остана включен");
    expect(!yes.errors.length, yes.errors[0]);
  });
  await yes.page.close();
}

async function statusPage(origin, live) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 }, "/status");
  await step(`${live ? "Жив сайт" : "Страница"}: състоянието показва сайта и моделите`, async () => {
    // On the live site the check asks every model for a short answer, which
    // can take longer than a fixed wait (it was 4 s), so wait for the answer.
    await page
      .waitForFunction(() => document.getElementById("statusTitle")?.textContent !== "Проверка…", null, {
        timeout: live ? 45_000 : 3_000,
      })
      .catch(() => {});
    expect((await page.locator(".status-list li").count()) >= 2, "няма редове за сайта и моделите");
    expect((await page.textContent("#statusTitle")) !== "Проверка…", "страницата не се обнови");
    expect(!errors.length, errors[0]);
  });
  await page.close();
}

// „Планове“ on a phone: the example prices for the person's apps are shown,
// and there is nothing to press that would charge for them.
async function plansPage(origin) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 }, "/plans");
  await step("Страница: „Планове“ показва примерните цени +10% без плащане", async () => {
    await page.waitForFunction(() => document.querySelectorAll(".app-subscription").length > 0, null, { timeout: 5000 }).catch(() => {});
    const cards = page.locator("#app-subscriptions .app-subscription");
    expect((await cards.count()) >= 4, `картите са ${await cards.count()}`);
    const first = await cards.first().innerText();
    expect(/Цена на приложението:/u.test(first) && /При нас:/u.test(first), `картата е „${first}“`);
    expect(first.includes("Примерна цена · още не се продава"), "няма надпис за примерна цена");
    expect((await page.locator("#app-subscriptions button, #app-subscriptions a").count()) === 0, "има бутон или линк за плащане");
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width <= 390, `страницата е по-широка от телефона (${width}px)`);
    expect(!errors.length, errors[0]);
  });
  await page.close();
}

// The contact form on /help, the way a person uses it on a phone: write,
// send, see the number. If sending fails, the text is still there.
async function contactForm(origin, contactMessages) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 }, "/help?lang=en#contact");
  const fill = async (message, result) => {
    await page.fill("#contact-name", "Robot");
    await page.fill("#contact-email", "robot@example.test");
    await page.selectOption("#contact-topic", "idea");
    await page.fill("#contact-message", message);
    await Promise.all([page.waitForURL(new RegExp(`contact=${result}`, "u")), page.click('#contact-form button[type="submit"]')]);
    await page.waitForTimeout(800);
  };
  await step("Формуляр за връзка: изпраща и показва номер", async () => {
    const form = await page.locator("#contact-form").boundingBox();
    expect(form && form.x >= 0 && form.x + form.width <= 390, "формулярът излиза извън екрана");
    expect(!(await page.locator("#contact-website").isVisible()), "скритото поле се вижда");
    await fill("A test message from the robot.", "received");
    const status = await page.textContent("#contact-status");
    expect(/ABCD0001/u.test(status) && /Thank you/u.test(status), `няма потвърждение с номер: ${status}`);
    const shown = await page.locator("#contact-status").boundingBox();
    expect(shown && shown.y >= 0 && shown.y + shown.height <= 844, "потвърждението не се вижда без превъртане");
    expect(page.url().includes("lang=en"), "езикът се загуби");
    const sent = contactMessages.at(-1) || {};
    expect(sent.topic === "idea" && sent.email === "robot@example.test", "съобщението не стигна до сървъра");
    expect(sent.website === "", "скритото поле не е празно");
    expect((await page.inputValue("#contact-message")) === "", "текстът остана след изпращане");
  });
  await step("Формуляр за връзка: при грешка текстът остава", async () => {
    await fill("Please keep this text [unavailable]", "unavailable");
    expect((await page.textContent("#contact-status")).includes("not sent"), "няма съобщение за грешка");
    expect((await page.inputValue("#contact-message")) === "Please keep this text [unavailable]", "текстът се загуби");
    expect((await page.inputValue("#contact-email")) === "robot@example.test", "имейлът се загуби");
    expect(!errors.length, errors[0]);
  });
  await page.close();
}

// The start page shows the sign-in card in a window after "Започни безплатно".
async function openSignIn(page) {
  if (await page.locator("#authCard").isVisible()) return;
  await page.locator("[data-open-auth]").filter({ visible: true }).first().click();
  await page.locator("#authCard").waitFor({ state: "visible", timeout: 5000 });
}

async function publicChecks(origin) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 });
  await step("Жив сайт: началото показва NovariumAI и какво прави", async () => {
    await page.waitForTimeout(1500);
    expect(await page.locator("#publicTitle").isVisible(), "няма заглавие");
    expect((await page.textContent(".landing-lead")).includes("Личен AI аватар"), "няма описанието");
    expect(!errors.length, errors[0]);
  });
  await step("Жив сайт: демото „Как помни“ се плъзга отстрани и отговаря без вход", async () => {
    // On a phone the site's links sit in a row under the logo.
    await page.click('.landing-nav a[href="#how"]');
    await page.locator("#how.is-open").waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    await page.click('[data-demo="1"]');
    expect((await page.textContent("[data-demo-output]")).includes("без захар"), "демото не отговори");
    // On a phone the open panel covers the dock and „Започни безплатно“, so
    // close it with ✕ the way a person would before the next step.
    await page.click("#how .landing-panel-close");
    await page.waitForFunction(() => !document.querySelector("#how.is-open"), null, { timeout: 5000 });
  });
  await step("Жив сайт: безплатната проверка на глава е видима без вход", async () => {
    await page.click('.landing-nav a[href="#free-check"]');
    await page.locator("#free-check.is-open").waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    expect(await page.locator('[data-free-check] textarea[name="facts"]').isVisible(), "няма поле за фактите");
    expect(await page.locator('[data-free-check] textarea[name="text"]').isVisible(), "няма поле за главата");
    expect(await page.locator('[data-free-check] button[type="submit"]').isVisible(), "няма бутон за проверка");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  });
  await step("Жив сайт: „Започни безплатно“ отваря входа в прозорче", async () => {
    await openSignIn(page);
    expect(await page.locator("#authCard").isVisible(), "няма прозорец за вход");
    expect(!errors.length, errors[0]);
  });
  await step("Жив сайт: има бутон „Вход с Google“", async () => {
    expect(await page.locator(".auth-google").first().isVisible(), "бутонът липсва");
  });
  await page.close();
  const shared = await openPage(origin, { width: 390, height: 844 }, "/s/AbCdEfGhIjKlMnOpQrStUvWxYz012345");
  await step("Жив сайт: спрян линк показва „не е достъпен“", async () => {
    await shared.page.waitForTimeout(1500);
    expect((await shared.page.textContent("#sharedTitle")).includes("не е достъпен"), "няма съобщение");
    expect(!shared.errors.length, shared.errors[0]);
  });
  await shared.page.close();
  // Only looks: the live robot runs after every release and must not send.
  const help = await openPage(origin, { width: 390, height: 844 }, "/help#contact");
  await step("Жив сайт: формулярът за връзка е в „Помощ“", async () => {
    for (const field of ["#contact-email", "#contact-topic", "#contact-message", '#contact-form button[type="submit"]'])
      expect(await help.page.locator(field).isVisible(), `липсва ${field}`);
    expect(!(await help.page.locator("#contact-website").isVisible()), "скритото поле се вижда");
    expect(!help.errors.length, help.errors[0]);
  });
  await help.page.close();
}

// Signed in on the live site with a test account. Only free actions: no AI
// requests. The account's email and password come from GitHub secrets; without
// them these steps are skipped, not failed.
async function communityChat(origin, viewport) {
  await step(`Чат с хора: смяна на разговор при зареждане (${viewport.width}px)`, async () => {
    const page = await browser.newPage({ viewport, locale: "bg-BG" });
    try {
      const people = [{ id: "first", name: "Мария" }, { id: "second", name: "Иво" }];
      let release;
      const firstResponse = new Promise((resolve) => { release = resolve; });
      let firstRequested;
      const requested = new Promise((resolve) => { firstRequested = resolve; });
      await page.route("**/api/dm**", async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/dm/people") return route.fulfill({ json: { people } });
        if (path === "/api/dm/first") {
          firstRequested();
          await firstResponse;
          return route.fulfill({ json: { messages: [{ id: "private-to-first", body: "До Мария", isMine: true }] } });
        }
        if (path === "/api/dm/second") return route.fulfill({ json: { messages: [] } });
        return route.fulfill({ json: { threads: [] } });
      });

      await page.goto(origin, { waitUntil: "domcontentloaded" });
      await sendShortcut(page, "dm");
      const dialog = page.locator(".community-dialog");
      const directory = dialog.locator(".dm-list-view");
      await directory.getByRole("button", { name: "Мария" }).click({ timeout: 5000 });
      await requested;
      const input = dialog.locator('.dm-composer [name="body"]');
      await input.fill("Чернова до Мария");
      const back = dialog.locator(".dm-back-btn");
      if (await back.isVisible()) await back.click();
      await directory.getByRole("button", { name: "Иво" }).click({ timeout: 5000 });
      await dialog.getByText("Напиши първото съобщение до Иво", { exact: true }).waitFor({ timeout: 5000 });
      expect((await input.inputValue()) === "", "черновата е в чуждия разговор");
      const delayed = page.waitForResponse((response) => response.url().endsWith("/api/dm/first"));
      release();
      await delayed;
      expect((await dialog.locator(".dm-peer-name").textContent()) === "Иво", "сменен е получателят");
      await dialog.getByText("Напиши първото съобщение до Иво", { exact: true }).waitFor({ timeout: 5000 });
      if (await back.isVisible()) await back.click();
      await directory.getByRole("button", { name: "Мария" }).click({ timeout: 5000 });
      await dialog.locator(".dm-bubble").getByText("До Мария").waitFor({ timeout: 5000 });
      expect((await input.inputValue()) === "Чернова до Мария", "черновата е изгубена");
    } finally {
      await page.close();
    }
  });
}

async function liveSignedIn(origin) {
  const email = process.env.ROBOT_TEST_EMAIL || "";
  const password = process.env.ROBOT_TEST_PASSWORD || "";
  if (!email || !password) {
    results.push("⏭ Жив сайт с вход: пропуснато, няма тестов профил (ROBOT_TEST_EMAIL / ROBOT_TEST_PASSWORD)");
    return;
  }
  const { page, errors } = await openPage(origin, { width: 390, height: 844 });
  const openMine = async (key) => {
    if (NAV_ACTIONS[key]) return clickNavigationAction(page, key);
    if (CHAT_SHORTCUTS[key]) return sendShortcut(page, key);
    throw new Error(`Unknown menu action: ${key}`);
  };
  await step("Жив сайт: вход с тестовия профил", async () => {
    await openSignIn(page);
    // New profiles use Google; the old email/password sign-in is folded away.
    expect(await page.locator("#googleSignInBtn").isVisible(), "няма бутон „Продължи с Google“");
    expect((await page.locator("#registerForm").count()) === 0, "още има регистрация с имейл и парола");
    if (!(await page.locator("#loginEmail").isVisible())) {
      await page.click("#passwordSignIn summary");
    }
    await page.fill("#loginEmail", email);
    await page.fill("#loginPassword", password);
    await page.click("#loginBtn");
    await page.locator("#chatInput").waitFor({ state: "visible", timeout: 20000 });
    expect(await page.locator("#sendBtn").isVisible(), "няма бутон за изпращане");
  });
  await step("Жив сайт: телевизията се отваря с бутон и пази гледането в сайта", () => television(page, "live"));
  await step("Жив сайт: аватарът уточнява в долния чат", async () => {
    const fresh = page.locator("#nvRailNew");
    await fresh.waitFor({ state: "visible", timeout: 10000 });
    await fresh.click();
    expect(await page.locator(".avatar-composer-label").isVisible(), "аватарът не се вижда в композитора");
    const send = async (value) => {
      await page.waitForFunction(() => !document.getElementById("chatInput").disabled);
      await page.fill("#chatInput", value);
      await page.click("#sendBtn");
    };
    await send("Направи го");
    await page.locator('[data-avatar-stage="clarification"]').last().waitFor({ timeout: 15000 });
    await send("Отговори само с думите: NovariumAI работи.");
    await page.waitForFunction(() => document.querySelectorAll('[data-avatar-stage="clarification"]').length >= 2);
    await send("да");
    const final = page.locator('[data-avatar-stage="final"]').last();
    await final.waitFor({ timeout: 30000 });
    expect((await final.innerText()).includes("NovariumAI работи"), "уточненото не стигна до крайния модел");
  });
  await step("Жив сайт: вътрешният браузър се отваря, без да затвори чата", () => visibleBrowserEntry(page));
  await step("Жив сайт: чатът и социалната мрежа зареждат", async () => {
    const panel = page.locator(".community-dialog");
    try {
      const directory = page.waitForResponse((response) => response.url().endsWith("/api/dm/people"), { timeout: 10000 });
      await sendShortcut(page, "dm");
      expect((await directory).ok(), "списъкът с хора не се зареди");
      expect(await panel.locator(".dm-search").isVisible(), "няма търсене на разговори");
      const ice = await page.evaluate(async () => {
        const response = await fetch("/api/dm/ice-servers", { cache: "no-store" });
        if (!response.ok) return null;
        return (await response.json()).iceServers.flatMap((item) => item.urls);
      });
      expect(ice?.some((url) => url.startsWith("stun:")), "няма настройки за връзка между браузърите");
      const person = panel.locator(".dm-directory-row").first();
      if (await person.isVisible()) {
        await person.click({ timeout: 5000 });
        expect(await panel.locator(".dm-voice-call-btn").isVisible(), "няма гласово обаждане");
        expect(await panel.locator(".dm-video-call-btn").isVisible(), "няма видеообаждане");
        expect(await panel.locator(".dm-mic-btn").isVisible(), "няма диктовка");
      }
      const feed = page.waitForResponse((response) => response.url().endsWith("/api/community"), { timeout: 10000 });
      await panel.locator('[data-tab="feed"]').click({ timeout: 5000 });
      expect((await feed).ok(), "публикациите не се заредиха");
      expect(await panel.locator(".community-form textarea").isVisible(), "няма поле за публикация");
    } finally {
      if (await panel.isVisible()) await panel.locator(".share-close").click();
    }
  });
  await step("Жив сайт: плугините/специалистите се отварят, гласовите бутони са скрити", async () => {
    const sheet = page.locator(".v2-sheet[open]");
    try {
      await page.locator("#composerPluginsBtn").click();
      await sheet.waitFor({ state: "visible", timeout: 5000 });
      await sheet.locator("[data-v2-specialist]").first().waitFor({ timeout: 8000 });
      const shown = await sheet.locator("[data-v2-specialist]").count();
      expect(shown > 0 && shown <= 8, `началната категория не е ограничена (вижда: ${shown})`);
      await sheet.locator("[data-v2-specialist-category]").selectOption("all");
      expect(await sheet.locator("[data-v2-specialist]").count() >= 13, "пълният каталог е недостъпен");
    } finally {
      if (await sheet.isVisible()) await sheet.locator(".v2-sheet-close").click();
    }
    expect(await page.locator("#talkBtn").isHidden(), "гласовият бутон не е скрит");
  });
  await step("Жив сайт: групата „Още“ събира личните настройки", async () => {
    await checkAvatarMenu(page);
  });
  await step("Жив сайт: „Моите задачи“ записва и трие задача", async () => {
    const label = `Робот проверка ${Date.now()}`;
    await openMine("todos");
    const box = page.locator(".todo-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.locator("#todoAdd").fill(label);
    await box.locator(".todo-add button").click();
    const row = box.locator(".todo-list li", { hasText: label });
    await row.waitFor({ timeout: 10000 });
    await row.locator(".todo-remove").click();
    await row.waitFor({ state: "detached", timeout: 10000 });
  });
  if (await page.locator(".todo-dialog").isVisible()) await page.locator(".todo-dialog .share-close").click();
  await step("Жив сайт: „Добавки“: пробата чете данни от сайт и работи в затворена среда", async () => {
    // Only "Пробвай": nothing is saved on the live site.
    await openMine("addons");
    const box = page.locator(".addon-dialog");
    await box.waitFor({ state: "visible", timeout: 5000 });
    await box.locator('[data-tab="mine"]').click();
    await box.locator(".addon-new").click();
    await box.locator(".addon-test").click();
    const out = box.locator(".addon-test-output");
    await out.waitFor({ state: "visible", timeout: 15000 });
    const shown = await out.innerText();
    expect(/Сега в София: -?\d/u.test(shown), `пробата не върна времето: ${shown}`);
    const probe = await page.evaluate(async () => {
      const call = async (body) => (await fetch("/api/addons/test", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      })).json();
      return {
        closed: await call({ name: "p", code: "function run(){ return [typeof process, typeof require, typeof fetch].join(','); }" }),
        loop: await call({ name: "p", code: "function run(){ while (true) {} }" }),
        inside: await call({ name: "p", code: "function run(i, d){ return d; }", dataUrl: "https://metadata.google.internal/computeMetadata/v1/" }),
      };
    });
    expect(probe.closed.output === "undefined,undefined,undefined", `средата не е затворена: ${JSON.stringify(probe.closed)}`);
    expect(probe.loop.ok === false, "безкрайният цикъл не беше спрян");
    expect(!probe.inside.output, "вътрешен адрес беше прочетен");
    await box.locator(".share-close").click();
  });
  await step("Жив сайт: „Кой съм аз“ се зарежда", async () => {
    await withAvatarProfile(page, openMine, async (dialog) => {
      const consent = dialog.locator('input[name="wellnessConsent"]');
      const wellness = dialog.locator('textarea[name="wellnessNotes"]');
      expect((await wellness.count()) === 1, "няма поле за доброволни бележки");
      expect((await wellness.isVisible()) === (await consent.isChecked()), "видимостта на бележките не следва съгласието");
    });
  });
  // „Инструменти“ with the test account (РАДКО 28.11 14:11: checked with the
  // robot's own account, not his profile). „Разкачи“ and „Свържи“ change only
  // this account's own switch, and „Свържи“ puts it back.
  await step("Жив сайт: „Инструменти“ са тъмни, казват „Свързан“, а „Разкачи“ и „Свържи“ работят", async () => {
    const card = page.locator('[data-tool-card="openai-web-search"]');
    const switchOn = () =>
      page.evaluate(async () => {
        const data = await (await fetch("/api/tools/switches", { cache: "no-store" })).json();
        return data.tools?.find((item) => item.id === "openai-web-search")?.on;
      });
    try {
      await openToolsFromSidebar(page);
      await card.locator(".tool-link-state").waitFor({ timeout: 10000 });
      const look = await page.evaluate(() => {
        const light = (color) => {
          const [r, g, b] = (color.match(/\d+(?:\.\d+)?/gu) || [0, 0, 0]).map(Number);
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        };
        return [...document.querySelectorAll("#dataDrawerBody :is(.connection-control-card, .tool-status-card)")].map((node) => ({
          name: node.querySelector("strong")?.textContent || "",
          card: light(getComputedStyle(node).backgroundColor),
          text: light(getComputedStyle(node.querySelector("strong") || node).color),
        }));
      });
      const bad = look.filter((item) => item.card > 0.5 || item.text < 0.6);
      expect(look.length > 3 && !bad.length, `светла карта или тъмен текст: ${JSON.stringify(bad.slice(0, 2))}`);
      const google = page.locator(".connection-control-card", { hasText: "Google" });
      expect((await google.locator("button", { hasText: /^(Разкачи|Свържи)$/u }).count()) === 1, "Google няма „Разкачи“ или „Свържи“");
      expect((await card.locator(".tool-link-state.on").innerText()) === "Свързан", "търсенето не казва „Свързан“");
      await card.locator('[data-tool-switch][data-tool-on="false"]').click({ timeout: 5000 });
      await card.locator(".tool-link-state.off").waitFor({ timeout: 10000 });
      expect((await switchOn()) === false, "сървърът не спря търсенето");
      await card.locator('[data-tool-switch][data-tool-on="true"]').click({ timeout: 5000 });
      await card.locator(".tool-link-state.on").waitFor({ timeout: 10000 });
      expect((await switchOn()) === true, "сървърът не пусна търсенето пак");
    } finally {
      // Whatever happened above, the test account's search is on again.
      await page
        .evaluate(() =>
          fetch("/api/tools/switches/openai-web-search", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ on: true }),
          }),
        )
        .catch(() => {});
      await page.click("#closeDataDrawerBtn").catch(() => {});
      await page.waitForTimeout(200);
    }
  });
  // The test account is an ordinary person, not the owner: the spending
  // ring is the owner's only, so here it must not be there at all (its place
  // in the row is checked on the stub, as the owner, in composerRow).
  await step("Жив сайт: чистият композитор няма хоризонтален скрол", async () => {
    const look = await page.evaluate(() => {
      const composer = document.querySelector(".chat-input-area");
      const controls = ["#attachBtn", "#liveVoiceMenuBtn", ".composer-pickers #modelPickerBtn", ".composer-pickers #composerPluginsBtn", "#sendBtn"]
        .map((selector) => [selector, Boolean(document.querySelector(selector)?.getClientRects().length)]);
      const ring = document.getElementById("aiSpendRing");
      return {
        controls,
        composerOverflows: composer.scrollWidth > composer.clientWidth + 1,
        ringInComposer: Boolean(ring?.closest(".chat-input-area")),
        owner: document.body.dataset.userRole === "owner",
        ring: Boolean(ring),
      };
    });
    expect(look.controls.every(([, visible]) => visible), `липсва композиторен контрол: ${JSON.stringify(look.controls)}`);
    expect(!look.composerOverflows && !look.ringInComposer, "композиторът има хоризонтален скрол или лимитен пръстен");
    if (!look.owner) expect(!look.ring, "тестовият профил вижда лимита на собственика");
  });
  await step("Жив сайт: без грешки в страницата след вход", async () => expect(!errors.length, errors[0]));
  await page.close();
}

// „Инструменти“ (РАДКО 28.11 13:41–14:11): dark cards that say whether each
// tool is connected, with „Разкачи“ and „Свържи“ on every one; a member sees
// only their own tools and their own Google.
async function toolSwitches(origin) {
  const { page, errors } = await openPage(origin, { width: 390, height: 844 });
  const card = (id) => page.locator(`[data-tool-card="${id}"]`);
  const open = async () => {
    await page.evaluate(() => document.getElementById("toolsBtn").click());
    await card("openai-web-search").locator(".tool-link-state").waitFor({ timeout: 5000 });
  };
  const switchOf = (id) =>
    page.evaluate(async (tool) => {
      const data = await (await fetch("/api/tools/switches", { cache: "no-store" })).json();
      return data.tools.find((item) => item.id === tool)?.on;
    }, id);
  try {
    await step("Телефон: „Инструменти“ са тъмни карти, които казват „Свързан“", async () => {
      await page.evaluate(() => fetch("/__robot/google-connected"));
      await open();
      const look = await page.evaluate(() => {
        const light = (color) => {
          const [r, g, b] = (color.match(/\d+(?:\.\d+)?/gu) || [0, 0, 0]).map(Number);
          return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        };
        return [...document.querySelectorAll("#dataDrawerBody :is(.connection-control-card, .tool-status-card)")].map((node) => ({
          name: node.querySelector("strong")?.textContent || "",
          card: light(getComputedStyle(node).backgroundColor),
          text: light(getComputedStyle(node.querySelector("strong") || node).color),
        }));
      });
      const bad = look.filter((item) => item.card > 0.5 || item.text < 0.6);
      expect(look.length > 5 && !bad.length, `светла карта или тъмен текст: ${JSON.stringify(bad.slice(0, 2))}`);
      const google = page.locator(".connection-control-card", { hasText: "Google" });
      expect((await google.locator(".tool-link-state.on").innerText()) === "Свързан", "Google не казва „Свързан“");
      expect((await google.locator("button", { hasText: "Разкачи" }).count()) === 1, "Google няма „Разкачи“");
      const search = card("openai-web-search");
      expect((await search.locator(".tool-link-state.on").innerText()) === "Свързан", "търсенето не казва „Свързан“");
      expect((await search.locator(".tool-unplug-btn").innerText()) === "Разкачи", "търсенето няма „Разкачи“");
      // YouTube that Google has not allowed yet is not „Свързан“ and has only
      // „Разреши“. The card first says „Свързан“ while its check runs; the
      // „Разреши“ link comes only with the check's answer, so wait for it.
      await card("youtube-channel").locator('a.tool-connect-btn[href="/api/google/connect?add=youtube"]').waitFor({ timeout: 5000 });
      expect((await card("youtube-channel").locator(".tool-link-state").innerText()) === "Не е свързан", "неразрешеният YouTube казва „Свързан“");
      expect((await card("youtube-channel").locator(".tool-unplug-btn").count()) === 0, "неразрешеният YouTube има „Разкачи“");
    });
    await step("Телефон: „Разкачи“ спира инструмента само за човека, „Свържи“ го пуска пак", async () => {
      await card("openai-web-search").locator('[data-tool-switch][data-tool-on="false"]').click();
      await card("openai-web-search").locator(".tool-link-state.off").waitFor({ timeout: 5000 });
      expect((await card("openai-web-search").locator(".tool-link-state").innerText()) === "Разкачен", "не казва „Разкачен“");
      expect((await switchOf("openai-web-search")) === false, "сървърът не го спря");
      await card("openai-web-search").locator('[data-tool-switch][data-tool-on="true"]').click();
      await card("openai-web-search").locator(".tool-link-state.on").waitFor({ timeout: 5000 });
      expect((await switchOf("openai-web-search")) === true, "сървърът не го пусна пак");
      expect(!errors.length, errors.join("; "));
      await page.click("#closeDataDrawerBtn");
    });
    await step("Телефон: човек със свой аватар вижда само своите инструменти и своя Google", async () => {
      await page.evaluate(() => fetch("/__robot/member-session?on=1"));
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1200);
      await open();
      const names = await page.locator("#dataDrawerBody .tool-status-card strong").allInnerTexts();
      expect(!names.includes("GitHub кодов анализ"), "вижда „GitHub кодов анализ“ на собственика");
      expect(!names.includes("Системен контрол") && !names.includes("Снимки"), "вижда проверките на собственика");
      const services = await page.locator(".connection-control-card strong").allInnerTexts();
      expect(services.join(", ") === "Google", `картите горе: ${services.join(", ")}`);
      expect((await card("openai-web-search").locator(".tool-unplug-btn").count()) === 1, "няма „Разкачи“ за своето търсене");
      await page.click("#closeDataDrawerBtn");
    });
  } finally {
    await page.evaluate(() => Promise.all([fetch("/__robot/member-session?on=0"), fetch("/__robot/google-disconnected")])).catch(() => {});
    await page.close();
  }
}

// The composer stays usable at narrow widths, and message actions remain aligned.
// The left bar as on the big AI sites (РАДКО 14.12): on a computer it stands
// on the left with the main buttons and the recent chats; on a phone the ☰
// next to the logo slides it in. The row under the message box stays.
async function leftRail(origin) {
  for (const viewport of [{ width: 1280, height: 800 }, { width: 320, height: 740 }, { width: 390, height: 844 }, { width: 430, height: 844 }]) {
    const phone = viewport.width < 600;
    await step(`${phone ? "Телефон" : "Компютър"}: четири раздела, една история и нов чат (${viewport.width}px)`, async () => {
      await fetch(`${origin}/__robot/many-chats`);
      const { page, errors } = await openPage(origin, viewport);
      try {
        expect(await page.locator("#nvRail .nv-rail-main button").count() === 4, "първичната навигация не съдържа 4 раздела");
        for (const id of ["#nvRailChat", "#nvRailDay", "#nvRailPeople", "#nvRailMore", "#nvRailNew", "#nvRailAll", "#nvRailSearch"]) {
          expect(await page.locator(id).isVisible(), `${id} не се вижда`);
        }
        const box = await page.locator("#nvRail").boundingBox();
        const input = await page.locator("#chatInput").boundingBox();
        expect(phone ? box.y >= input.y + input.height : input.x >= box.width, "навигацията закрива полето");
        await page.click("#nvRailAll");
        await page.locator(".v2-history-sheet-body #conversationList button[data-session-id]").first().waitFor({ state: "visible" });
        const history = page.locator(".v2-history-sheet-body #conversationList button[data-session-id]");
        expect(await history.count() >= 12, "скорошните разговори не са достъпни");
        // The visible close and keyboard Escape must dismiss the route, not
        // merely make an underlying input visible behind the modal.
        const historySheet = page.locator(".v2-sheet[open], .v2-panel:not([hidden])").filter({ has: history.first() });
        await historySheet.locator(".v2-sheet-close").click();
        await historySheet.waitFor({ state: "hidden" });
        await page.click("#nvRailAll");
        await historySheet.waitFor({ state: "visible" });
        await historySheet.locator(".v2-sheet-close").focus();
        await page.keyboard.press("Escape");
        await historySheet.waitFor({ state: "hidden" });
        await page.click("#nvRailAll");
        await historySheet.waitFor({ state: "visible" });
        const openedId = await history.nth(1).getAttribute("data-session-id");
        await history.nth(1).click();
        await historySheet.waitFor({ state: "hidden" });
        await page.waitForFunction((id) => [...document.querySelectorAll("#conversationList button.active[data-session-id]")].some((button) => button.dataset.sessionId === id), openedId, { timeout: 5000 });
        await page.locator("#chatInput").waitFor({ state: "visible" });
        await page.click("#nvRailSearch");
        await page.locator("[data-v2-search-input]").waitFor({ state: "visible", timeout: 5000 });
        await page.locator(".v2-sheet[open], .v2-panel:not([hidden])").first().locator(".v2-sheet-close").click();
        if (!phone) {
          await page.click("#nvRailFold");
          expect((await page.locator("#nvRail").boundingBox()).width < 100, "свитата лента е прекалено широка");
          for (const id of ["#nvRailChat", "#nvRailDay", "#nvRailPeople", "#nvRailMore"]) expect(await page.locator(`${id} span`).isVisible(), "свита лента без етикет");
          await page.click("#nvRailFold");
        }
        if (process.env.ROBOT_SHOT_DIR) await page.screenshot({path: `${process.env.ROBOT_SHOT_DIR}/nav-${viewport.width}.png`});
        expect(!errors.length, errors.join("; "));
      } finally {
        await page.close();
        await fetch(`${origin}/__robot/many-chats?on=0`);
      }
    });
  }
}

async function composerRow(origin) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    const phone = viewport.width < 600;
    await step(`${phone ? "Телефон" : "Компютър"}: чист композитор без хоризонтален скрол`, async () => {
      const { page, errors } = await openPage(origin, viewport);
      try {
        await page.fill("#chatInput", "Здравей");
        await page.click("#sendBtn");
        await page.locator(".assistant-turn .message-actions").last().waitFor({ state: "visible", timeout: 10000 });
        await page.waitForTimeout(400);
        const look = await page.evaluate(() => {
          const size = (node) => {
            const box = node && node.offsetParent ? node.getBoundingClientRect() : null;
            return box && box.width ? [Math.round(box.width), Math.round(box.height)] : null;
          };
          const selectors = ["#attachBtn", "#liveVoiceMenuBtn", ".composer-pickers #modelPickerBtn", ".composer-pickers #composerPluginsBtn", "#sendBtn"];
          const controls = selectors.map((selector) => [selector, Boolean(document.querySelector(selector)?.getClientRects().length)]);
          const composer = document.querySelector(".chat-input-area");
          const ring = document.getElementById("aiSpendRing");
          const turns = document.querySelectorAll(".assistant-turn");
          const row = turns[turns.length - 1].querySelector(".message-actions");
          const copy = row.querySelector('button[data-action="copy"]');
          const remember = row.querySelector('button[data-action="remember"]');
          return {
            controls,
            composerOverflows: composer.scrollWidth > composer.clientWidth + 1,
            composerBounds: (() => {
              const box = composer.getBoundingClientRect();
              return { left: box.left, right: box.right, width: window.innerWidth };
            })(),
            ring: Boolean(ring),
            ringInProfile: Boolean(ring?.closest("#profileActions")),
            copy: size(copy),
            remember: size(remember),
            copyLabel: copy ? size(copy.querySelector(".action-label")) : null,
          };
        });
        expect(look.controls.every(([, visible]) => visible), `липсва композиторен контрол: ${JSON.stringify(look.controls)}`);
        expect(!look.composerOverflows, `композиторът има хоризонтален скрол: ${JSON.stringify(look)}`);
        expect(look.composerBounds.left >= 0 && look.composerBounds.right <= look.composerBounds.width + 1, `композиторът излиза от екрана: ${JSON.stringify(look.composerBounds)}`);
        if (look.ring) expect(look.ringInProfile, "лимитът не е в профилното меню");
        expect(look.copy && look.remember && look.copy.join() === look.remember.join() && !look.copyLabel, `„Копирай“ не е като другите: ${JSON.stringify(look)}`);
        expect(!errors.length, errors.join("; "));
      } finally {
        await page.close();
      }
    });
  }
}

async function avatarConversationFlow(origin, viewport) {
  const { page, errors } = await openPage(origin, viewport);
  const completed = () => page.waitForFunction(() => !document.getElementById("chatInput").disabled);
  const send = async (value) => {
    await completed();
    await page.fill("#chatInput", value);
    await page.click("#sendBtn");
  };
  try {
    expect(await page.locator(".avatar-composer-label").isVisible(), "аватарът не се вижда като събеседник");
    await send("Специална проба на аватара: два варианта");
    await page.locator('[data-avatar-stage="final"]').last().waitFor();
    await send("Направи го");
    const prompt = page.locator('[data-avatar-stage="clarification"]').last();
    await prompt.waitFor();
    expect((await prompt.innerText()).includes("Отговаря: Моят аватар"), "не е означено кой пита");
    expect(await prompt.locator(".message-actions").isHidden(), "уточнението има подвеждащи действия");
    await send("Описание без продажби");
    await page.waitForFunction(() => [...document.querySelectorAll('[data-avatar-stage="clarification"]')].at(-1)?.innerText.includes("Разбрах"));
    await send("да");
    await page.waitForFunction(() => [...document.querySelectorAll('[data-avatar-stage="final"]')].at(-1)?.innerText.includes("Край: описание без продажби."));
    expect((await page.locator('[data-avatar-stage="final"]').last().innerText()).includes("Модел"), "няма ясно означен модел");
    expect(!errors.length, errors[0]);
  } finally {
    await page.close();
  }
}

// The control panel (/panel): Back loads it again, and the browser must
// not fill the console or a typed grant id back in for whoever comes next.
async function controlPanelBack(origin) {
  const { page, errors } = await openPage(origin, { width: 1280, height: 800 }, "/panel");
  const typed = () =>
    page.evaluate(() =>
      ["requestMethod", "requestPath", "requestBody", "grantIdInput"].map((id) => document.getElementById(id).value));
  try {
    const fresh = await typed();
    await page.selectOption("#requestMethod", "POST");
    await page.fill("#requestPath", "/memory/profile");
    await page.fill("#requestBody", '{ "fact": "Лична тайна" }');
    await page.fill("#grantIdInput", "grant-of-member-a");
    await page.goto(`${origin}/help`, { waitUntil: "domcontentloaded" });
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.locator("#requestForm").waitFor();
    await page.waitForTimeout(800);
    const back = await typed();
    expect(JSON.stringify(back) === JSON.stringify(fresh), `браузърът върна написаното: ${JSON.stringify(back)}`);
    expect(!errors.length, errors[0]);
  } finally {
    await page.close();
  }
}

if (publicOrigin) {
  await publicChecks(publicOrigin);
  await statusPage(publicOrigin, true);
  await plansPage(publicOrigin);
  await liveSignedIn(publicOrigin);
} else {
  const stub = await startStubServer();
  await signedInFlows(stub.origin, stub.requests, "Телефон", { width: 390, height: 844 }, stub.feedback, stub.media, stub.memoryWrites);
  await signedInFlows(stub.origin, stub.requests, "Компютър", { width: 1280, height: 800 }, stub.feedback, stub.media, stub.memoryWrites);
  for (const [label, viewport] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 800 }]]) {
    await step(`Телевизия: каталог, канали и вътрешен плеър (${label})`, async () => {
      const { page } = await openPage(stub.origin, viewport);
      try { await television(page, label); } finally { await page.close(); }
    });
  }
  await step("Моят аватар: уточнение и краен отговор на телефон", () => avatarConversationFlow(stub.origin, { width: 390, height: 844 }));
  await step("Моят аватар: уточнение и краен отговор на компютър", () => avatarConversationFlow(stub.origin, { width: 1280, height: 800 }));
  await step("Мрежа: браузър и чат едновременно на компютър", () => webPanel(browser, stub.origin, { width: 1280, height: 800 }));
  await step("Мрежа: браузър и чат едновременно на телефон", () => webPanel(browser, stub.origin, { width: 390, height: 844 }));
  await step("Четири раздела на телефон и компютър, асистенти и Моят ден", () => appV2(browser, stub.origin));
  await step("Отделен собственически център и потребителски сайт", () => ownerConsole(browser, stub.origin));
  await step("Табло: „Назад“ не връща написаното в конзолата и grantId", () => controlPanelBack(stub.origin));
  await communityChat(stub.origin, { width: 320, height: 740 });
  await communityChat(stub.origin, { width: 1280, height: 800 });
  await step("Чат с хора: полето е достъпно над навигацията и клавиатурата", () => dmComposer(browser, stub.origin));
  await step("Избор на модел: Автоматичен, достъпен списък и запазен избор", () => modelPicker(browser, stub.origin, stub.requests));
  await step("Аватар: видим отговор, клавиатура и контролирано превъртане", () => avatarChatMobile(browser, stub.origin));
  await step("Чат с хора: входящо обаждане, видео и превод между двама", () => communityCalls(browser, stub.origin));
  await narrowPhoneRow(stub.origin);
  await toolSwitches(stub.origin);
  await composerRow(stub.origin);
  await leftRail(stub.origin);
  await sharedPage(stub.origin);
  await statusPage(stub.origin, false);
  await plansPage(stub.origin);
  await contactForm(stub.origin, stub.contactMessages);
  stub.server.close();
}
await browser.close();
console.log(results.join("\n"));
const skipped = results.filter((line) => line.startsWith("⏭")).length;
console.log(`\nРобот: ${results.length - failed - skipped} минаха, ${failed} не минаха${skipped ? `, ${skipped} пропуснати` : ""}.`);
process.exit(failed ? 1 : 0);
