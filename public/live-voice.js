(() => {
  // Real-time bidirectional voice conversation with the avatar via Gemini 3.8 Live
  // using single-use ephemeral tokens from POST /api/live/token.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog live-voice-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <div class="share-card">
      <div class="share-head"><h2></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <p class="share-note"></p>
      <p class="share-status live-voice-status" role="status"></p>
      <div class="live-voice-transcript" aria-live="polite"></div>
      <div class="share-actions">
        <button type="button" class="live-voice-stop" hidden></button>
        <button type="button" class="live-voice-start primary"></button>
      </div>
    </div>`;
  document.body.appendChild(dialog);

  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("🎙️ Гласов разговор на живо");
  $(".share-note").textContent = text(
    "Говори директно с аватара си на български в реално време (Gemini Live). За най-добър звук без ехо ползвай слушалки.",
  );
  $(".live-voice-start").textContent = text("Започни разговор");
  $(".live-voice-stop").textContent = text("Спри разговора");

  let ws = null;
  let micStream = null;
  let audioCtx = null;
  let processor = null;
  let nextPlayTime = 0;

  const setStatus = (msg) => ($(".live-voice-status").textContent = msg || "");

  const floatTo16BitPcm = (float32) => {
    const buffer = new ArrayBuffer(float32.length * 2);
    const view = new DataView(buffer);
    for (let i = 0; i < float32.length; i += 1) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Uint8Array(buffer);
  };

  const toBase64 = (bytes) => {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  };

  const playPcm24k = (base64) => {
    if (!audioCtx) return;
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    const view = new DataView(bytes.buffer);
    const samples = bytes.length / 2;
    const audioBuffer = audioCtx.createBuffer(1, samples, 24000);
    const channel = audioBuffer.getChannelData(0);
    for (let i = 0; i < samples; i += 1) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }
    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioCtx.destination);
    const startAt = Math.max(audioCtx.currentTime, nextPlayTime);
    source.start(startAt);
    nextPlayTime = startAt + audioBuffer.duration;
  };

  const stop = (note = "") => {
    try {
      ws?.close();
    } catch {}
    ws = null;
    try {
      processor?.disconnect();
    } catch {}
    processor = null;
    try {
      micStream?.getTracks()?.forEach((t) => t.stop());
    } catch {}
    micStream = null;
    try {
      audioCtx?.close();
    } catch {}
    audioCtx = null;
    nextPlayTime = 0;
    $(".live-voice-start").hidden = false;
    $(".live-voice-stop").hidden = true;
    if (note) setStatus(note);
  };

  const start = async () => {
    setStatus(text("Свързване с аватара…"));
    $(".live-voice-start").hidden = true;
    $(".live-voice-stop").hidden = false;
    $(".live-voice-transcript").textContent = "";

    try {
      const res = await fetch("/api/live/token", {
        method: "POST",
        credentials: "same-origin",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.token || !data?.wsUrl) {
        throw new Error(data.error || text("Гласовият разговор временно не е достъпен."));
      }

      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextCtor({ sampleRate: 16000 });
      const source = audioCtx.createMediaStreamSource(micStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      let setupReady = false;
      ws = new WebSocket(`${data.wsUrl}?access_token=${encodeURIComponent(data.token)}`);
      ws.onopen = () => {
        setStatus(text("Инициализиране на гласовия канал…"));
        ws.send(JSON.stringify({ setup: { model: data.model } }));
      };

      const startMicStreaming = () => {
        if (setupReady) return;
        setupReady = true;
        setStatus(text("🎙️ Слушам те — говори свободно…"));
        processor.onaudioprocess = (event) => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          const pcm = floatTo16BitPcm(event.inputBuffer.getChannelData(0));
          ws.send(
            JSON.stringify({
              realtimeInput: {
                audio: {
                  mimeType: "audio/pcm;rate=16000",
                  data: toBase64(pcm),
                },
              },
            }),
          );
        };
        source.connect(processor);
        processor.connect(audioCtx.destination);
      };

      ws.onmessage = async (event) => {
        const rawText = typeof event.data === "string" ? event.data : await event.data.text();
        let msg;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return;
        }
        if (msg?.setupComplete) {
          startMicStreaming();
          return;
        }
        const parts = msg?.serverContent?.modelTurn?.parts || [];
        for (const part of parts) {
          if (part?.inlineData?.data && String(part.inlineData.mimeType || "").startsWith("audio/pcm")) {
            playPcm24k(part.inlineData.data);
          }
        }
        const transcript = msg?.serverContent?.outputTranscription?.text;
        if (transcript) {
          $(".live-voice-transcript").textContent += transcript;
        }
        if (msg?.serverContent?.interrupted) {
          nextPlayTime = audioCtx ? audioCtx.currentTime : 0;
        }
      };

      ws.onerror = () => stop(text("Връзката прекъсна. Опитай отново."));
      ws.onclose = (event) => {
        const detail = event?.code && event.code !== 1000 ? ` (${event.code})` : "";
        stop(`${text("Разговорът приключи.")}${detail}`);
      };
    } catch (error) {
      const name = String(error?.name || "");
      const msg = String(error?.message || "");
      const friendly =
        name === "NotFoundError" || /requested device not found/iu.test(msg)
          ? text("Не е открит микрофон. Включи микрофон/слушалки или пробвай от телефона.")
          : name === "NotAllowedError" || name === "PermissionDeniedError"
            ? text("Достъпът до микрофона е отказан. Разреши микрофона в браузъра и опитай пак.")
            : msg || text("Не можа да се стартира микрофонът.");
      stop(friendly);
    }
  };

  $(".live-voice-start").addEventListener("click", () => void start());
  $(".live-voice-stop").addEventListener("click", () => stop(text("Разговорът е спрян.")));
  const close = () => {
    stop();
    dialog.hidden = true;
  };
  $(".share-close").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  document.addEventListener("novarium:live-voice", () => {
    dialog.hidden = false;
    setStatus("");
  });

  // Add a clean "Гласов разговор" button in the top-right profile menu.
  const mountButton = () => {
    const rail = document.getElementById("rightRail");
    if (!rail || rail.querySelector("#liveVoiceMenuBtn")) return;
    const btn = document.createElement("button");
    btn.id = "liveVoiceMenuBtn";
    btn.type = "button";
    btn.className = "nv-rail-link";
    btn.innerHTML = `<i class="fa-solid fa-microphone-lines" aria-hidden="true"></i><span>${text("Гласов разговор (Live)")}</span>`;
    btn.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("novarium:live-voice"));
    });
    const installBtn = rail.querySelector("#installPwaBtn");
    const logoutBtn = rail.querySelector(".nv-rail-logout, [data-rail-for='sidebarLogoutBtn']");
    if (installBtn) rail.insertBefore(btn, installBtn);
    else if (logoutBtn) rail.insertBefore(btn, logoutBtn);
    else rail.appendChild(btn);
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountButton);
  } else {
    mountButton();
  }
})();
