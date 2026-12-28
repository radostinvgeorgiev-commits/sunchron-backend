import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
const source = (name) =>
  readFileSync(new URL("../public/" + name, import.meta.url), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("actual reminder helper and routine UI prompt only explicitly, truthful denial/active page and account isolation", async () => {
  const dom = new JSDOM("<!doctype html><body></body>", {
    url: "https://novarium.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window;
  let requests = 0,
    notifications = [],
    interval,
    resolvePermission;
  class Notification {
    static permission = "default";
    static requestPermission() {
      requests++;
      return new Promise((resolve) => {
        resolvePermission = resolve;
      });
    }
    constructor(title, options) {
      notifications.push({ title, options });
    }
  }
  w.Notification = Notification;
  w.setInterval = (fn) => {
    interval = fn;
    return 1;
  };
  w.localStorage.setItem("novariumRoutineReminderTime", "22:00"); // stale account-global legacy value must not migrate
  w.eval(source("notifications-helper.js"));
  w.eval(source("routines.js"));
  const button = w.document.querySelector(".routines-reminder-btn"),
    off = w.document.querySelector(".routines-reminder-off"),
    time = w.document.querySelector(".routines-reminder-time");
  const status = () =>
    w.document.querySelector(".routines-dialog .share-status").textContent;
  const choose = (profile) =>
    w.NovariumRoutines.setIdentity(
      profile ? { id: profile, authProvider: "identity-platform" } : null,
    );
  choose("alpha");
  assert.equal(requests, 0);
  assert.equal(time.value, "08:30");
  time.value = "11:00";
  button.click();
  resolvePermission("denied");
  await flush();
  assert.match(status(), /не е включено/u);
  assert.equal(
    w.localStorage.getItem(
      "novariumRoutineReminderTime:v2:identity-platform%3Aalpha",
    ),
    null,
  );
  button.click();
  Notification.permission = "granted";
  resolvePermission("granted");
  await flush();
  assert.match(status(), /Не работи при затворено приложение/u);
  assert.equal(
    w.localStorage.getItem(
      "novariumRoutineReminderTime:v2:identity-platform%3Aalpha",
    ),
    "11:00",
  );
  choose("beta");
  assert.equal(time.value, "08:30");
  assert.equal(
    w.localStorage.getItem(
      "novariumRoutineReminderTime:v2:identity-platform%3Abeta",
    ),
    null,
  );
  const now = new Date();
  time.value = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  button.click();
  await flush();
  interval();
  interval();
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, "NovariumAI");
  assert.doesNotMatch(JSON.stringify(notifications), /beta|alpha|22:00/u);
  off.click();
  interval();
  assert.match(status(), /изключено/u);
  choose("alpha");
  assert.equal(time.value, "11:00");
  Notification.permission = "default";
  button.click();
  choose("beta");
  resolvePermission("granted");
  await flush();
  assert.equal(
    w.localStorage.getItem(
      "novariumRoutineReminderTime:v2:identity-platform%3Abeta",
    ),
    null,
  );
  w.dispatchEvent(
    new w.StorageEvent("storage", {
      key: "novariumRoutineReminderActive:v2",
      newValue: "foreign-profile",
    }),
  );
  assert.equal(button.disabled, true);
  choose(null);
  assert.equal(button.disabled, true);
  w.close();
});
test("actual service worker ignores remote title/body/call links and opens only same-origin root", async () => {
  const handlers = {},
    shows = [],
    opens = [];
  const self = {
    location: { origin: "https://cloudaicore.com" },
    addEventListener: (name, fn) => (handlers[name] = fn),
    registration: { showNotification: async (...args) => shows.push(args) },
    clients: {
      matchAll: async () => [
        {
          url: "https://evil.invalid/",
          focus: async () => {
            throw Error("wrong origin");
          },
        },
      ],
      openWindow: async (url) => opens.push(url),
    },
  };
  vm.runInNewContext(source("sw.js"), { self, URL });
  let pending;
  handlers.push({
    data: {
      json: () => ({
        notification: { title: "PRIVATE", body: "SECRET" },
        data: { isCall: "1", url: "https://evil.invalid/" },
      }),
    },
    waitUntil: (p) => (pending = p),
  });
  await pending;
  assert.equal(shows[0][0], "NovariumAI");
  assert.doesNotMatch(
    JSON.stringify(shows),
    /PRIVATE|SECRET|evil.invalid|requireInteraction/u,
  );
  handlers.notificationclick({
    notification: { close() {} },
    waitUntil: (p) => (pending = p),
  });
  await pending;
  assert.deepEqual(opens, ["https://cloudaicore.com/"]);
});
