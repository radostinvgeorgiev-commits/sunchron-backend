import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

const script = await readFile(
  new URL("../public/task-journal.js", import.meta.url),
  "utf8",
);

function createHarness({ tasks, version, host = "cloudaicore.com" } = {}) {
  const dom = new JSDOM(
    `<!doctype html><body>
      <button id="focusBtn"></button>
      <aside id="dataDrawer" hidden></aside>
      <div id="drawerBackdrop" hidden></div>
      <h2 id="dataDrawerTitle"></h2>
      <main id="dataDrawerBody"></main>
      <nav id="sidebar"></nav>
    </body>`,
    { url: `https://${host}`, runScripts: "outside-only" },
  );
  if (tasks !== undefined) {
    dom.window.localStorage.setItem(
      "synchronTaskJournalV2:owner",
      JSON.stringify(tasks),
    );
  }
  if (version !== undefined) {
    dom.window.localStorage.setItem(
      "synchronTaskJournalV2:owner:roadmapVersion",
      String(version),
    );
  }
  dom.window.document.body.dataset.userRole = "owner";
  dom.window.eval(script);
  dom.window.SynchronTaskJournal.setIdentity({id:"owner"});
  return dom;
}

test("дневникът има три ясни състояния и автоматично запазване", async () => {
  assert.match(script, /const STATUS_ORDER = \["now", "waiting", "done"\]/u);
  assert.match(script, /persistTasks/u);
  assert.match(script, /Дневник на задачите/u);
});

test("дневникът добавя, премества и премахва лични задачи", async () => {
  assert.match(script, /data-task-add-form/u);
  assert.match(script, /data-task-move/u);
  assert.match(script, /data-task-remove/u);
});

test("старият roadmap се обновява без загуба на личните задачи", () => {
  const personalTask = {
    id: "task-personal",
    title: "Лична задача",
    detail: "Да остане непроменена.",
    status: "now",
    priority: "Моя",
  };
  const dom = createHarness({
    tasks: [
      {
        id: "memory-real-data",
        title: "Стар тест на паметта",
        detail: "Остаряло",
        status: "now",
        priority: "Старо",
      },
      personalTask,
    ],
    version: 2,
  });
  const migrated = JSON.parse(
    dom.window.localStorage.getItem("synchronTaskJournalV2:owner"),
  );

  assert.deepEqual(
    migrated.find((task) => task.id === personalTask.id),
    personalTask,
  );
  assert.equal(
    migrated.find((task) => task.id === "memory-real-data").status,
    "done",
  );
  assert.equal(
    migrated.find((task) => task.id === "autonomous-delivery").status,
    "now",
  );
  assert.equal(
    migrated.some((task) => task.id === "opensearch-backup"),
    false,
  );
  assert.equal(
    migrated.find((task) => task.id === "tester-registration").status,
    "now",
  );
  assert.equal(
    dom.window.localStorage.getItem("synchronTaskJournalV2:owner:roadmapVersion"),
    "4",
  );
});

test("нова инсталация записва актуалния roadmap", () => {
  const dom = createHarness();
  const tasks = JSON.parse(
    dom.window.localStorage.getItem("synchronTaskJournalV2:owner"),
  );

  assert.equal(
    tasks.some((task) => task.id === "calendar-reminders"),
    true,
  );
  assert.equal(
    tasks.some((task) => task.id === "autonomous-delivery"),
    true,
  );
  assert.equal(
    tasks.some((task) => task.id === "opensearch-backup"),
    false,
  );
  assert.equal(
    tasks.find((task) => task.id === "tester-registration").status,
    "now",
  );
  assert.equal(dom.window.SynchronTaskJournal.roadmapVersion, 4);
});

test("последната стъпка от NovariumAI се пази като една текуща задача", () => {
  const dom = createHarness();
  const journal = dom.window.SynchronTaskJournal;

  journal.setNextStep("Пусни целевите тестове.");
  journal.setNextStep("Провери резултата в production.");

  const tasks = JSON.parse(
    dom.window.localStorage.getItem("synchronTaskJournalV2:owner"),
  );
  const currentTasks = tasks.filter(
    (task) => task.id === journal.currentNextTaskId,
  );
  assert.equal(currentTasks.length, 1);
  assert.equal(currentTasks[0].title, "Провери резултата в production.");
  assert.equal(currentTasks[0].status, "now");
  assert.equal(currentTasks[0].priority, "Следва от NovariumAI");

  journal.openCurrentNext();
  assert.equal(dom.window.document.getElementById("dataDrawer").hidden, false);
  assert.equal(
    dom.window.document
      .querySelector(`[data-task-id="${journal.currentNextTaskId}"]`)
      .classList.contains("task-card-highlighted"),
    true,
  );
});

test("дневникът пази напомняния, а задачите на аватара са в Проекти", async () => {
  const dom = createHarness();
  const calls = [];
  let openedDay = false;
  dom.window.NovariumV2 = { openSheet: async (name) => { openedDay = name === "projects"; } };
  dom.window.fetch = async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ items: [{ id: "reminder-one", title: "Провери утрешния отчет", dueAt: "2026-08-22T06:00:00.000Z", status: "scheduled" }] }) };
  };
  dom.window.SynchronTaskJournal.open();
  await new Promise(resolve => setTimeout(resolve, 0));
  const text = dom.window.document.body.textContent;
  assert.match(text, /Готово/u);
  assert.match(text, /Чакам/u);
  assert.match(text, /Следва/u);
  assert.match(text, /Провери утрешния отчет/u);
  assert.deepEqual(calls, ["/api/reminders"]);
  const link = [...dom.window.document.querySelectorAll("button")].find(node => node.textContent.includes("AI задачи и резултати"));
  link.click();
  assert.equal(openedDay, true);
});

test("roadmap remains stored but is visible only to the actual console owner", () => {
  const dom = createHarness();
  dom.window.fetch = async () => ({ok:true,json:async()=>({items:[]})});
  dom.window.document.body.dataset.userRole = "member";
  dom.window.SynchronTaskJournal.open();
  assert.equal(dom.window.document.querySelector('[data-task-id="autonomous-delivery"]'), null);
  const old = JSON.parse(dom.window.localStorage.getItem("synchronTaskJournalV2:owner"));
  assert.equal(old.some(task=>task.id==="autonomous-delivery"),true);
  dom.window.document.body.dataset.userRole = "owner";
  dom.window.SynchronTaskJournal.open();
  assert.ok(dom.window.document.querySelector('[data-task-id="autonomous-delivery"]'));
  const consumer = createHarness({host:"novariumai.com"});
  consumer.window.fetch = async () => ({ok:true,json:async()=>({items:[]})});
  consumer.window.document.body.dataset.userRole = "owner";
  consumer.window.SynchronTaskJournal.open();
  assert.equal(consumer.window.document.querySelector('[data-task-id="autonomous-delivery"]'), null);
  dom.window.close();
  consumer.window.close();
});

test("мобилният изглед остава в една колона", async () => {
  const styles = await readFile(
    new URL("../public/task-journal.css", import.meta.url),
    "utf8",
  );
  assert.match(styles, /@media \(max-width: 520px\)/u);
  assert.match(styles, /\.task-card \{\s*grid-template-columns: 1fr;/u);
});

test("device journal is isolated by authenticated account, legacy remains unassigned", () => {
  const dom = createHarness();
  const journal = dom.window.SynchronTaskJournal;
  dom.window.fetch = async () => ({ok:true,json:async()=>({items:[]})});
  const old = JSON.stringify([{id:"old",title:"Unassigned legacy",status:"now"}]);
  dom.window.localStorage.setItem("synchronTaskJournalV1",old);
  journal.setNextStep("Owner private note");
  journal.open();
  assert.match(dom.window.document.body.textContent,/Owner private note/u);
  journal.setIdentity(null);
  assert.equal(dom.window.document.getElementById("dataDrawer").hidden,true);
  assert.doesNotMatch(dom.window.document.body.textContent,/Owner private note/u);
  dom.window.document.body.dataset.userRole = "member";
  journal.setIdentity({id:"member"});
  journal.open();
  assert.doesNotMatch(dom.window.document.body.textContent,/Owner private note|Unassigned legacy/u);
  journal.setNextStep("Member private note");
  assert.notEqual(journal.storageKey,"synchronTaskJournalV2:owner");
  dom.window.document.body.dataset.userRole = "owner";
  journal.setIdentity({id:"owner"});
  journal.open();
  assert.match(dom.window.document.body.textContent,/Owner private note/u);
  assert.doesNotMatch(dom.window.document.body.textContent,/Member private note|Unassigned legacy/u);
  assert.equal(dom.window.localStorage.getItem("synchronTaskJournalV1"),old);
  dom.window.close();
});
