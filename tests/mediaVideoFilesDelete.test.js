import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import { createLocalDocumentStore } from "../src/services/localDocumentStore.js";
import { userHandleFor } from "../src/services/directMessageService.js";
import {
  MediaChannelsService,
  createMediaStorage,
  mediaBucketName,
  mediaChannelHandlesFor,
  mediaObjectNameFromUrl,
  retryPendingVideoFileDeletes,
} from "../src/services/mediaChannelsService.js";
import { createMediaRouter } from "../src/routes/mediaRouter.js";

const BUCKET = "novariumai-media-eu";
const COLLECTION = "synchron-media-v1";
const DOC_ID = "videos";

const alice = {
  id: "uid-alice",
  email: "alice@example.com",
  displayName: "Алис ТВ",
  role: "member",
  memoryOwnerId: "identity-platform:uid-alice",
};
const bob = {
  id: "uid-bob",
  email: "bob@example.com",
  displayName: "Боб",
  role: "member",
  memoryOwnerId: "identity-platform:uid-bob",
};
const carol = {
  id: "uid-carol",
  email: "carol@example.com",
  displayName: "Карол",
  role: "member",
  memoryOwnerId: "identity-platform:uid-carol",
};
const siteOwner = {
  id: "radko",
  login: "radko",
  displayName: "Радко",
  role: "owner",
  memoryOwnerId: "primary-user",
};

const objectName = (n, ext = "mp4") => `videos/17644600000${String(n).padStart(2, "0")}-a1b2c3d4e5f${n % 10}.${ext}`;
const urlOf = (name, bucket = BUCKET) => `https://storage.googleapis.com/${bucket}/${name}`;

function fakeStorage({ bucket = BUCKET, fails = () => false } = {}) {
  const storage = {
    deleted: [],
    attempts: [],
    uploads: [],
    bucket: () => bucket,
    async upload({ objectName: name, contentType }) {
      storage.uploads.push({ name, contentType });
      return { uploaded: true, mediaUrl: urlOf(name, bucket) };
    },
    async deleteObject(name) {
      storage.attempts.push(name);
      if (fails(name)) {
        const error = new Error("Видео файлът не беше изтрит.");
        error.code = "MEDIA_FILE_DELETE_FAILED";
        error.status = 403;
        throw error;
      }
      storage.deleted.push(name);
      return { deleted: true, alreadyGone: false };
    },
  };
  return storage;
}

async function storedDoc(store) {
  const row = await store.get(COLLECTION, DOC_ID, { includeMetadata: true });
  return row;
}

async function captureErrors(run) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => lines.push(args);
  try {
    const value = await run();
    return { value, lines };
  } finally {
    console.error = original;
  }
}

function service({ store = createLocalDocumentStore(), storage = fakeStorage() } = {}) {
  return { store, storage, media: new MediaChannelsService({ store, storage }) };
}

test("only an upload of ours in the media bucket's videos/ folder names a file", () => {
  const name = "videos/1764460000000-a1b2c3d4e5f6.mp4";
  assert.equal(mediaObjectNameFromUrl(urlOf(name), BUCKET), name);
  assert.equal(
    mediaObjectNameFromUrl(urlOf("videos/1764460000000-a1b2c3d4e5f6.webm"), BUCKET),
    "videos/1764460000000-a1b2c3d4e5f6.webm",
  );
  assert.equal(
    mediaObjectNameFromUrl(urlOf("videos/1764460000000-a1b2c3d4e5f6.mov"), BUCKET),
    "videos/1764460000000-a1b2c3d4e5f6.mov",
  );
  const others = [
    urlOf(name, "other-bucket"),
    urlOf(name, "novariumai-media-eu-old"),
    urlOf("images/1764460000000-a1b2c3d4e5f6.mp4"),
    urlOf("videos/sub/1764460000000-a1b2c3d4e5f6.mp4"),
    urlOf("videos/../1764460000000-a1b2c3d4e5f6.mp4"),
    urlOf("videos/1764460000000-a1b2c3d4e5f6.mp4/x"),
    urlOf("videos%2F1764460000000-a1b2c3d4e5f6.mp4"),
    urlOf("videos/1764460000000-A1B2C3D4E5F6.mp4"),
    urlOf("videos/1764460000000-a1b2c3d4e5f6.exe"),
    urlOf("videos/1764460000000-a1b2c3d4e5f6"),
    urlOf("videos/"),
    `${urlOf(name)}?alt=media`,
    `${urlOf(name)}#t=1`,
    `${urlOf(name)}\n`,
    ` ${urlOf(name)}`,
    `http://storage.googleapis.com/${BUCKET}/${name}`,
    `https://storage.googleapis.com.evil.example/${BUCKET}/${name}`,
    `https://STORAGE.googleapis.com/${BUCKET}/${name}`,
    `https://${BUCKET}.storage.googleapis.com/${name}`,
    `https://storage.cloud.google.com/${BUCKET}/${name}`,
    `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o/${encodeURIComponent(name)}`,
    "https://youtu.be/dQw4w9WgXcQ",
    "",
    null,
    undefined,
    42,
    { toString: () => urlOf(name) },
  ];
  for (const value of others) {
    assert.equal(mediaObjectNameFromUrl(value, BUCKET), "", String(value));
  }
  // A missing or odd bucket setting never matches anything.
  assert.equal(mediaObjectNameFromUrl(`https://storage.googleapis.com//${name}`, ""), "");
  assert.equal(mediaObjectNameFromUrl(urlOf(name, "a/b"), "a/b"), "");
  assert.equal(mediaBucketName({}), BUCKET);
  assert.equal(mediaBucketName({ MEDIA_BUCKET: " my-videos " }), "my-videos");
});

test("removing an uploaded video deletes its file; only its channel or the site owner may remove it", async () => {
  const { store, storage, media } = service();
  await media.publishUploaded(alice, { title: "Моето видео", mediaUrl: urlOf(objectName(1)) });
  await media.publishUploaded(bob, { title: "Видео на Боб", mediaUrl: urlOf(objectName(2)) });
  await media.publish(alice, { title: "YouTube", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  const byTitle = async (title) => (await media.list(alice)).find((video) => video.title === title);

  const aliceUpload = await byTitle("Моето видео");
  await assert.rejects(media.remove(bob, aliceUpload.id), (error) => error.status === 403);
  assert.deepEqual(storage.attempts, []);
  assert.ok(await byTitle("Моето видео"));

  const afterRemove = await media.remove(alice, aliceUpload.id);
  assert.equal(afterRemove.some((video) => video.id === aliceUpload.id), false);
  assert.deepEqual(storage.deleted, [objectName(1)]);
  assert.equal((await storedDoc(store)).data.pendingFileDeletes, undefined);

  // A YouTube entry has no file of ours.
  await media.remove(alice, (await byTitle("YouTube")).id);
  assert.deepEqual(storage.attempts, [objectName(1)]);

  // The site owner may take down anyone's upload, file included.
  await media.remove(siteOwner, (await byTitle("Видео на Боб")).id);
  assert.deepEqual(storage.deleted, [objectName(1), objectName(2)]);

  // An id that is not on the list changes nothing.
  const before = (await storedDoc(store)).updateTime;
  await media.remove(alice, "no-such-video");
  assert.equal((await storedDoc(store)).updateTime, before);
  assert.deepEqual(storage.attempts, [objectName(1), objectName(2)]);
});

test("a video whose address is not our bucket's videos/ folder loses only its list entry", async () => {
  const { storage, media } = service();
  await media.publishUploaded(alice, { title: "Чужда кофа", mediaUrl: urlOf(objectName(3), "other-bucket") });
  await media.publishUploaded(alice, { title: "Стара кофа", mediaUrl: urlOf(objectName(4), `${BUCKET}-old`) });
  await media.publishUploaded(alice, { title: "Друга папка", mediaUrl: urlOf("images/1764460000003-a1b2c3d4e5f3.mp4") });
  for (const video of await media.list(alice)) await media.remove(alice, video.id);
  assert.deepEqual(await media.list(alice), []);
  assert.deepEqual(storage.attempts, []);

  // A file another entry still shows stays until that entry goes too.
  await media.publishUploaded(alice, { title: "Първо", mediaUrl: urlOf(objectName(9)) });
  await media.publishUploaded(alice, { title: "Второ", mediaUrl: urlOf(objectName(9)) });
  const [newest, oldest] = await media.list(alice);
  await media.remove(alice, newest.id);
  assert.deepEqual(storage.attempts, []);
  await media.remove(alice, oldest.id);
  assert.deepEqual(storage.attempts, [objectName(9)]);

  // Two entries of one file leaving together: one delete.
  await media.publishUploaded(alice, { title: "Трето", mediaUrl: urlOf(objectName(19)) });
  await media.publishUploaded(alice, { title: "Четвърто", mediaUrl: urlOf(objectName(19)) });
  const counts = await media.purgeChannelVideos(mediaChannelHandlesFor(alice));
  assert.equal(counts.videos, 2);
  assert.equal(counts.filesDeleted, 1);
  assert.deepEqual(storage.attempts, [objectName(9), objectName(19)]);
});

test("a failed file delete keeps the removal, is logged once and is retried by the cleanup timer", async () => {
  let broken = true;
  const storage = fakeStorage({ fails: () => broken });
  const { store, media } = service({ storage });
  await media.publishUploaded(alice, { title: "Видео", mediaUrl: urlOf(objectName(5)) });
  const [video] = await media.list(alice);

  const { value: afterRemove, lines } = await captureErrors(() => media.remove(alice, video.id));
  assert.deepEqual(afterRemove, []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], "[Media] Video file delete failure");
  assert.deepEqual({ ...lines[0][1] }, { name: "Error", code: "MEDIA_FILE_DELETE_FAILED", status: 403 });
  assert.equal(JSON.stringify(lines).includes("videos/"), false);
  assert.deepEqual((await storedDoc(store)).data.pendingFileDeletes, [objectName(5)]);
  assert.deepEqual(await media.list(alice), []);

  // Still broken: the timer logs one line and keeps the file waiting.
  const stillBroken = await captureErrors(() => media.retryPendingFileDeletes());
  assert.equal(stillBroken.value, 0);
  assert.equal(stillBroken.lines.length, 1);
  assert.deepEqual((await storedDoc(store)).data.pendingFileDeletes, [objectName(5)]);

  broken = false;
  assert.equal(await media.retryPendingFileDeletes(), 1);
  assert.deepEqual(storage.deleted, [objectName(5)]);
  assert.equal((await storedDoc(store)).data.pendingFileDeletes, undefined);
  const attempts = storage.attempts.length;
  assert.equal(await media.retryPendingFileDeletes(), 0);
  assert.equal(storage.attempts.length, attempts);
});

test("the cleanup timer is bounded, moves a failing file to the back and never throws", async () => {
  const bad = objectName(0);
  const storage = fakeStorage({ fails: (name) => name === bad });
  const { store, media } = service({ storage });
  const pending = [bad, ...Array.from({ length: 29 }, (_, index) => objectName(index + 10))];
  await store.set(COLLECTION, DOC_ID, { videos: [], subscriptions: {}, pendingFileDeletes: pending });

  const first = await captureErrors(() => media.retryPendingFileDeletes({ limit: 5 }));
  assert.equal(first.value, 4);
  assert.equal(first.lines.length, 1);
  assert.equal(storage.attempts.length, 5);
  const left = (await storedDoc(store)).data.pendingFileDeletes;
  assert.equal(left.length, 26);
  assert.equal(left.at(-1), bad);
  assert.equal(left[0], objectName(14));

  // The default run takes at most 20.
  const second = await captureErrors(() => media.retryPendingFileDeletes());
  assert.equal(second.value, 20);
  assert.equal((await storedDoc(store)).data.pendingFileDeletes.length, 6);

  // An unreadable list: nothing thrown, one line logged.
  const failing = new MediaChannelsService({
    store: {
      get: async () => {
        throw Object.assign(new Error("down"), { code: "FIRESTORE_UNAVAILABLE", status: 503 });
      },
      commitOperations: async () => {
        throw new Error("must not write");
      },
    },
    storage: fakeStorage(),
  });
  const down = await captureErrors(() => failing.retryPendingFileDeletes());
  assert.equal(down.value, 0);
  assert.equal(down.lines.length, 1);
  assert.equal(down.lines[0][0], "[Media] Pending file delete failure");

  // The timer's own entry point takes no arguments and resolves to a count.
  const timer = await captureErrors(() => retryPendingVideoFileDeletes());
  assert.equal(typeof timer.value, "number");
});

const YOUTUBE_LINK = "https://youtu.be/dQw4w9WgXcQ";
const handleOf = (person) => userHandleFor(person.email);
const titlesOf = (videos, handle) =>
  videos.filter((video) => video.channelId === handle).map((video) => video.title);
// The whole list, oldest first; a stored entry's title is its id.
const allTitles = (videos) => videos.map((video) => video.title);

// A stored list entry titled by its id; with `file` it is an upload of it.
function storedEntry(id, channelId, file = "") {
  return {
    id,
    kind: file ? "upload" : "youtube",
    ...(file ? { mediaUrl: urlOf(file) } : { youtubeId: "dQw4w9WgXcQ" }),
    title: id,
    channelId,
    channelName: "Канал",
    likes: [],
    createdAt: "2026-11-01T00:00:00.000Z",
  };
}

function entriesOf(prefix, channelId, count) {
  return Array.from({ length: count }, (_, index) => storedEntry(`${prefix}${index}`, channelId));
}

// Nine other members with 20 entries each: 180.
function nineFullChannels() {
  return Array.from({ length: 9 }, (_, n) =>
    entriesOf(`m${n}-`, userHandleFor(`member${n}@example.com`), 20),
  ).flat();
}

test("a flood of posts pushes out only the poster's own oldest entries, never another person's video or file", async () => {
  const { store, storage, media } = service();
  await media.publishUploaded(alice, { title: "Видео на Алис", mediaUrl: urlOf(objectName(1)) });
  await media.publishUploaded(bob, { title: "Б1", mediaUrl: urlOf(objectName(2)) });
  await media.publishUploaded(bob, { title: "Б2", mediaUrl: urlOf(objectName(3)) });
  for (let index = 0; index < 200; index += 1) {
    await media.publish(bob, { title: `Спам ${index}`, videoUrl: YOUTUBE_LINK });
  }
  const stored = (await storedDoc(store)).data;
  assert.deepEqual(titlesOf(stored.videos, handleOf(alice)), ["Видео на Алис"]);
  assert.equal(storage.attempts.includes(objectName(1)), false);
  // Bob keeps his newest 20; his own uploads were the first to make room.
  assert.deepEqual(
    titlesOf(stored.videos, handleOf(bob)),
    Array.from({ length: 20 }, (_, index) => `Спам ${180 + index}`),
  );
  assert.deepEqual(storage.deleted, [objectName(2), objectName(3)]);
  assert.equal(stored.videos.length, 21);
  assert.equal(stored.pendingFileDeletes, undefined);
});

test("a full list never takes another person's entry: a newcomer is refused, a poster with an entry gives up their own", async () => {
  const { store, storage, media } = service();
  // 1 + 180 + 1 + 18 = 200; the oldest entries are uploads of other people.
  const channels = nineFullChannels();
  channels[0] = storedEntry("m0-0", userHandleFor("member0@example.com"), objectName(60));
  await store.set(COLLECTION, DOC_ID, {
    videos: [
      storedEntry("m9-0", userHandleFor("member9@example.com"), objectName(61)),
      ...channels,
      storedEntry("carol-0", handleOf(carol), objectName(62)),
      ...entriesOf("dora-", userHandleFor("dora@example.com"), 18),
    ],
    subscriptions: {},
  });
  const before = allTitles((await storedDoc(store)).data.videos);
  const FULL = "„Медия“ е пълна: 200 записа на всички хора заедно. Ще можеш да публикуваш, когато някой махне свой запис.";

  // A newcomer's link is refused; nobody's entry or file goes.
  await assert.rejects(
    media.publish(alice, { title: "Ново", videoUrl: YOUTUBE_LINK }),
    (error) => error.status === 409 && error.code === "MEDIA_FULL" && error.message === FULL,
  );
  // A newcomer's upload is refused before any file goes up.
  const uploaded = await request(appFor(media, storage))
    .post("/api/media/upload")
    .set("Content-Type", "video/mp4")
    .send(Buffer.from("fake video bytes"));
  assert.equal(uploaded.status, 409);
  assert.equal(uploaded.body.error, FULL);
  assert.deepEqual(storage.uploads, []);
  await assert.rejects(media.startLive(alice, { title: "На живо", liveRoomId: "live_alice01" }), { code: "MEDIA_FULL" });
  let stored = (await storedDoc(store)).data;
  assert.deepEqual(allTitles(stored.videos), before);
  assert.deepEqual(storage.attempts, []);

  // Carol has one entry: her new one takes its place, with its file.
  await media.startLive(carol, { title: "На живо", liveRoomId: "live_carol01" });
  stored = (await storedDoc(store)).data;
  assert.deepEqual(allTitles(stored.videos), [...before.filter((title) => title !== "carol-0"), "На живо"]);
  assert.deepEqual(storage.deleted, [objectName(62)]);
  assert.equal(stored.pendingFileDeletes, undefined);
});

test("on a full list a poster's own oldest entry leaves, however small the poster's channel", async () => {
  const { store, storage, media } = service();
  // Twenty channels of 10 fill the list; Carol's oldest entry is an upload.
  const members = Array.from({ length: 19 }, (_, n) =>
    entriesOf(`m${n}-`, userHandleFor(`member${n}@example.com`), 10),
  ).flat();
  const carols = entriesOf("carol-", handleOf(carol), 10);
  carols[0] = storedEntry("carol-0", handleOf(carol), objectName(64));
  await store.set(COLLECTION, DOC_ID, { videos: [...members, ...carols], subscriptions: {} });
  const before = allTitles((await storedDoc(store)).data.videos);

  // Carol's own oldest leaves, not member0's older one.
  await media.publish(carol, { title: "carol-new", videoUrl: YOUTUBE_LINK });
  let stored = (await storedDoc(store)).data;
  const afterCarol = [...before.filter((title) => title !== "carol-0"), "carol-new"];
  assert.deepEqual(allTitles(stored.videos), afterCarol);
  assert.deepEqual(storage.deleted, [objectName(64)]);

  // A newcomer is refused: member0's entry stays.
  await assert.rejects(media.publish(alice, { title: "alice-new", videoUrl: YOUTUBE_LINK }), { code: "MEDIA_FULL" });
  stored = (await storedDoc(store)).data;
  assert.deepEqual(allTitles(stored.videos), afterCarol);
  assert.deepEqual(storage.attempts, [objectName(64)]);
});

test("a channel at its 20-entry limit gives up its own oldest entry; one over it from before keeps its size", async () => {
  const { store, storage, media } = service();
  const erin = { id: "uid-erin", email: "erin@example.com", displayName: "Ерин", role: "member" };
  const carols = entriesOf("carol-", handleOf(carol), 20);
  carols[0] = storedEntry("carol-0", handleOf(carol), objectName(71));
  const erins = entriesOf("erin-", handleOf(erin), 30);
  erins[0] = storedEntry("erin-0", handleOf(erin), objectName(72));
  erins[1] = storedEntry("erin-1", handleOf(erin), objectName(73));
  await store.set(COLLECTION, DOC_ID, {
    videos: [storedEntry("bob-0", handleOf(bob), objectName(70)), ...carols, ...erins],
    subscriptions: {},
  });

  await media.publish(carol, { title: "carol-new", videoUrl: YOUTUBE_LINK });
  let stored = (await storedDoc(store)).data;
  assert.deepEqual(titlesOf(stored.videos, handleOf(carol)), [
    ...carols.slice(1).map((video) => video.title),
    "carol-new",
  ]);
  assert.deepEqual(titlesOf(stored.videos, handleOf(bob)), ["bob-0"]);
  assert.deepEqual(storage.deleted, [objectName(71)]);

  // Over the limit from before: one entry leaves per post, not eleven.
  await media.publishUploaded(erin, { title: "erin-new", mediaUrl: urlOf(objectName(74)) });
  stored = (await storedDoc(store)).data;
  const erinTitles = titlesOf(stored.videos, handleOf(erin));
  assert.equal(erinTitles.length, 30);
  assert.deepEqual([erinTitles[0], erinTitles.at(-1)], ["erin-1", "erin-new"]);
  assert.deepEqual(storage.deleted, [objectName(71), objectName(72)]);

  // Below the limit nothing leaves.
  await media.publish(bob, { title: "bob-new", videoUrl: YOUTUBE_LINK });
  stored = (await storedDoc(store)).data;
  assert.deepEqual(titlesOf(stored.videos, handleOf(bob)), ["bob-0", "bob-new"]);
  assert.deepEqual(storage.attempts, [objectName(71), objectName(72)]);
  assert.equal(stored.pendingFileDeletes, undefined);
});

test("an upload that loses the last place meanwhile is refused and its file deleted; an unreadable list uploads nothing", async () => {
  const store = createLocalDocumentStore();
  // 199 entries: one place left, and neither Alice nor Bob has an entry.
  await store.set(COLLECTION, DOC_ID, {
    videos: [...nineFullChannels(), ...entriesOf("dora-", userHandleFor("dora@example.com"), 19)],
    subscriptions: {},
  });
  const before = allTitles((await storedDoc(store)).data.videos);
  const storage = fakeStorage();
  const other = new MediaChannelsService({ store, storage: fakeStorage() });
  let raced = false;
  const racing = new MediaChannelsService({
    store: {
      get: (...args) => store.get(...args),
      commitOperations: async (operations) => {
        if (!raced) {
          raced = true;
          // Bob takes the last place between the upload's read and its write.
          await other.publish(bob, { title: "Последното място", videoUrl: YOUTUBE_LINK });
        }
        return store.commitOperations(operations);
      },
    },
    storage,
  });
  const response = await request(appFor(racing, storage))
    .post("/api/media/upload")
    .set("Content-Type", "video/mp4")
    .send(Buffer.from("fake video bytes"));
  // The write reads the list again: it is full now and Alice has no entry
  // there, so her upload is refused and its file deleted; nobody else's goes.
  assert.equal(response.status, 409);
  assert.equal(storage.uploads.length, 1);
  assert.deepEqual(storage.deleted, [storage.uploads[0].name]);
  const stored = (await storedDoc(store)).data;
  assert.deepEqual(allTitles(stored.videos), [...before, "Последното място"]);

  // A list that cannot be read: refused before any file goes up.
  const downStorage = fakeStorage();
  const down = new MediaChannelsService({
    store: {
      get: async () => {
        throw new Error("down");
      },
      commitOperations: async () => {
        throw new Error("must not write");
      },
    },
    storage: downStorage,
  });
  const unreadable = await request(appFor(down, downStorage))
    .post("/api/media/upload")
    .set("Content-Type", "video/mp4")
    .send(Buffer.from("fake video bytes"));
  assert.equal(unreadable.status, 503);
  assert.equal(unreadable.body.error, "Видеата временно не са достъпни. Опитай пак.");
  assert.deepEqual(downStorage.uploads, []);
});

test("a refused upload whose file does not delete waits in the pending list until the cleanup deletes it", async () => {
  const store = createLocalDocumentStore();
  // 199 entries: one place left, and Alice has none.
  await store.set(COLLECTION, DOC_ID, {
    videos: [...nineFullChannels(), ...entriesOf("dora-", userHandleFor("dora@example.com"), 19)],
    subscriptions: {},
  });
  let broken = true;
  const storage = fakeStorage({ fails: () => broken });
  const other = new MediaChannelsService({ store, storage: fakeStorage() });
  let raced = false;
  const racing = new MediaChannelsService({
    store: {
      get: (...args) => store.get(...args),
      commitOperations: async (operations) => {
        if (!raced) {
          raced = true;
          // Bob takes the last place between the upload's read and its write.
          await other.publish(bob, { title: "Последното място", videoUrl: YOUTUBE_LINK });
        }
        return store.commitOperations(operations);
      },
    },
    storage,
  });
  const { value: response, lines } = await captureErrors(() =>
    request(appFor(racing, storage))
      .post("/api/media/upload")
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("fake video bytes")),
  );
  assert.equal(response.status, 409);
  const [{ name }] = storage.uploads;
  assert.deepEqual(storage.attempts, [name]);
  assert.deepEqual(storage.deleted, []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], "[Media] Video file delete failure");
  assert.deepEqual((await storedDoc(store)).data.pendingFileDeletes, [name]);

  broken = false;
  assert.equal(await racing.retryPendingFileDeletes(), 1);
  assert.deepEqual(storage.deleted, [name]);
  assert.equal((await storedDoc(store)).data.pendingFileDeletes, undefined);
});

test("an upload whose write went through but answered with an error keeps its video and its file", async () => {
  const store = createLocalDocumentStore();
  const storage = fakeStorage();
  let lost = false;
  const media = new MediaChannelsService({
    store: {
      get: (...args) => store.get(...args),
      commitOperations: async (operations) => {
        const result = await store.commitOperations(operations);
        if (!lost) {
          lost = true;
          // The write is saved, but its answer never comes back.
          throw Object.assign(new Error("deadline"), { code: "FIRESTORE_UNAVAILABLE", status: 503 });
        }
        return result;
      },
    },
    storage,
  });
  const { value: response } = await captureErrors(() =>
    request(appFor(media, storage))
      .post("/api/media/upload")
      .set("Content-Type", "video/mp4")
      .send(Buffer.from("fake video bytes")),
  );
  assert.equal(response.status, 503);
  const [{ name }] = storage.uploads;
  // The list shows the file, so it is neither deleted nor queued.
  assert.deepEqual(storage.attempts, []);
  const stored = (await storedDoc(store)).data;
  assert.deepEqual(stored.videos.map((video) => mediaObjectNameFromUrl(video.mediaUrl, BUCKET)), [name]);
  assert.equal(stored.pendingFileDeletes, undefined);
  assert.equal(await media.discardUploadedFile(name), false);
  assert.deepEqual(storage.attempts, []);
});

async function twoChannels() {
  const ctx = service();
  const { media } = ctx;
  await media.publishUploaded(alice, { title: "A1", mediaUrl: urlOf(objectName(21)) });
  await media.publishUploaded(alice, { title: "A2", mediaUrl: urlOf(objectName(22, "webm")) });
  await media.publish(alice, { title: "A3", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  await media.startLive(alice, { title: "A4", liveRoomId: "live_alice01" });
  await media.publishUploaded(bob, { title: "B1", mediaUrl: urlOf(objectName(31)) });
  await media.publish(bob, { title: "B2", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  const id = async (title) => (await media.list(bob)).find((video) => video.title === title).id;
  await media.toggleLike(alice, await id("B1"));
  await media.toggleLike(alice, await id("A1"));
  await media.toggleLike(bob, await id("A1"));
  await media.toggleLike(bob, await id("B1"));
  await media.toggleLike(carol, await id("B2"));
  const handles = {
    alice: userHandleFor(alice.email),
    bob: userHandleFor(bob.email),
    carol: userHandleFor(carol.email),
  };
  await media.toggleSubscribe(bob, handles.alice);
  await media.toggleSubscribe(carol, handles.alice);
  await media.toggleSubscribe(alice, handles.bob);
  await media.toggleSubscribe(carol, handles.bob);
  return { ...ctx, handles, id };
}

test("an account's purge removes only that person's videos, files, likes and subscriptions", async () => {
  const { store, storage, media, handles } = await twoChannels();

  const counts = await media.purgeChannelVideos(mediaChannelHandlesFor(alice));
  assert.deepEqual(counts, {
    videos: 4,
    likes: 1,
    subscriptions: 1,
    subscribers: 2,
    filesDeleted: 2,
    filesPending: 0,
    filesSkipped: 0,
  });
  assert.deepEqual(storage.deleted, [objectName(21), objectName(22, "webm")]);

  const stored = (await storedDoc(store)).data;
  assert.deepEqual(stored.videos.map((video) => video.title), ["B1", "B2"]);
  assert.deepEqual(stored.videos.find((video) => video.title === "B1").likes, [handles.bob]);
  assert.deepEqual(stored.videos.find((video) => video.title === "B2").likes, [handles.carol]);
  assert.deepEqual(stored.subscriptions, { [handles.bob]: [handles.carol] });
  const text = JSON.stringify(stored);
  assert.equal(text.includes(handles.alice), false);
  assert.equal(text.includes("Алис ТВ"), false);
  assert.equal(text.includes(objectName(21)), false);

  // Bob's channel is untouched.
  const bobView = await media.list(bob);
  assert.equal(bobView.length, 2);
  assert.equal(bobView.find((video) => video.title === "B1").mediaUrl, urlOf(objectName(31)));
  assert.equal(bobView.find((video) => video.title === "B1").subscribersCount, 1);

  // A second purge finds nothing and writes nothing.
  const before = (await storedDoc(store)).updateTime;
  assert.deepEqual(await media.purgeChannelVideos(handles.alice), {
    videos: 0,
    likes: 0,
    subscriptions: 0,
    subscribers: 0,
    filesDeleted: 0,
    filesPending: 0,
    filesSkipped: 0,
  });
  assert.equal((await storedDoc(store)).updateTime, before);
  assert.equal(storage.attempts.length, 2);
});

test("a purge takes whole handles only and changes nothing for anything else", async () => {
  const { store, storage, media, handles } = await twoChannels();
  const before = await storedDoc(store);
  for (const bad of [
    alice.email,
    alice.memoryOwnerId,
    handles.alice.slice(0, 8),
    `${handles.alice}x`,
    handles.alice.toUpperCase(),
    ` ${handles.alice}`,
    "",
    null,
    undefined,
    [],
    [handles.alice, "u_"],
  ]) {
    await assert.rejects(media.purgeChannelVideos(bad), (error) => error.code === "MEDIA_CHANNEL_INVALID");
    await assert.rejects(media.exportChannelVideos(bad), (error) => error.code === "MEDIA_CHANNEL_INVALID");
  }
  // A real handle with no media: nothing to do.
  assert.equal((await media.purgeChannelVideos(userHandleFor("dora@example.com"))).videos, 0);
  const after = await storedDoc(store);
  assert.equal(after.updateTime, before.updateTime);
  assert.deepEqual(after.data, before.data);
  assert.deepEqual(storage.attempts, []);
});

test("a purge fails without deleting any file when the list cannot be read or written", async () => {
  const storage = fakeStorage();
  const row = {
    data: {
      videos: [
        {
          id: "a1",
          kind: "upload",
          mediaUrl: urlOf(objectName(41)),
          title: "A1",
          channelId: userHandleFor(alice.email),
          channelName: "Алис ТВ",
          likes: [],
        },
      ],
      subscriptions: {},
    },
    updateTime: "2026-12-01T10:00:00.000000Z",
  };
  const unwritable = new MediaChannelsService({
    store: {
      get: async () => row,
      commitOperations: async () => {
        throw Object.assign(new Error("down"), { code: "FIRESTORE_UNAVAILABLE", status: 503, upstreamStatus: 503 });
      },
    },
    storage,
  });
  await assert.rejects(unwritable.purgeChannelVideos(mediaChannelHandlesFor(alice)), (error) =>
    error.code === "MEDIA_STORE_UNAVAILABLE" && error.status === 503,
  );
  const unreadable = new MediaChannelsService({
    store: {
      get: async () => {
        throw new Error("down");
      },
      commitOperations: async () => {
        throw new Error("must not write");
      },
    },
    storage,
  });
  await assert.rejects(unreadable.purgeChannelVideos(mediaChannelHandlesFor(alice)), (error) =>
    error.code === "MEDIA_STORE_UNAVAILABLE",
  );
  await assert.rejects(unreadable.exportChannelVideos(mediaChannelHandlesFor(alice)), (error) =>
    error.code === "MEDIA_STORE_UNAVAILABLE",
  );
  assert.deepEqual(storage.attempts, []);
});

test("a write made at the same moment is kept, and a purged video never comes back", async () => {
  const store = createLocalDocumentStore();
  const storage = fakeStorage();
  const other = new MediaChannelsService({ store, storage });
  await other.publishUploaded(alice, { title: "A1", mediaUrl: urlOf(objectName(51)) });
  await other.publish(bob, { title: "B1", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  const aliceVideo = (await other.list(alice)).find((video) => video.title === "A1");

  // Bob publishes between the purge's read and its write.
  let raced = false;
  const racing = {
    get: (...args) => store.get(...args),
    commitOperations: async (operations) => {
      if (!raced) {
        raced = true;
        await other.publish(bob, { title: "B2", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
      }
      return store.commitOperations(operations);
    },
  };
  const purging = new MediaChannelsService({ store: racing, storage });
  const counts = await purging.purgeChannelVideos(mediaChannelHandlesFor(alice));
  assert.equal(counts.videos, 1);
  assert.deepEqual((await storedDoc(store)).data.videos.map((video) => video.title), ["B1", "B2"]);

  // A like on Alice's video that read the list before the purge wrote it.
  const store2 = createLocalDocumentStore();
  const first = new MediaChannelsService({ store: store2, storage: fakeStorage() });
  await first.publishUploaded(alice, { title: "A1", mediaUrl: urlOf(objectName(52)) });
  const [video] = await first.list(alice);
  let purged = false;
  const lateLiker = new MediaChannelsService({
    store: {
      get: (...args) => store2.get(...args),
      commitOperations: async (operations) => {
        if (!purged) {
          purged = true;
          await first.purgeChannelVideos(mediaChannelHandlesFor(alice));
        }
        return store2.commitOperations(operations);
      },
    },
    storage: fakeStorage(),
  });
  await assert.rejects(lateLiker.toggleLike(bob, video.id), (error) => error.status === 404);
  assert.deepEqual((await storedDoc(store2)).data.videos, []);
  assert.notEqual(aliceVideo, undefined);
});

test("the data copy holds the person's channel and only counts or names of others", async () => {
  const { media, handles } = await twoChannels();
  const copy = await media.exportChannelVideos(mediaChannelHandlesFor(alice));
  assert.deepEqual(
    copy.videos.map(({ id, createdAt, ...rest }) => {
      assert.equal(typeof id, "string");
      assert.equal(typeof createdAt, "string");
      return rest;
    }),
    [
      { kind: "upload", title: "A1", mediaUrl: urlOf(objectName(21)), channelName: "Алис ТВ", likesCount: 2 },
      { kind: "upload", title: "A2", mediaUrl: urlOf(objectName(22, "webm")), channelName: "Алис ТВ", likesCount: 0 },
      { kind: "youtube", title: "A3", youtubeId: "dQw4w9WgXcQ", channelName: "Алис ТВ", likesCount: 0 },
      { kind: "live", title: "A4", liveRoomId: "live_alice01", channelName: "Алис ТВ", likesCount: 0 },
    ],
  );
  assert.equal(copy.channelSubscribers, 2);
  assert.deepEqual(copy.subscriptions, [{ channelId: handles.bob, channelName: "Боб" }]);
  assert.deepEqual(
    copy.likedVideos.map(({ title, channelName }) => ({ title, channelName })),
    [
      { title: "A1", channelName: "Алис ТВ" },
      { title: "B1", channelName: "Боб" },
    ],
  );
  const text = JSON.stringify(copy);
  assert.deepEqual(JSON.parse(text), copy);
  assert.equal(text.includes(handles.carol), false);
  assert.equal(/token|secret|password|hash|pendingFileDeletes|likes"/iu.test(text), false);

  const empty = await media.exportChannelVideos(userHandleFor("dora@example.com"));
  assert.deepEqual(empty, { videos: [], channelSubscribers: 0, subscriptions: [], likedVideos: [] });
});

test("the handles for a person are the ones their channel was made with", async () => {
  const { media } = service();
  await media.publish(alice, { title: "С имейл", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  const noEmail = { id: "uid-erin", email: "", memoryOwnerId: "identity-platform:uid-erin", role: "member" };
  await media.publish(noEmail, { title: "Без имейл", videoUrl: "https://youtu.be/dQw4w9WgXcQ" });
  const list = await media.list(alice);
  const channelOf = (title) => list.find((video) => video.title === title).channelId;
  assert.ok(mediaChannelHandlesFor(alice).includes(channelOf("С имейл")));
  assert.ok(mediaChannelHandlesFor(noEmail).includes(channelOf("Без имейл")));
  assert.equal(mediaChannelHandlesFor(alice).includes(channelOf("Без имейл")), false);
  assert.equal(mediaChannelHandlesFor(noEmail).includes(channelOf("С имейл")), false);
  assert.deepEqual(mediaChannelHandlesFor({}), []);
  for (const handle of mediaChannelHandlesFor(alice)) assert.match(handle, /^u_[0-9a-f]{12}$/u);
});

test("the storage client deletes with the runtime identity and refuses any other name", async () => {
  const calls = [];
  let deleteStatus = 204;
  let tokenOk = true;
  let networkDown = false;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, method: options.method || "GET", headers: options.headers || {} });
    if (url.startsWith("http://metadata.google.internal/")) {
      return { ok: tokenOk, status: tokenOk ? 200 : 500, json: async () => ({ access_token: "runtime-token" }) };
    }
    if (networkDown) throw new TypeError("fetch failed");
    if (options.method === "DELETE") return { ok: deleteStatus < 300, status: deleteStatus };
    return { ok: true, status: 200 };
  };
  const storage = createMediaStorage({ env: { MEDIA_BUCKET: BUCKET }, fetchImpl });
  const name = "videos/1764460000000-a1b2c3d4e5f6.mp4";

  assert.deepEqual(await storage.deleteObject(name), { deleted: true, alreadyGone: false });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token");
  assert.equal(calls[0].headers["Metadata-Flavor"], "Google");
  assert.equal(calls[1].method, "DELETE");
  assert.equal(calls[1].url, `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o/videos%2F1764460000000-a1b2c3d4e5f6.mp4`);
  assert.equal(calls[1].headers.Authorization, "Bearer runtime-token");

  deleteStatus = 404;
  assert.deepEqual(await storage.deleteObject(name), { deleted: true, alreadyGone: true });
  deleteStatus = 403;
  await assert.rejects(storage.deleteObject(name), (error) =>
    error.code === "MEDIA_FILE_DELETE_FAILED" && error.status === 403 && !error.message.includes("token"),
  );
  networkDown = true;
  await assert.rejects(storage.deleteObject(name), (error) => error.code === "MEDIA_STORAGE_UNAVAILABLE");
  networkDown = false;

  calls.length = 0;
  for (const bad of ["", "videos/../x.mp4", "images/1764460000000-a1b2c3d4e5f6.mp4", `${name}?x=1`, "videos/", null]) {
    await assert.rejects(storage.deleteObject(bad), (error) => error.code === "MEDIA_FILE_INVALID");
  }
  const oddBucket = createMediaStorage({ env: { MEDIA_BUCKET: "a/b" }, fetchImpl });
  await assert.rejects(oddBucket.deleteObject(name), (error) => error.code === "MEDIA_FILE_INVALID");
  assert.equal(calls.length, 0);

  tokenOk = false;
  await assert.rejects(storage.deleteObject(name), (error) => error.code === "MEDIA_STORAGE_UNAVAILABLE");
  assert.equal(calls.some((call) => call.method === "DELETE"), false);
  assert.deepEqual(await storage.upload({ objectName: name, contentType: "video/mp4", body: Buffer.from("x") }), {
    uploaded: false,
    reason: "no-identity",
  });

  // The upload keeps its request: same identity, same address.
  tokenOk = true;
  calls.length = 0;
  assert.deepEqual(await storage.upload({ objectName: name, contentType: "video/mp4", body: Buffer.from("x") }), {
    uploaded: true,
    mediaUrl: urlOf(name),
  });
  assert.equal(
    calls[1].url,
    `https://storage.googleapis.com/upload/storage/v1/b/${BUCKET}/o?uploadType=media&name=videos%2F1764460000000-a1b2c3d4e5f6.mp4`,
  );
  assert.equal(calls[1].method, "POST");
  assert.deepEqual(calls[1].headers, { Authorization: "Bearer runtime-token", "Content-Type": "video/mp4" });
});

function appFor(media, storage, owner = alice) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.owner = owner;
    next();
  });
  app.use("/api/media", createMediaRouter({ service: media, storage }));
  return app;
}

test("the media routes upload, take a video down with its file, and drop a file that never reached the list", async () => {
  const { storage, media } = service();
  const app = appFor(media, storage);
  const uploaded = await request(app)
    .post("/api/media/upload")
    .set("Content-Type", "video/mp4")
    .set("X-Video-Title", encodeURIComponent("Моето видео"))
    .send(Buffer.from("fake video bytes"));
  assert.equal(uploaded.status, 201);
  const [{ name }] = storage.uploads;
  assert.match(name, /^videos\/\d{13}-[0-9a-f]{12}\.mp4$/u);
  assert.equal(uploaded.body.mediaUrl, urlOf(name));
  assert.equal(uploaded.body.videos[0].title, "Моето видео");

  const removed = await request(app).delete(`/api/media/${encodeURIComponent(uploaded.body.videos[0].id)}`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.videos, []);
  assert.deepEqual(storage.deleted, [name]);

  // The list could not be written: the uploaded file goes again.
  const brokenStorage = fakeStorage();
  const broken = new MediaChannelsService({
    store: {
      get: async () => null,
      commitOperations: async () => {
        throw Object.assign(new Error("down"), { code: "FIRESTORE_UNAVAILABLE", status: 503 });
      },
    },
    storage: brokenStorage,
  });
  const failed = await request(appFor(broken, brokenStorage))
    .post("/api/media/upload")
    .set("Content-Type", "video/webm")
    .send(Buffer.from("fake video bytes"));
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error, "Видеата временно не са достъпни. Опитай пак.");
  assert.deepEqual(brokenStorage.deleted, [brokenStorage.uploads[0].name]);

  // Outside Cloud Run there is no identity: nothing is uploaded or deleted.
  const local = fakeStorage();
  local.upload = async () => ({ uploaded: false, reason: "no-identity" });
  const offline = await request(appFor(media, local))
    .post("/api/media/upload")
    .set("Content-Type", "video/mp4")
    .send(Buffer.from("fake video bytes"));
  assert.equal(offline.status, 503);
  assert.equal(offline.body.error, "Качването на видеа работи само в облачната среда.");
  assert.deepEqual(local.attempts, []);
});
