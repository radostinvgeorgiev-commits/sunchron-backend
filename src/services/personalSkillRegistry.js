import { createHash } from "node:crypto";
import { createZip } from "../utils/zipWriter.js";
import { getSkillCatalog } from "./skillCatalogService.js";

// Closed, built-in workflow handlers. SKILL.md is procedure text, NEVER code
// or authority to add tool calls. No provider, external writes, or arbitrary
// script execution in this pilot. All adapters return downloadable artifacts.
export class PersonalSkillError extends Error {
  constructor(message, status = 400, code = "PERSONAL_SKILL_INVALID") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const invalid = (message) => new PersonalSkillError(message);
const field = (title, maxLength, extra = {}) => ({
  type: "string",
  title,
  maxLength,
  ...extra,
});
const schema = (properties, required) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
// This local calculation supports only this reviewed set of currencies with
// two-decimal minor units. No generic ISO-code inference or conversion.
const UNIT_ECONOMICS_CURRENCIES = Object.freeze(["EUR", "BGN", "USD", "GBP"]);
const unitEconomicsCurrenciesLabel = UNIT_ECONOMICS_CURRENCIES.join(", ");
const inputSchemas = {
  "secretary/calendar-plan": schema(
    { note: field("Допълнителен приоритет", 500) },
    [],
  ),
  "secretary/draft-file": schema(
    {
      recipient: field("Получател (имейл)", 254, { format: "email" }),
      subject: field("Тема", 160),
      purpose: field("Какво искаш да кажеш", 2000, { format: "textarea" }),
      signOff: field("Подпис", 120),
    },
    ["recipient", "subject", "purpose"],
  ),
  "accountant/reconcile-csv": schema(
    {
      sourceName: field("Име на източника", 80),
      csv: field("CSV: reference,expected,actual,currency", 32000, {
        format: "textarea",
      }),
    },
    ["sourceName", "csv"],
  ),
  "marketing/campaign-file": schema(
    {
      product: field("Продукт или услуга", 160),
      audience: field("Аудитория", 240),
      benefit: field("Заявена полза (не е проверена от аватара)", 300),
      goal: field("Цел", 200),
      callToAction: field("Призив за действие", 200),
    },
    ["product", "audience", "benefit", "goal", "callToAction"],
  ),
  "business/unit-economics-report": schema(
    {
      currency: field(`Валута (само ${unitEconomicsCurrenciesLabel})`, 3),
      price: field("Нетна продажна цена за брой", 13),
      variableCost: field("Променлив разход за брой", 13),
      fixedCosts: field("Месечни постоянни разходи", 13),
      quantity: field("Планирани продажби (брой за месец)", 9),
    },
    ["currency", "price", "variableCost", "fixedCosts", "quantity"],
  ),
  "business/meeting-action-register": schema(
    {
      title: field("Име на срещата", 160),
      decisions: field("Потвърдени решения (твои бележки)", 2000, { format: "textarea" }),
      actions: field("По един ред: задача | отговорник | срок YYYY-MM-DD (може празен)", 12000, { format: "textarea" }),
    },
    ["title", "actions"],
  ),
};

const definitions = [
  {
    id: "secretary/calendar-plan",
    specialist: "secretary",
    title: "План по календара",
    description:
      "Чете собствен календар и създава план за конкретния ден, без да променя събития.",
    capabilities: ["calendar.read"],
    artifactType: "text/plain",
    tools: ["google-calendar-read", "personal-calendar-plan"],
    recurring: true,
  },
  {
    id: "secretary/draft-file",
    // First validated proposal slice from the avatar composer. Other
    // workflows keep their existing intake until reviewed individually.
    avatarIntake: "verified-preview",
    specialist: "secretary",
    title: "Чернова на имейл",
    description:
      "Създава редактируем текст с получател, тема и съдържание; не пише в Gmail и не изпраща.",
    capabilities: [],
    artifactType: "text/plain",
    tools: ["personal-email-draft"],
    recurring: false,
  },
  {
    id: "accountant/reconcile-csv",
    avatarIntake: "verified-preview",
    specialist: "accountant",
    title: "Сверка на плащания",
    description:
      "Сверява очаквана сума и отчетено плащане по редове от CSV; създава CSV и Excel отчет с точни суми и формули. Не подава декларации.",
    capabilities: [],
    artifactType: "text/csv",
    tools: ["personal-csv-reconciler"],
    recurring: false,
  },
  {
    id: "marketing/campaign-file",
    avatarIntake: "verified-preview",
    specialist: "marketing",
    title: "Кампания и визуален бриф",
    description:
      "Създава календар за 7 дни, варианти на постове и бриф от подадени факти; не публикува и не купува реклама.",
    capabilities: [],
    artifactType: "text/plain",
    tools: ["personal-campaign-draft"],
    recurring: true,
  },
  {
    id: "business/unit-economics-report",
    avatarIntake: "verified-preview",
    specialist: "business",
    title: "Сметка на цена, марж и рентабилност",
    description: "Изчислява месечен резултат и минимален брой продажби по въведени цена, разходи и количество. Само EUR, BGN, USD, GBP; без превалутиране, данъчна или инвестиционна оценка.",
    capabilities: [],
    artifactType: "text/plain",
    tools: ["personal-unit-economics"],
    recurring: false,
  },
  {
    id: "business/meeting-action-register",
    avatarIntake: "verified-preview",
    specialist: "business",
    title: "Регистър на задачи от среща",
    description: "Подрежда изрично въведени задачи, отговорници и срокове в CSV и четлив протокол; не извлича от свободен запис и не изпраща съобщения.",
    capabilities: [],
    artifactType: "text/plain",
    tools: ["personal-meeting-register"],
    recurring: false,
  },
];
const registry = new Map(
  definitions.map((definition) => [
    definition.id,
    Object.freeze({
      ...definition,
      version: "1",
      source: "NovariumAI built-in workflow (original implementation)",
      license: "Project source; no third-party skill copied",
      costUnits: 0,
      maximumUnits: 0,
      scope: "account",
      mode: "executable",
      inputSchema: inputSchemas[definition.id],
      outputSchema: {
        artifacts: "nonempty downloadable files with SHA-256",
        evidence: "tool, timestamp, facts",
      },
    }),
  ]),
);

export function personalSkillDefinition(id) {
  const skill = registry.get(id);
  if (!skill)
    throw new PersonalSkillError(
      "Това умение няма изпълним процес.",
      400,
      "PERSONAL_SKILL_NOT_EXECUTABLE",
    );
  return skill;
}
export function listPersonalSkills() {
  // The text catalogue is preserved; only explicitly registered workflows
  // are executable. An advisory skill is not an implemented action.
  return [...registry.values()].map((skill) => ({
    ...skill,
    procedure:
      getSkillCatalog().find((item) => item.executor === skill.id)?.id || null,
  }));
}
// Unicode scalar + XML 1.0 character validity. Reject noncharacters (also
// plane-end FFFE/FFFF) and unpaired surrogates, rather than silently altering
// an accounting reference or producing a broken XLSX package.
function validArtifactText(value) {
  if (typeof value !== "string") return false;
  for (const char of value) {
    const cp = char.codePointAt(0);
    if (
      (cp >= 0xd800 && cp <= 0xdfff) ||
      (cp >= 0xfdd0 && cp <= 0xfdef) ||
      (cp & 0xffff) >= 0xfffe ||
      (cp < 0x20 && ![9, 10, 13].includes(cp)) ||
      cp === 0x7f
    )
      return false;
  }
  return true;
}
function cleanString(value, { maxLength, format } = {}) {
  if (typeof value !== "string") throw invalid("Входът трябва да е текст.");
  if (value.length > maxLength || !validArtifactText(value))
    throw invalid("Невалиден или прекалено дълъг текст.");
  const text = value.trim();
  if (
    format === "email" &&
    (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(text) || /[\r\n]/u.test(text))
  )
    throw invalid("Въведи един валиден имейл адрес.");
  return text;
}
export function validatePersonalSkillInput(skill, value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalid("Липсва вход за умението.");
  const { properties, required } = skill.inputSchema;
  if (Object.keys(value).some((key) => !Object.hasOwn(properties, key)))
    throw invalid("Неподдържано поле във входа.");
  const input = {};
  for (const [key, spec] of Object.entries(properties)) {
    if (!Object.hasOwn(value, key)) {
      if (required.includes(key)) throw invalid(`Липсва: ${spec.title}.`);
      continue;
    }
    const clean = cleanString(value[key], spec);
    // Preserve the provided UTF-8 CSV exactly (including BOM and newline).
    // SHA-256 in the evidence identifies these bytes, not a trimmed copy.
    input[key] =
      skill.id === "accountant/reconcile-csv" && key === "csv"
        ? value[key]
        : clean;
    if (required.includes(key) && !clean)
      throw invalid(`Липсва: ${spec.title}.`);
  }
  if (input.subject && /[\r\n]/u.test(input.subject))
    throw invalid("Темата трябва да е на един ред.");
  if (skill.id === "accountant/reconcile-csv") reconcileRows(input.csv); // reject invalid files before storing a job
  if (skill.id === "business/unit-economics-report") unitEconomics(input);
  if (skill.id === "business/meeting-action-register") meetingRows(input.actions);
  return input;
}

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
function artifact(id, filename, contentType, content) {
  const bytes = Buffer.isBuffer(content)
    ? content
    : Buffer.from(content, "utf8");
  if (!bytes.length || bytes.length > 100_000)
    throw invalid("Резултатът надвишава безопасния размер.");
  return {
    id,
    filename,
    contentType,
    bytes: bytes.length,
    sha256: sha(bytes),
    base64: bytes.toString("base64"),
  };
}
const textArtifact = (id, filename, content) =>
  artifact(id, filename, "text/plain; charset=utf-8", content);
const jsonArtifact = (id, filename, content) =>
  artifact(
    id,
    filename,
    "application/json; charset=utf-8",
    JSON.stringify(content, null, 2),
  );
function evidence(tool, at, facts) {
  return { tool, timestamp: at, facts };
}
const line = (value, max = 500) =>
  String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .trim()
    .slice(0, max);

function calendarOutput({ date, timezone, events, truncated, input, at }) {
  if (!Array.isArray(events) || typeof truncated !== "boolean")
    throw new Error("Invalid calendar response");
  const entries = events.slice(0, 50).map((event) => ({
    id: line(event.id, 180),
    title: line(event.title, 150),
    start: line(event.start, 80),
    end: line(event.end, 80),
    allDay: Boolean(event.allDay),
  }));
  if (entries.some((event) => !event.id || !event.start || !event.end))
    throw new Error("Invalid calendar event");
  const formatInstant = (value) =>
    new Intl.DateTimeFormat("bg-BG", {
      timeZone: timezone,
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(value));
  const formatTime = (event) =>
    event.allDay
      ? `цял ден (${event.start} – ${event.end}, краят е изключен)`
      : `${formatInstant(event.start)} – ${formatInstant(event.end)}`;
  const text = [
    `План за ${date} (${timezone})`,
    `Източник: Google Calendar · прочетен ${at}`,
    truncated
      ? "Внимание: показани са първите 50 събития; има още."
      : `Събития: ${entries.length}`,
    ...entries.map((event) => `${formatTime(event)} · ${event.title}`),
    ...(!entries.length ? ["Няма върнати събития за този ден."] : []),
    ...(input.note ? ["", `Твой допълнителен приоритет: ${input.note}`] : []),
    "",
    "Предложение: остави време между ангажиментите; прецени свободното време по календара.",
    "Не е записвано или променяно календарно събитие.",
  ].join("\n");
  return {
    artifacts: [
      textArtifact("plan", "day-plan.txt", text),
      jsonArtifact("calendar-evidence", "calendar-evidence.json", {
        date,
        timezone,
        truncated,
        events: entries,
      }),
    ],
    evidence: [
      evidence("google-calendar-read", at, [
        `day=${date}`,
        `events=${entries.length}`,
        `truncated=${truncated}`,
      ]),
      evidence("personal-calendar-plan", at, [
        "plan generated from calendar rows; no event created",
      ]),
    ],
  };
}

function emailOutput(input, at) {
  const text = [
    `До: ${input.recipient}`,
    `Тема: ${input.subject}`,
    "",
    "Здравейте,",
    "",
    input.purpose,
    "",
    "Поздрави,",
    input.signOff || "[Твоето име]",
  ].join("\n");
  return {
    artifacts: [textArtifact("email", "email-draft.txt", text)],
    evidence: [
      evidence("personal-email-draft", at, [
        "editable local draft",
        "not sent; not saved to Gmail",
      ]),
    ],
  };
}

// Bounded RFC4180-style reader (comma-separated, double quotes escaped by
// doubling). No code/evaluation. Newlines in quoted cells are data only.
export function parseReconciliationCsv(csv) {
  const rows = [];
  let row = [],
    cell = "",
    quoted = false,
    closed = false;
  const pushCell = () => {
    row.push(cell);
    cell = "";
    closed = false;
    if (row.length > 4) throw invalid("CSV трябва да има 4 колони.");
  };
  const pushRow = () => {
    pushCell();
    if (row.some(Boolean)) rows.push(row);
    row = [];
    if (rows.length > 101) throw invalid("Лимит: 100 реда без заглавието.");
  };
  const source = csv.replace(/^\ufeff/u, "");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else cell += ch;
    } else if (ch === ",") pushCell();
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      pushRow();
    } else if (ch === '"' && !cell && !closed) quoted = true;
    else if (ch === '"' || closed) throw invalid("Невалидни кавички в CSV.");
    else cell += ch;
  }
  if (quoted) throw invalid("Незатворени кавички в CSV.");
  if (cell || row.length || closed) pushRow();
  return rows;
}
function cents(value) {
  const m = /^(-?)(\d{1,9})(?:\.(\d{1,2}))?$/u.exec(String(value || "").trim());
  if (!m)
    throw invalid("Сумите трябва да са числа с точка и до 2 десетични знака.");
  return (
    (m[1] ? -1n : 1n) *
    (BigInt(m[2]) * 100n + BigInt((m[3] || "").padEnd(2, "0")))
  );
}
function decimal(value) {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}
export function reconcileRows(csv) {
  const [header, ...data] = parseReconciliationCsv(csv);
  if (
    header?.map((cell) => cell.trim().toLowerCase()).join(",") !==
      "reference,expected,actual,currency" ||
    !data.length
  )
    throw invalid(
      "CSV формат: reference,expected,actual,currency; поне един ред.",
    );
  const seen = new Set();
  const parsed = data.map((row) => {
    const [reference, expected, actual, currency] = row.map((cell) =>
      cell.trim(),
    );
    if (
      row.length !== 4 ||
      !reference ||
      reference.length > 120 ||
      /[\u0000-\u001f\u007f]/u.test(reference) ||
      !/^[A-Z]{3}$/u.test(currency)
    )
      throw invalid("Невалиден ред или валута в CSV.");
    if (seen.has(reference))
      throw invalid("Дублирана референция; сверяването би било двусмислено.");
    seen.add(reference);
    const expectedCents = cents(expected),
      actualCents = cents(actual);
    return {
      reference,
      expectedCents,
      actualCents,
      differenceCents: actualCents - expectedCents,
      currency,
    };
  });
  if (new Set(parsed.map((row) => row.currency)).size !== 1)
    throw invalid(
      "Сверявай една валута в един файл; без автоматично превалутиране.",
    );
  return parsed;
}
const csvEscape = (value) => `"${String(value).replace(/"/gu, '""')}"`;
// Guard spreadsheet formula injection. The only formulas in an output are
// our own generated numeric formulas; an uploaded cell is always inert text.
const csvText = (value) =>
  csvEscape(/^[\s]*[=+\-@\t\r\n]/u.test(value) ? `'${value}` : value);
const xml = (value) =>
  String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
const strCell = (r, value) =>
  `<c r="${r}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
const numCell = (r, value, formula = "") =>
  `<c r="${r}">${formula ? `<f>${xml(formula)}</f>` : ""}<v>${value}</v></c>`;
const headers = [
  "reference",
  "expected",
  "actual",
  "currency",
  "difference",
  "difference_formula",
];
function reportXlsx(rows, totals) {
  const header = `<row r="1">${headers
    .slice(0, 5)
    .map((label, i) => strCell(`${String.fromCharCode(65 + i)}1`, label))
    .join("")}</row>`;
  const body = rows
    .map((row, i) => {
      const n = i + 2;
      return `<row r="${n}">${strCell(`A${n}`, row.reference)}${numCell(`B${n}`, decimal(row.expectedCents))}${numCell(`C${n}`, decimal(row.actualCents))}${strCell(`D${n}`, row.currency)}${numCell(`E${n}`, decimal(row.differenceCents), `ROUND(C${n}-B${n},2)`)}</row>`;
    })
    .join("");
  const n = rows.length + 2,
    end = n - 1;
  const tail = `<row r="${n}">${strCell(`A${n}`, "TOTAL")}${numCell(`B${n}`, decimal(totals.expected), `ROUND(SUM(B2:B${end}),2)`)}${numCell(`C${n}`, decimal(totals.actual), `ROUND(SUM(C2:C${end}),2)`)}${strCell(`D${n}`, rows[0].currency)}${numCell(`E${n}`, decimal(totals.actual - totals.expected), `ROUND(C${n}-B${n},2)`)}</row>`;
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRel =
    "http://schemas.openxmlformats.org/package/2006/relationships";
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return createZip([
    [
      "[Content_Types].xml",
      `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ],
    [
      "_rels/.rels",
      `${declaration}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `${declaration}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Reconciliation" sheetId="1" r:id="rId1"/></sheets><calcPr calcMode="auto"/></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `${declaration}<Relationships xmlns="${packageRel}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    ],
    [
      "xl/worksheets/sheet1.xml",
      `${declaration}<worksheet xmlns="${main}"><sheetData>${header}${body}${tail}</sheetData></worksheet>`,
    ],
  ]);
}
function accountingOutput(input, at) {
  const rows = reconcileRows(input.csv);
  const totals = rows.reduce(
    (total, row) => ({
      expected: total.expected + row.expectedCents,
      actual: total.actual + row.actualCents,
    }),
    { expected: 0n, actual: 0n },
  );
  const currency = rows[0].currency;
  const csv =
    [
      headers.join(","),
      ...rows.map((row, i) =>
        [
          csvText(row.reference),
          decimal(row.expectedCents),
          decimal(row.actualCents),
          currency,
          decimal(row.differenceCents),
          csvEscape(`=ROUND(C${i + 2}-B${i + 2},2)`),
        ].join(","),
      ),
      [
        "TOTAL",
        decimal(totals.expected),
        decimal(totals.actual),
        currency,
        decimal(totals.actual - totals.expected),
        csvEscape(`=ROUND(SUM(E2:E${rows.length + 1}),2)`),
      ].join(","),
    ].join("\r\n") + "\r\n";
  const proof = {
    sourceName: input.sourceName,
    sourceSha256: sha(Buffer.from(input.csv)),
    rows: rows.length,
    currency,
    expected: decimal(totals.expected),
    actual: decimal(totals.actual),
    difference: decimal(totals.actual - totals.expected),
    mismatches: rows.filter((row) => row.differenceCents !== 0n).length,
    assumption:
      "One input row is one matched reference, difference = actual − expected. No inference about missing invoices, bank settlement, tax or physical cash.",
    checkedAt: at,
  };
  return {
    artifacts: [
      artifact("csv", "reconciliation.csv", "text/csv; charset=utf-8", csv),
      artifact(
        "xlsx",
        "reconciliation.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        reportXlsx(rows, totals),
      ),
      jsonArtifact("evidence", "reconciliation-evidence.json", proof),
    ],
    evidence: [
      evidence("personal-csv-reconciler", at, [
        `rows=${proof.rows}`,
        `expected=${proof.expected} ${currency}`,
        `actual=${proof.actual} ${currency}`,
        `difference=${proof.difference} ${currency}`,
        `mismatches=${proof.mismatches}`,
        `source sha256=${proof.sourceSha256}`,
      ]),
    ],
  };
}
function marketingOutput(input, date, at) {
  const { product, audience, benefit, goal, callToAction } = input;
  const drafts = [
    `Търсиш ${benefit}? Виж ${product}. ${callToAction}`,
    `За ${audience}: ${product} — ${benefit}. ${callToAction}`,
    `От идея към действие: ${product}. ${benefit}. ${callToAction}`,
  ];
  const topics = [
    "Представяне",
    "Полза",
    "Въпрос към аудиторията",
    "Визуален бриф",
    "Кратко видео",
    "Напомняне",
    "Седмичен преглед",
  ];
  const days = topics.map((topic, index) => {
    const day = new Date(Date.parse(`${date}T12:00:00Z`) + index * 86400000)
      .toISOString()
      .slice(0, 10);
    return `${day} | ${topic} | ${drafts[index % drafts.length]}`;
  });
  const plan = [
    `Чернова на кампания: ${product}`,
    `Аудитория: ${audience}`,
    `Заявена полза (вход от потребителя, непроверена): ${benefit}`,
    `Цел (не постигнат резултат): ${goal}`,
    "",
    "Варианти:",
    ...drafts.map((draft, index) => `${index + 1}. ${draft}`),
    "",
    "7-дневен календар:",
    ...days,
    "",
    "Визуален бриф: една снимка на продукта, четливо заглавие, CTA, без непотвърдени обещания. 1:1 и 9:16 варианти.",
    "Преди публикуване: провери твърдението, правата върху изображението и текста; сравни заявената цел с реалните статистики.",
    "Няма публикуване, покупка или изразходван рекламен бюджет.",
  ].join("\n");
  return {
    artifacts: [textArtifact("campaign", "campaign-calendar.txt", plan)],
    evidence: [
      evidence("personal-campaign-draft", at, [
        "3 draft variants",
        "7 calendar days",
        "visual brief",
        "not published; spend=0",
      ]),
    ],
  };
}
// Exact integer minor units and counts; do not silently infer taxes, rates,
// future sales or conversions. A nonpositive contribution has no finite
// positive break-even volume (zero fixed cost is a separate edge case).
function unitEconomics(input) {
  if (!UNIT_ECONOMICS_CURRENCIES.includes(input.currency))
    throw invalid(`Поддържани валути с два десетични знака: ${unitEconomicsCurrenciesLabel}. Без превалутиране.`);
  if (!/^\d{1,9}$/u.test(input.quantity))
    throw invalid("Посочи цял брой продажби.");
  const price = cents(input.price), variable = cents(input.variableCost),
    fixed = cents(input.fixedCosts), quantity = BigInt(input.quantity);
  if (price <= 0n || variable < 0n || fixed < 0n)
    throw invalid("Цената трябва да е положителна; разходите не могат да са отрицателни.");
  const contribution = price - variable;
  const breakEven = contribution > 0n ? (fixed + contribution - 1n) / contribution
    : fixed === 0n && contribution === 0n ? 0n : null;
  const revenue = quantity * price, variableTotal = quantity * variable;
  // Ratio rounded to two percentage decimals using exact integer arithmetic.
  const bp = (contribution < 0n ? -contribution : contribution) * 10000n;
  const rounded = (bp + price / 2n) / price;
  return { currency: input.currency, quantity: quantity.toString(),
    price: decimal(price), variableCost: decimal(variable), fixedCosts: decimal(fixed),
    contribution: decimal(contribution), contributionMarginPercent: decimal(contribution < 0n ? -rounded : rounded),
    revenue: decimal(revenue), variableTotal: decimal(variableTotal),
    operatingResult: decimal(revenue - variableTotal - fixed),
    breakEvenUnits: breakEven === null ? null : breakEven.toString() };
}
function unitEconomicsOutput(input, at) {
  const result = unitEconomics(input);
  const proof = { ...result, inputSha256: sha(JSON.stringify(input)), checkedAt: at,
    assumption: "Една валута от EUR, BGN, USD, GBP с два десетични знака; без превалутиране; планови количества; цена и разходи на еднаква нетна база; без данъци, финансиране, други приходи или прогноза." };
  const labels = [
    ["Месечни продажби (брой)", result.quantity],
    ["Приходи", result.revenue], ["Променливи разходи общо", result.variableTotal],
    ["Постоянни разходи", result.fixedCosts], ["Принос за брой", result.contribution],
    ["Марж на приноса (%)", result.contributionMarginPercent],
    ["Месечен оперативен резултат", result.operatingResult],
    ["Минимални продажби за покриване на разходите (брой)", result.breakEvenUnits ?? "Няма положителен обем, който покрива разходите"],
  ];
  return {
    artifacts: [textArtifact("report", "unit-economics.txt", [
      "Планова бизнес сметка · " + result.currency,
      ...labels.map(([label, value]) => `${label}: ${value}`), "", proof.assumption,
      "Не е отчет за реализирани приходи или счетоводна заверка.",
    ].join("\n")), jsonArtifact("evidence", "unit-economics-evidence.json", proof)],
    evidence: [evidence("personal-unit-economics", at, [
      `operating result=${result.operatingResult} ${result.currency}`,
      `break-even units=${result.breakEvenUnits ?? "none"}`,
      `input sha256=${proof.inputSha256}`, "exact integer minor units; scenario only",
    ])],
  };
}
function meetingRows(text) {
  const rows = text.split(/\r?\n/u).filter(row => row.trim());
  if (!rows.length || rows.length > 50) throw invalid("Посочи от 1 до 50 задачи.");
  return rows.map((row) => {
    const cells = row.split("|").map(cell => cell.trim());
    if (cells.length !== 3 || !cells[0] || cells[0].length > 500 || cells[1].length > 120 || cells.some(cell => /[\u0000-\u001f\u007f]/u.test(cell)))
      throw invalid("Всеки ред: задача | отговорник | срок; празни отговорник и срок са позволени.");
    const [task, owner, dueDate] = cells;
    if (dueDate) {
      const ms = Date.parse(dueDate + "T00:00:00Z");
      if (!/^\d{4}-\d{2}-\d{2}$/u.test(dueDate) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== dueDate)
        throw invalid("Срокът трябва да е действителна дата YYYY-MM-DD.");
    }
    return { task, owner: owner || "уточнява се", dueDate: dueDate || "уточнява се" };
  });
}
function meetingOutput(input, at) {
  const rows = meetingRows(input.actions);
  const proof = { rows: rows.length, unresolvedOwners: rows.filter(row => row.owner === "уточнява се").length,
    unresolvedDates: rows.filter(row => row.dueDate === "уточнява се").length,
    inputSha256: sha(JSON.stringify(input)), checkedAt: at,
    assumption: "Изрично въведени задачи и решения; няма автоматично извличане от запис, създаване на задачи или изпращане." };
  const csv = ["task,owner,due_date", ...rows.map(row => [row.task, row.owner, row.dueDate].map(csvText).join(","))].join("\r\n") + "\r\n";
  const report = [`Протокол: ${input.title}`, "Решения (въведени от потребителя):",
    input.decisions || "Не са въведени.", "", "Задачи:",
    ...rows.map((row, i) => `${i+1}. ${row.task} | ${row.owner} | ${row.dueDate}`), "", proof.assumption].join("\n");
  return { artifacts: [
    textArtifact("report", "meeting-register.txt", report),
    artifact("csv", "meeting-register.csv", "text/csv; charset=utf-8", csv),
    jsonArtifact("evidence", "meeting-register-evidence.json", proof),
  ], evidence: [evidence("personal-meeting-register", at, [
    `rows=${proof.rows}`, `unresolved owners=${proof.unresolvedOwners}`,
    `unresolved dates=${proof.unresolvedDates}`, `input sha256=${proof.inputSha256}`, "not sent; no external tasks created",
  ])] };
}
export async function executePersonalSkill(skill, input, context) {
  const at = context.at;
  switch (skill.id) {
    case "secretary/calendar-plan":
      return calendarOutput({ ...context, input });
    case "secretary/draft-file":
      return emailOutput(input, at);
    case "accountant/reconcile-csv":
      return accountingOutput(input, at);
    case "marketing/campaign-file":
      return marketingOutput(input, context.date, at);
    case "business/unit-economics-report":
      return unitEconomicsOutput(input, at);
    case "business/meeting-action-register":
      return meetingOutput(input, at);
    default:
      throw new Error("Unknown registered workflow");
  }
}
