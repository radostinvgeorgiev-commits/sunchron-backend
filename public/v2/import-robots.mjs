// Lazy v2 sheet for Т. 29 (1-click ChatGPT/Gemini archive preview) and
// Т. 32 (Personal Robots — e.g. Сутрешен секретар). Text is always set via
// textContent (never as HTML) and styles rely strictly on v2 tokens.
import {
  createSheet,
  heading,
  note,
  sheetButton,
  sheetRow,
  show,
} from "./sheet.mjs";

let sheet = null;

export async function fetchRobotsState(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== "function") return null;
  try {
    const [tplRes, ownRes] = await Promise.all([
      fetchImpl("/api/robots/templates", {
        cache: "no-store",
        credentials: "same-origin",
      }),
      fetchImpl("/api/robots", {
        cache: "no-store",
        credentials: "same-origin",
      }),
    ]);
    if (!tplRes.ok || !ownRes.ok) return null;
    const [tplData, ownData] = await Promise.all([tplRes.json(), ownRes.json()]);
    return {
      templates: Array.isArray(tplData?.items) ? tplData.items : [],
      robots: Array.isArray(ownData?.items) ? ownData.items : [],
    };
  } catch {
    return null;
  }
}

export async function previewArchiveImport(
  archivePayload,
  fetchImpl = globalThis.fetch,
) {
  if (typeof fetchImpl !== "function") return null;
  try {
    const res = await fetchImpl("/api/import/preview", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archive: archivePayload }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function build() {
  const dialog = createSheet("Импорт и Лични роботи");
  const status = note("", { v2ImportStatus: "" });
  const robotsBox = document.createElement("div");
  robotsBox.className = "v2-sheet-list";
  robotsBox.dataset.v2RobotsList = "";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = ".json,application/json";
  fileInput.hidden = true;
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    status.textContent = "Преглеждам архива (тайните се маскират автоматично)…";
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const preview = await previewArchiveImport(parsed);
      if (!preview) {
        status.textContent = "Не успях да прочета архива.";
        return;
      }
      const candidates = Array.isArray(preview.memoryCandidates)
        ? preview.memoryCandidates
        : Array.isArray(preview.facts)
          ? preview.facts
          : [];
      const count = candidates.length;
      const conversations = Array.isArray(preview.conversations)
        ? preview.conversations.length
        : 0;
      status.textContent = `Готов преглед: ${conversations} разговора, ${count} факта (тайните са маскирани). Нищо не е записано без твое потвърждение.`;
    } catch {
      status.textContent = "Файлът не е валиден JSON архив от ChatGPT/Gemini.";
    }
  });

  const importBtn = sheetButton(
    "1-клик преглед на архив (ChatGPT / Gemini JSON)",
    "fa-file-import",
    () => fileInput.click(),
    { v2ImportPick: "" },
  );

  dialog.append(
    heading("Импорт на памет"),
    importBtn,
    fileInput,
    status,
    heading("Моите Лични роботи"),
    robotsBox,
  );
  return dialog;
}

function renderRobots(dialog, state, fetchImpl = globalThis.fetch) {
  const box = dialog.querySelector("[data-v2-robots-list]");
  if (!state) {
    box.replaceChildren(note("Не успях да заредя личните роботи."));
    return;
  }
  const nodes = [];
  if (state.robots.length) {
    for (const robot of state.robots) {
      const label = robot.enabled ? "Активен · клик за пауза" : "На пауза · клик за старт";
      nodes.push(
        sheetRow(
          String(robot.name || robot.templateId || "Робот"),
          label,
          "fa-robot",
          async () => {
            await fetchImpl(`/api/robots/${encodeURIComponent(robot.id)}`, {
              method: "PATCH",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ enabled: !robot.enabled }),
            });
            const fresh = await fetchRobotsState(fetchImpl);
            renderRobots(dialog, fresh, fetchImpl);
          },
          { v2RobotId: String(robot.id || "") },
        ),
      );
    }
  } else {
    nodes.push(note("Все още нямаш активен робот. Избери шаблон долу:"));
  }

  for (const tpl of state.templates) {
    nodes.push(
      sheetRow(
        `Добави: ${String(tpl.name || tpl.id)}`,
        String(tpl.description || tpl.schedule || "Готов шаблон"),
        "fa-plus",
        async () => {
          await fetchImpl("/api/robots", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ templateId: tpl.id }),
          });
          const fresh = await fetchRobotsState(fetchImpl);
          renderRobots(dialog, fresh, fetchImpl);
        },
        { v2RobotTemplate: String(tpl.id || "") },
      ),
    );
  }
  box.replaceChildren(...nodes);
}

export function open(_context, { fetchImpl } = {}) {
  if (!sheet) sheet = build();
  const box = sheet.querySelector("[data-v2-robots-list]");
  box.replaceChildren(note("Зареждам роботите…"));
  show(sheet);
  return fetchRobotsState(fetchImpl).then((state) => {
    renderRobots(sheet, state, fetchImpl);
    return sheet;
  });
}
