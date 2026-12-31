(() => {
  // "Моят ден": the avatar prepares today's plan from the person's profile,
  // calendar and mail. Anything already typed in the box is passed as a note.
  const input = document.getElementById("chatInput");
  const list = document.getElementById("chatMessages");
  if (!input || !list) return;
  const fill = (value, values = {}) =>
    value.replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
  const text = (value, values) => globalThis.NovariumLocale?.text?.(value, values) ?? fill(value, values);
  const render = (element, value) => {
    if (globalThis.SynchronChat?.renderMarkdown) globalThis.SynchronChat.renderMarkdown(element, value);
    else element.textContent = value;
  };

  // "Всяка сутрин": a per-device choice; the first visit of the day then
  // prepares the plan without a click.
  const KEY = "novarium-morning-plan";
  const store = {
    get: (name) => {
      try {
        return globalThis.localStorage?.getItem(name) || "";
      } catch {
        return "";
      }
    },
    set: (name, value) => {
      try {
        globalThis.localStorage?.setItem(name, value);
      } catch {
        // Storage can be unavailable; the button then simply does nothing lasting.
      }
    },
  };
  const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Sofia" });
  // The Monday that starts this week, in Sofia time: one weekly review per week.
  const thisWeek = () => {
    const day = new Date(`${today()}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return day.toISOString().slice(0, 10);
  };
  // "Моят ден" comes by itself each morning, "Моята седмица" each Monday
  // (or the first visit of the week), when the person turns it on.
  const PLANS = {
    day: {
      key: KEY,
      stamp: today,
      title: "Моят ден",
      waiting: "☀️ Подготвям плана ти за днес…",
      on: "✓ Идва сам всяка сутрин · изключи",
      off: "Показвай ми плана сам всяка сутрин",
    },
    week: {
      key: "novarium-weekly-plan",
      stamp: thisWeek,
      title: "Моята седмица",
      waiting: "🗓️ Подготвям прегледа на седмицата…",
      on: "✓ Идва сам всеки понеделник · изключи",
      off: "Показвай ми седмицата сама всеки понеделник",
    },
  };
  const autoToggle = (period) => {
    const plan = PLANS[period];
    const on = store.get(plan.key) === "on";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "morning-toggle";
    button.dataset.period = period;
    button.setAttribute("aria-pressed", String(on));
    button.textContent = text(on ? plan.on : plan.off);
    button.addEventListener("click", () => {
      const next = store.get(plan.key) === "on" ? "off" : "on";
      store.set(plan.key, next);
      if (next === "on") store.set(`${plan.key}-day`, plan.stamp());
      button.replaceWith(autoToggle(period));
    });
    return button;
  };

  // Pictures and video come from the "+" menu (the description typed in the
  // box) or from the chat: a description an answer wrote, made only after the
  // person pressed its button or said a short yes to it (app.js). Both resolve
  // true when the picture or clip is shown, false otherwise.

  // The description in the history: one line, at most 200 characters. The
  // chat marks these lines as the page's own (SynchronChat.remember), and the
  // server knows them by that mark and their shape ("🎨 …", one line of at
  // most 400 characters): it leaves them out when it matches the page's turns
  // with the saved ones, and they do not count as turns. A line is also marked
  // `typed` when the person typed the description in the box: the server keeps
  // those as the person's own words, and a line with a description it gave
  // only while the answer that gave it is kept and among the newest saved
  // messages it reads (pageTurnsKnownToServer).
  const brief = (value) => {
    const characters = Array.from(value.replace(/\s+/gu, " ").trim());
    return characters.length > 200 ? `${characters.slice(0, 199).join("").trimEnd()}…` : characters.join("");
  };
  // The person's line for a picture or a clip: shown whole, remembered brief.
  // Like the progress line and the result, it is the page's own turn, with
  // no retry or edit.
  const askedFor = (chat, sign, description, typed, place = "") => {
    chat.append("user", `${sign} ${place ? `${place}: ` : ""}${description}`, { media: true, remember: false });
    chat.remember?.("user", `${sign} ${brief(description)}`, { typed });
  };
  // From the chat a description waits while an answer or another picture is
  // still being made (up to five minutes), instead of being dropped.
  const chatFree = async (chat) => {
    const until = Date.now() + 5 * 60 * 1000;
    while (chat.busy?.()) {
      if (Date.now() >= until) return false;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    return true;
  };
  // The description to make now, or "" when there is none. Only the "+" menu,
  // which gives no description, reads and clears the box.
  const takeDescription = async (prompt, { fromChat = false } = {}, hint) => {
    const chat = globalThis.SynchronChat;
    if (typeof prompt === "string") {
      const given = prompt.trim();
      if (!given || !chat) return "";
      if (fromChat && !(await chatFree(chat))) return "";
      return chat.busy?.() ? "" : given;
    }
    const typed = input.value.trim();
    if (!typed) {
      input.placeholder = text(hint);
      input.focus();
      return "";
    }
    if (!chat || chat.busy?.()) return "";
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return typed;
  };

  // A picture with its download link, named after its real kind.
  const pictureFigure = (src, alt) => {
    const figure = document.createElement("figure");
    figure.className = "generated-image";
    const image = document.createElement("img");
    image.src = src;
    image.alt = alt;
    const save = document.createElement("a");
    save.href = src;
    const kind = /^data:image\/(png|jpeg|webp);/u.exec(src)?.[1] || "png";
    save.download = `novarium-kartinka.${kind === "jpeg" ? "jpg" : kind}`;
    save.textContent = text("Изтегли картинката");
    figure.append(image, save);
    return figure;
  };
  // The edited copy of an attached photo (done.editedImage, app.js), under
  // the words of its answer.
  // False when the browser cannot decode it: then nothing is shown.
  async function showImage(bubble, src, alt) {
    if (!/^data:image\/(?:png|jpeg|webp);base64,/u.test(String(src))) return false;
    const figure = pictureFigure(src, alt);
    try {
      await figure.querySelector("img").decode();
    } catch {
      return false;
    }
    bubble.append(figure);
    return true;
  }

  // "Нарисувай картинка": the description becomes a picture.
  async function drawImage(prompt, options = {}) {
    const description = await takeDescription(prompt, options, "Първо опиши картинката, после избери „Нарисувай картинка“");
    if (!description) return false;
    const chat = globalThis.SynchronChat;
    // Typed in the box (the "+" menu), not written by an answer.
    const typed = typeof prompt !== "string";
    askedFor(chat, "🎨", description, typed);
    chat.setBusy(true);
    // The progress line is only shown; the history gets the result.
    const bubble = chat.append("agent", text("🎨 Рисувам… това отнема до половин минута."), {
      remember: false,
      media: true,
    });
    try {
      const response = await fetch("/api/images", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: description }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || typeof data.image !== "string") {
        throw new Error(data.error || text("Картинката не стана. Опитай пак."));
      }
      bubble.replaceChildren(pictureFigure(data.image, description));
      // Copy, Read aloud, search and export read this line, not the progress one.
      const made = text("🎨 Нарисувах картинка: {prompt}", { prompt: brief(description) });
      bubble.dataset.rawText = made;
      chat.remember?.("assistant", made, { typed });
      return true;
    } catch (error) {
      render(bubble, `❌ ${error.message}`);
      return false;
    } finally {
      chat.setBusy(false);
      list.scrollTop = list.scrollHeight;
    }
  }

  const YOUTUBE_MAX_BYTES = 64 * 1024 * 1024;
  // "Качи в YouTube": sends the finished clip to the person's own channel.
  // The first time Google asks for a small permission (a link is shown).
  const youtubeButton = (blob, prompt) => {
    const wrap = document.createElement("span");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.action = "video-youtube";
    button.textContent = text("Качи в YouTube");
    const note = document.createElement("span");
    note.className = "video-note";
    note.setAttribute("role", "status");
    const say = (message, href, label) => {
      note.replaceChildren(document.createTextNode(`${message} `));
      if (href) {
        const link = document.createElement("a");
        link.href = href;
        link.textContent = label;
        if (/^https:/u.test(href)) {
          link.target = "_blank";
          link.rel = "noopener";
        }
        note.append(link);
      }
    };
    button.addEventListener("click", async () => {
      button.disabled = true;
      say(text("Качвам в YouTube…"));
      try {
        const title = prompt.replace(/\s+/gu, " ").trim().slice(0, 90);
        const response = await fetch(`/api/google/youtube?title=${encodeURIComponent(title)}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "video/mp4" },
          body: blob,
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.url) {
          if (data.privacy === "public") say(text("Качено в YouTube."), data.url, text("Отвори"));
          else say(text("Качено в YouTube, засега скрито (YouTube още проверява NovariumAI). Можеш да го направиш публично от YouTube Studio."), data.studio || data.url, text("Отвори"));
          return;
        }
        if (typeof data.connect === "string" && data.connect.startsWith("/api/google/connect")) {
          say(text(data.code === "GOOGLE_SCOPE_REQUIRED" ? "Качването в YouTube иска еднократно разрешение. После пак натисни „Качи в YouTube“." : "Google не е свързан."), data.connect, text(data.code === "GOOGLE_SCOPE_REQUIRED" ? "Разреши" : "Свържи Google"));
          return;
        }
        say(data.error || text("YouTube не прие видеото. Опитай пак."));
      } catch {
        say(text("Няма връзка. Опитай пак."));
      } finally {
        button.disabled = false;
      }
    });
    wrap.append(button, note);
    return wrap;
  };

  // "Направи видео": the description becomes a short clip with sound (an ad
  // or anything else). The server sends the MP4 file itself.
  async function makeVideo(prompt, options = {}) {
    const description = await takeDescription(
      prompt,
      options,
      "Първо опиши видеото (напр. реклама за кафене, за телефон), после избери „Направи видео“",
    );
    if (!description) return false;
    const chat = globalThis.SynchronChat;
    const typed = typeof prompt !== "string";
    // One scene of a longer clip: its place, length and shape come from the
    // server, and the page joins the scenes after the last one (joinScenes).
    const { scene } = options;
    const place = scene ? text("Сцена {index} от {count}", { index: scene.index, count: scene.count }) : "";
    askedFor(chat, "🎬", description, typed, place);
    chat.setBusy(true);
    const bubble = chat.append(
      "agent",
      `${place ? `${place}. ` : ""}${text("🎬 Правя видеото… това отнема от една до четири минути. Не затваряй страницата.")}`,
      { remember: false, media: true },
    );
    const uncertainNotice = () => text("Крайният резултат от видеото не е потвърден. Не повтаряй опита, преди да бъде проверен. Връщането на единиците не е потвърдено.");
    const showUncertain = (message = "") => {
      render(bubble, `❌ ${message || uncertainNotice()}`);
      return "uncertain"; // the media card must not offer a blind repeat
    };
    try {
      const response = await fetch("/api/videos", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: description,
          ...(scene ? { durationSeconds: scene.seconds, aspectRatio: scene.aspectRatio } : {}),
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        // A proxy 502/504, transport loss, missing JSON or an old server's
        // generic error is not proof that the submitted work did not run.
        // Only a typed pre-dispatch/initial-rejection receipt is retryable.
        const safePreflight = ["AUTH_REQUIRED", "OWNER_ONLY", "VIDEO_NOT_YET_OPEN", "VIDEO_PROMPT_EMPTY", "VIDEO_NOT_CONFIGURED", "AI_CREDITS_EXHAUSTED", "AI_CAPACITY_LIMIT", "AI_ATTEMPT_LIMIT"];
        const rejected = data?.outcome === "not-accepted" && typeof data.refundConfirmed === "boolean";
        if (rejected && !data.refundConfirmed && data.reservationRequired !== false) {
          return showUncertain(`${data.error || ""} ${text("Връщането на единиците не е потвърдено. Не повтаряй преди проверка.")}`.trim());
        }
        if (rejected || (!data?.outcome && safePreflight.includes(data?.code))) {
          render(bubble, `❌ ${data.error || text("Видеото не стана. Опитай пак.")}`);
          return false;
        }
        const typedUncertain = data?.code === "VIDEO_OUTCOME_UNCERTAIN" || data?.outcome === "refused";
        return showUncertain(typedUncertain && typeof data.error === "string" && data.error.trim()
          ? `${data.error}\n\n${text("Връщането на единиците не е потвърдено. Не повтаряй преди проверка.")}` : "");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const figure = document.createElement("figure");
      figure.className = "generated-video";
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.playsInline = true;
      video.setAttribute("aria-label", description);
      const headerDuration = Number(response.headers?.get?.("X-Video-Duration-Seconds"));
      const durationBadge = document.createElement("span");
      durationBadge.className = "video-duration";
      if (Number.isFinite(headerDuration) && headerDuration > 0) {
        durationBadge.textContent = `⏱ ${Math.round(headerDuration)} ${text("сек.")}`;
      }
      video.addEventListener?.("loadedmetadata", () => {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          durationBadge.textContent = `⏱ ${Math.round(video.duration)} ${text("сек.")}`;
        }
      });
      const save = document.createElement("a");
      save.href = url;
      save.download = "novarium-video.mp4";
      save.textContent = text("Изтегли видеото");
      const actions = document.createElement("div");
      actions.className = "video-actions";
      actions.append(durationBadge, save, youtubeButton(blob, description));
      figure.append(video, actions);
      figure.__clip = blob;
      bubble.replaceChildren(figure);
      if (scene) figure.__scene = scene;
      else offerJoin();
      const made = text("🎬 Направих видео: {prompt}", { prompt: brief(description) });
      bubble.dataset.rawText = made;
      chat.remember?.("assistant", made, { typed });
      return true;
    } catch (error) {
      return showUncertain();
    } finally {
      chat.setBusy(false);
      list.scrollTop = list.scrollHeight;
    }
  }

  // „Слепи видеата“ (RADKO 14.12.2026): the clips made in this chat, in the
  // order they were made, become one MP4. The server joins them with ffmpeg
  // without re-encoding when they match; it costs no units.
  const madeClips = () =>
    [...list.querySelectorAll("figure.generated-video")].filter((figure) => figure.__clip instanceof Blob && figure.isConnected);

  function offerJoin() {
    for (const old of list.querySelectorAll(".video-join")) old.remove();
    const clips = madeClips();
    if (clips.length < 2) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "video-join";
    const count = Math.min(clips.length, 10);
    button.textContent = text("🎞 Слепи {count} видеа в едно", { count });
    button.addEventListener("click", () => void joinVideos(clips.slice(-count)));
    clips[clips.length - 1].querySelector(".video-actions")?.append(button);
  }

  // The scenes of one longer clip, in their order, into one video; false when
  // one of them is no longer on the page.
  async function joinScenes(clip, count) {
    const scenes = new Map(
      madeClips()
        .filter((figure) => figure.__scene?.clip === clip)
        .map((figure) => [figure.__scene.index, figure]),
    );
    if (scenes.size !== count) return false;
    return joinVideos([...scenes].sort(([a], [b]) => a - b).map(([, figure]) => figure));
  }

  async function joinVideos(clips) {
    const chat = globalThis.SynchronChat;
    if (!chat || chat.busy?.()) return false;
    chat.setBusy(true);
    const bubble = chat.append("agent", text("🎞 Слепвам видеата…"), { remember: false, media: true });
    try {
      const blobs = clips.map((figure) => figure.__clip);
      const response = await fetch("/api/videos/join", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Video-Lengths": blobs.map((blob) => blob.size).join(","),
        },
        body: new Blob(blobs),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || text("Видеата не се слепиха. Опитай пак."));
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const figure = document.createElement("figure");
      figure.className = "generated-video joined-video";
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.playsInline = true;
      const seconds = Number(response.headers?.get?.("X-Video-Duration-Seconds"));
      const actions = document.createElement("div");
      actions.className = "video-actions";
      const badge = document.createElement("span");
      badge.className = "video-duration";
      if (Number.isFinite(seconds) && seconds > 0) badge.textContent = `⏱ ${Math.round(seconds)} ${text("сек.")}`;
      const save = document.createElement("a");
      save.href = url;
      save.download = "novarium-video-joined.mp4";
      save.textContent = text("Изтегли видеото");
      // /api/google/youtube takes at most 64 MB, so a bigger joined video is
      // only offered for download.
      if (blob.size <= YOUTUBE_MAX_BYTES) actions.append(badge, save, youtubeButton(blob, text("Слепено видео")));
      else {
        const note = document.createElement("span");
        note.className = "video-note";
        note.textContent = text("За YouTube е над 64 MB: изтегли го и го качи от YouTube Studio.");
        actions.append(badge, save, note);
      }
      figure.append(video, actions);
      bubble.replaceChildren(figure);
      const made = text("🎞 Слепих {count} видеа в едно.", { count: clips.length });
      bubble.dataset.rawText = made;
      chat.remember?.("assistant", made, { typed: false });
      return true;
    } catch (error) {
      render(bubble, `❌ ${error.message}`);
      return false;
    } finally {
      chat.setBusy(false);
      list.scrollTop = list.scrollHeight;
    }
  }

  // The "+" menu sends no description, so the one in the box is used; a
  // description in event.detail.prompt is made as one from the chat.
  const eventPrompt = (event) => {
    const prompt = event.detail?.prompt;
    return typeof prompt === "string" && prompt.trim() ? prompt : undefined;
  };
  document.addEventListener("novarium:draw-image", (event) => {
    const prompt = eventPrompt(event);
    void drawImage(prompt, { fromChat: prompt !== undefined });
  });
  document.addEventListener("novarium:make-video", (event) => {
    const prompt = eventPrompt(event);
    void makeVideo(prompt, { fromChat: prompt !== undefined });
  });
  globalThis.SynchronMedia = { drawImage, makeVideo, joinScenes, showImage };

  // A made clip's file is freed when its turn leaves the chat (a new chat,
  // another conversation, a retry of an earlier answer).
  new MutationObserver((changes) => {
    for (const change of changes) {
      for (const node of change.removedNodes) {
        for (const video of node.querySelectorAll?.('video[src^="blob:"]') || []) {
          URL.revokeObjectURL(video.src);
        }
      }
    }
  }).observe(list, { childList: true });

  const preparePlan = async (period) => {
    const plan = PLANS[period];
    const chat = globalThis.SynchronChat;
    if (!chat || chat.busy?.()) return;
    const note = input.value.trim();
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    chat.append("user", note ? `${text(plan.title)}: ${note}` : text(plan.title));
    chat.setBusy(true);
    const bubble = chat.append("agent", text(plan.waiting));
    try {
      const response = await fetch("/api/daily-plan", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note, period }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || text("Планът не можа да се подготви. Опитай пак."));
      const missing = [
        data.sources?.profile ? "" : text("попълни „Моят аватар“"),
        data.sources?.calendar === null ? text("свържи „Моят Google“ за календар и поща") : "",
      ].filter(Boolean);
      render(
        bubble,
        [data.text, missing.length ? `_${text("За по-точен план")}: ${missing.join("; ")}._` : ""]
          .filter(Boolean)
          .join("\n\n"),
      );
      bubble.append(autoToggle(period));
    } catch (error) {
      render(bubble, `❌ ${error.message}`);
    } finally {
      chat.setBusy(false);
      list.scrollTop = list.scrollHeight;
    }
  };
  document.addEventListener("novarium:daily-plan", () => preparePlan("day"));
  document.addEventListener("novarium:weekly-plan", () => preparePlan("week"));

  // Wait until the person is signed in and the chat is ready. The weekly
  // review goes first; the day plan follows once the chat is free again.
  const due = () =>
    ["week", "day"].filter((period) => {
      const plan = PLANS[period];
      return store.get(plan.key) === "on" && store.get(`${plan.key}-day`) !== plan.stamp();
    });
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    const chat = globalThis.SynchronChat;
    const ready = document.body.dataset.userRole && chat?.append;
    if (!ready && tries < 40) return;
    if (!ready || !due().length) {
      clearInterval(timer);
      return;
    }
    if (chat.busy?.()) {
      if (tries > 400) clearInterval(timer);
      return;
    }
    const period = due()[0];
    store.set(`${PLANS[period].key}-day`, PLANS[period].stamp());
    void preparePlan(period);
  }, 500);
})();
