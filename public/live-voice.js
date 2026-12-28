(() => {
  // Real-time bidirectional voice conversation with the avatar via Gemini 3.8 Live
  // using single-use ephemeral tokens from POST /api/live/token.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog live-voice-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "novariumVoiceMenuTitle");
  dialog.innerHTML = `
    <div class="share-card">
      <div class="share-head"><h2 id="novariumVoiceMenuTitle"></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <section class="plain-dictation" aria-label="${text("Гласово въвеждане")}">
        <h3>${text("Гласово въвеждане")}</h3>
        <p class="share-note plain-dictation-note"></p>
        <p class="share-status plain-dictation-status" role="status"></p>
        <div class="share-actions">
          <button type="button" class="plain-dictation-browser" hidden></button>
          <button type="button" class="plain-dictation-server" hidden></button>
          <button type="button" class="plain-dictation-stop primary" hidden></button>
          <button type="button" class="plain-dictation-cancel" hidden>${text("Откажи")}</button>
        </div>
      </section>
      <h3>${text("Гласов разговор на живо")}</h3>
      <div class="live-voice-orb-wrap" style="display:flex;justify-content:center;padding:10px 0;">
        <div class="live-voice-orb" aria-hidden="true" style="width:76px;height:76px;border-radius:50%;background:radial-gradient(circle at 35% 35%, #00f0ff, #7b5cff 65%, #11123a);box-shadow:0 0 24px rgba(0,240,255,0.45);transition:transform 0.25s ease, box-shadow 0.25s ease;"></div>
      </div>
      <p class="share-note live-voice-note"></p>
      <p class="share-status live-voice-status" role="status"></p>
      <div class="live-voice-transcript" aria-live="polite"></div>
      <div class="share-actions">
        <button type="button" class="live-voice-stop" hidden></button>
        <button type="button" class="live-voice-start primary"></button>
      </div>
    </div>`;
  document.body.appendChild(dialog);

  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("Глас с аватара");
  $(".live-voice-note").textContent = text(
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
  const clearLiveTranscript = () => ($(".live-voice-transcript").textContent = "");

  // Plain dictation is a separate, explicit action within this same menu.
  // It only fills the existing composer; it never sends a chat message or
  // opens a Live token. A recording starts locally and is submitted only
  // when the person explicitly presses the priced recognition button.
  let plain = null, liveBusy = false, liveRun = null, returnFocus = null;
  const MAX_PLAIN_MS = 90_000, MAX_PLAIN_BYTES = 4 * 1024 * 1024;
  const plainStatus = value => $(".plain-dictation-status").textContent = value || "";
  const voiceOptions = () => globalThis.SynchronChat?.voiceOptions?.() || {};
  const currentChat = () => globalThis.SynchronChat?.sessionId?.();
  const VOICE_BINDING_KEY="novariumActiveVoiceBinding:v1";
  const validBinding=value=>typeof value==="string"&&/^[a-f0-9]{64}$/u.test(value);
  function bindingCurrent(binding) {
    if(!validBinding(binding)||voiceOptions().binding!==binding)return false;
    try{return localStorage.getItem(VOICE_BINDING_KEY)===binding;}catch{return true;} // server submit guard remains authoritative
  }
  async function checkSessionBinding(run) {
    const response=await fetch("/api/auth/session",{cache:"no-store",credentials:"same-origin",signal:run.abort.signal});
    const session=await response.json().catch(()=>null);
    return response.ok&&session?.authenticated===true&&session.user?.voiceBinding===run.binding&&bindingCurrent(run.binding);
  }
  function active(s) {
    const current=plain===s&&!s.cancelled&&!dialog.hidden&&dialog.getClientRects().length>0&&voiceOptions().authenticated&&bindingCurrent(s.binding)&&currentChat()===s.chatId;
    if(!current&&plain===s&&!s.cancelled)endPlain(s,text("Разговорът е променен. Диктовката е отменена."));
    return current;
  }
  function refreshPlain() {
    const options = voiceOptions(), busy = Boolean(plain) || liveBusy || globalThis.SynchronChat?.busy?.();
    const browser = $(".plain-dictation-browser"), server = $(".plain-dictation-server");
    browser.hidden = !options.browser;
    server.hidden = !options.server;
    browser.disabled = server.disabled = Boolean(busy || !options.authenticated || !bindingCurrent(options.binding));
    browser.textContent = text("Диктовка в браузъра · 0 единици на сайта");
    server.textContent = text(options.member ? "Започни сървърен запис · 1 единица при разпознаване" : "Започни сървърен запис");
    $(".plain-dictation-stop").hidden = !plain || !["recording","listening"].includes(plain.phase);
    $(".plain-dictation-stop").textContent = text(plain?.mode === "server" && options.member
      ? "Спри и разпознай · 1 единица" : plain?.mode === "server" ? "Спри и разпознай" : "Спри диктовката");
    $(".plain-dictation-cancel").hidden = !plain;
    $(".live-voice-start").disabled = Boolean(plain||!bindingCurrent(options.binding));
    $(".plain-dictation-note").textContent = text(!bindingCurrent(options.binding)
      ? "Обнови профила, за да започнеш диктовка."
      : !options.browser&&!options.server ? "Този браузър не поддържа диктовка."
      : "Диктовката добавя текст за преглед в чата, без да изпраща съобщение. Сървърният запис се изпраща само при „Спри и разпознай“.")+
      (bindingCurrent(options.binding)&&options.browser&&options.preferred==="server"?" "+text("На това устройство браузърната диктовка може да не поддържа избрания език. Можеш да опиташ и двата режима."):"");
  }
  function releasePlain(s) {
    clearTimeout(s.timer);
    try { s.stream?.getTracks()?.forEach(track => track.stop()); } catch {}
    try { if(s.recorder?.state==="recording")s.recorder.stop(); } catch {}
    try { s.recognition?.abort(); } catch {}
  }
  function endPlain(s, note) {
    if (plain !== s) return;
    plain = null;
    s.cancelled = true;
    s.abort.abort();
    releasePlain(s);
    plainStatus(note);
    refreshPlain();
  }
  function cancelPlain(note = text("Диктовката е отменена.")) {
    if (!plain) return;
    const s = plain;
    endPlain(s, s.submitted ? text("Диктовката е прекъсната. Вече изпратен запис може да бъде обработен.") : note);
  }
  function insertPlain(s, value) {
    if (!active(s)) return;
    const transcript = typeof value === "string" ? value.trim() : "";
    if (!transcript) return endPlain(s, text("Не получих текст от записа."));
    const input = document.getElementById("chatInput");
    if (!input || globalThis.SynchronChat?.busy?.()) return endPlain(s, text("Разговорът е зает или променен. Диктовката не е добавена."));
    input.value = [input.value.trim(), transcript].filter(Boolean).join(" ");
    input.dispatchEvent(new Event("input", { bubbles:true }));
    endPlain(s, "");
    clearLiveTranscript();
    dialog.hidden = true;
    returnFocus=null;
    input.focus({ preventScroll:true });
  }
  function micFailure(error) {
    if (["service-not-allowed","language-not-supported","network"].includes(error?.error))
      return text("Браузърната диктовка не е достъпна. Можеш изрично да избереш сървърен запис, ако е наличен.");
    if (["NotAllowedError","PermissionDeniedError","not-allowed"].includes(error?.name || error?.error))
      return text("Достъпът до микрофона е отказан. Разреши микрофона в браузъра и опитай пак.");
    return text("Диктовката не можа да стартира. Провери микрофона и опитай отново.");
  }
  async function submitPlain(s, blob) {
    if (!active(s) || !s.approved) return;
    if (blob.size < 200 || blob.size > MAX_PLAIN_BYTES || !blob.type)
      return endPlain(s, text("Записът е празен, прекалено голям или с неподдържан формат."));
    try {
      const audio = await new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      if (!active(s)) return;
      s.submitted = true;
      plainStatus(text("Разпознаване… Изпратеният запис може да бъде обработен и при прекъсване."));
      const response = await fetch("/api/voice/transcribe", {
        method:"POST", credentials:"same-origin", signal:s.abort.signal,
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({audio,mimeType:blob.type,language:globalThis.SynchronChat?.language?.()||"bg",voiceClient:"plain-dictation-v1",expectedVoiceBinding:s.binding}),
      });
      const result = await response.json().catch(()=>null);
      if (!active(s)) return;
      if (!response.ok || !result || result.provider !== "vertex-gemini" || typeof result.text !== "string")
        return endPlain(s, typeof result?.error==="string" ? result.error : text("Записът не можа да се разпознае."));
      insertPlain(s,result.text);
    } catch { if(active(s)) endPlain(s,text("Разпознаването не е потвърдено. Опитай отново.")); }
  }
  async function startPlain(mode) {
    const options=voiceOptions();
    if (plain || liveBusy || !options.authenticated || !bindingCurrent(options.binding) || !options[mode] || globalThis.SynchronChat?.busy?.()) return;
    const s={mode,chatId:currentChat(),binding:options.binding,phase:"starting",abort:new AbortController(),cancelled:false,approved:false};
    if (!s.chatId) return;
    plain=s; refreshPlain();plainStatus(text("Подготвям микрофона…"));
    try {
      let verified;
      try{verified=await checkSessionBinding(s);}catch{
        if(active(s))endPlain(s,text("Профилът не можа да се провери. Обнови страницата."));
        return;
      }
      if(!active(s))return;
      if(!verified)return endPlain(s,text("Профилът за диктовката е променен. Обнови страницата."));
      if(mode==="browser"){
        const Recognition=globalThis.SpeechRecognition||globalThis.webkitSpeechRecognition;
        const recognition=new Recognition();s.recognition=recognition;
        recognition.lang=globalThis.NovariumLocale?.browserLocale||"bg-BG";
        recognition.interimResults=false;recognition.continuous=false;
        recognition.onstart=()=>{if(active(s)){s.phase="listening";refreshPlain();plainStatus(text("Говори свободно."));}};
        recognition.onresult=event=>{if(active(s))s.transcript=Array.from(event.results).filter(r=>r.isFinal).map(r=>r[0]?.transcript||"").join(" ");};
        recognition.onerror=event=>{if(active(s))endPlain(s,micFailure(event));};
        recognition.onend=()=>{if(active(s))insertPlain(s,s.transcript||"");};
        recognition.start();
      }else{
        const stream=await navigator.mediaDevices.getUserMedia({audio:true});
        if(!active(s)){stream.getTracks().forEach(track=>track.stop());return;}
        s.stream=stream;
        const mimeType=["audio/webm;codecs=opus","audio/webm","audio/mp4","audio/ogg"].find(type=>globalThis.MediaRecorder?.isTypeSupported?.(type));
        const recorder=new MediaRecorder(stream,mimeType?{mimeType}:undefined);s.recorder=recorder;
        const chunks=[];let total=0;
        recorder.ondataavailable=event=>{
          if(!active(s)||!event.data?.size)return;
          total+=event.data.size;if(total>MAX_PLAIN_BYTES)return endPlain(s,text("Записът е прекалено голям и не е изпратен."));
          chunks.push(event.data);
        };
        recorder.onerror=()=>{if(active(s))endPlain(s,text("Записът прекъсна и не е изпратен."));};
        recorder.onstop=()=>{
          stream.getTracks().forEach(track=>track.stop());
          if(!active(s)||!s.approved)return;
          const blob=new Blob(chunks,{type:recorder.mimeType||mimeType||""});
          void submitPlain(s,blob);
        };
        recorder.start(250);s.phase="recording";refreshPlain();plainStatus(text("Записът е на устройството. Натисни „Спри и разпознай“, за да го изпратиш."));
      }
      s.timer=setTimeout(()=>{if(active(s))endPlain(s,text("Времето за диктовка изтече. Записът не е изпратен."));},MAX_PLAIN_MS);
    }catch(error){if(active(s))endPlain(s,micFailure(error));}
  }
  $(".plain-dictation-browser").addEventListener("click",()=>void startPlain("browser"));
  $(".plain-dictation-server").addEventListener("click",()=>void startPlain("server"));
  $(".plain-dictation-cancel").addEventListener("click",()=>cancelPlain());
  $(".plain-dictation-stop").addEventListener("click",()=>{
    const s=plain;if(!s||!active(s))return;
    if(s.mode==="browser"){clearTimeout(s.timer);try{s.recognition.stop();}catch{endPlain(s,text("Диктовката прекъсна."));}return;}
    if(s.phase!=="recording")return;
    clearTimeout(s.timer);
    s.approved=true;s.phase="processing";refreshPlain();
    try{s.recorder.stop();}catch{endPlain(s,text("Записът прекъсна и не е изпратен."));}
  });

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

  function currentLive(run) {
    const current=liveRun===run&&!run.abort.signal.aborted&&!dialog.hidden&&dialog.getClientRects().length>0&&!plain&&
      voiceOptions().authenticated&&bindingCurrent(run.binding)&&currentChat()===run.chatId;
    if(!current&&liveRun===run){
      stop(text("Разговорът е променен. Гласовият канал е спрян."));
      clearLiveTranscript();
    }
    return current;
  }

  const stop = (note = "") => {
    const run=liveRun;liveRun=null;
    run?.abort.abort();
    const oldSocket=ws;ws=null;
    try {
      if(oldSocket){oldSocket.onopen=oldSocket.onmessage=oldSocket.onerror=oldSocket.onclose=null;oldSocket.close();}
    } catch {}
    try { if(processor){processor.onaudioprocess=null;processor.disconnect();} } catch {}
    processor = null;
    try { micStream?.getTracks()?.forEach(t => t.stop()); } catch {}
    micStream = null;
    try { void audioCtx?.close()?.catch(()=>{}); } catch {}
    audioCtx = null;
    nextPlayTime = 0;
    liveBusy = false;
    refreshPlain();
    $(".live-voice-start").hidden = false;
    $(".live-voice-stop").hidden = true;
    if (note) setStatus(note);
  };

  const start = async () => {
    const options=voiceOptions();
    if(plain||liveBusy||!options.authenticated||!bindingCurrent(options.binding))return;
    const run={chatId:currentChat(),binding:options.binding,abort:new AbortController()};
    if(!run.chatId)return;
    liveRun=run;liveBusy=true;refreshPlain();
    setStatus(text("Свързване с аватара…"));
    $(".live-voice-start").hidden = true;
    $(".live-voice-stop").hidden = false;
    clearLiveTranscript();

    try {
      let verified;
      try{verified=await checkSessionBinding(run);}catch{
        if(currentLive(run))stop(text("Профилът не можа да се провери. Обнови страницата."));
        return;
      }
      if(!currentLive(run))return;
      if(!verified){stop(text("Профилът за диктовката е променен. Обнови страницата."));return;}
      const res = await fetch("/api/live/token", {
        method: "POST",
        credentials: "same-origin",
        signal:run.abort.signal,
      });
      if(!currentLive(run))return;
      const data = await res.json().catch(() => ({}));
      if(!currentLive(run))return;
      if (!res.ok || !data?.token || !data?.wsUrl) {
        throw new Error(data.error || text("Гласовият разговор временно не е достъпен."));
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Browser permission may resolve after Close, a new conversation or
      // another plain dictation. Release only this old stream immediately.
      if(!currentLive(run)){stream.getTracks().forEach(track=>track.stop());return;}
      micStream = stream;
      const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AudioContextCtor({ sampleRate: 16000 });
      const source = audioCtx.createMediaStreamSource(micStream);
      processor = audioCtx.createScriptProcessor(4096, 1, 1);

      let setupReady = false;
      const socket = new WebSocket(`${data.wsUrl}?access_token=${encodeURIComponent(data.token)}`);
      ws=socket;
      const currentSocket=()=>currentLive(run)&&ws===socket;
      socket.onopen = () => {
        if(!currentSocket())return;
        setStatus(text("Инициализиране на гласовия канал…"));
        socket.send(JSON.stringify({ setup: { model: data.model } }));
      };

      const startMicStreaming = () => {
        if (setupReady || !currentSocket()) return;
        setupReady = true;
        setStatus(text("🎙️ Слушам те — говори свободно…"));
        processor.onaudioprocess = (event) => {
          if (!currentSocket() || socket.readyState !== WebSocket.OPEN) return;
          const pcm = floatTo16BitPcm(event.inputBuffer.getChannelData(0));
          socket.send(JSON.stringify({
            realtimeInput: {
              audio: { mimeType: "audio/pcm;rate=16000", data: toBase64(pcm) },
            },
          }));
        };
        source.connect(processor);
        processor.connect(audioCtx.destination);
      };

      socket.onmessage = async (event) => {
        if(!currentSocket())return;
        const rawText = typeof event.data === "string" ? event.data : await event.data.text();
        if(!currentSocket())return;
        let msg;
        try { msg = JSON.parse(rawText); } catch { return; }
        if (msg?.setupComplete) { startMicStreaming(); return; }
        const parts = msg?.serverContent?.modelTurn?.parts || [];
        for (const part of parts) {
          if (part?.inlineData?.data && String(part.inlineData.mimeType || "").startsWith("audio/pcm"))
            playPcm24k(part.inlineData.data);
        }
        const transcript = msg?.serverContent?.outputTranscription?.text;
        if (transcript) $(".live-voice-transcript").textContent += transcript;
        if (msg?.serverContent?.interrupted) nextPlayTime = audioCtx ? audioCtx.currentTime : 0;
      };

      socket.onerror = () => {if(currentSocket())stop(text("Връзката прекъсна. Опитай отново."));};
      socket.onclose = (event) => {
        if(!currentSocket())return;
        const detail = event?.code && event.code !== 1000 ? ` (${event.code})` : "";
        stop(`${text("Разговорът приключи.")}${detail}`);
      };
    } catch (error) {
      if(!currentLive(run))return;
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
  const focusables = () => Array.from(dialog.querySelectorAll("button:not([disabled]):not([hidden]),a[href],input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])"))
    .filter(node=>node.getClientRects().length>0);
  const close = ({ restoreFocus = true } = {}) => {
    const wasOpen=!dialog.hidden;
    cancelPlain();
    stop();
    clearLiveTranscript();
    dialog.hidden = true;
    if(wasOpen&&restoreFocus){
      const target=returnFocus?.isConnected&&returnFocus.matches("button,a[href],input,textarea,[tabindex]")&&returnFocus.getClientRects().length?returnFocus:document.getElementById("liveVoiceMenuBtn");
      target?.focus({preventScroll:true});
    }
    returnFocus=null;
  };
  $(".share-close").addEventListener("click",()=>close());
  dialog.addEventListener("click",event=>{if(event.target===dialog)close();});
  document.addEventListener("keydown",event=>{
    if(dialog.hidden)return;
    if(event.key==="Escape"){event.preventDefault();event.stopPropagation();close();return;}
    if(event.key!=="Tab")return;
    const nodes=focusables();if(!nodes.length){event.preventDefault();return;}
    const first=nodes[0],last=nodes[nodes.length-1],focused=document.activeElement;
    if(event.shiftKey&&(focused===first||!dialog.contains(focused))){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&(focused===last||!dialog.contains(focused))){event.preventDefault();first.focus();}
  });
  document.addEventListener("focusin",event=>{
    if(!dialog.hidden&&!dialog.contains(event.target)&&dialog.getClientRects().length>0)
      focusables()[0]?.focus({preventScroll:true});
  });
  document.addEventListener("novarium:live-voice",()=>{
    if(!dialog.hidden)return;
    returnFocus=document.activeElement;
    clearLiveTranscript();
    dialog.hidden=false;
    setStatus("");plainStatus("");refreshPlain();
    const preferred=voiceOptions().preferred==="server"?$(".plain-dictation-server"):$(".plain-dictation-browser");
    const first=[preferred,$(".plain-dictation-browser"),$(".plain-dictation-server"),$(".live-voice-start")].find(node=>!node.hidden&&!node.disabled&&node.getClientRects().length);
    (first||$(".share-close")).focus({preventScroll:true});
  });
  // Every actual conversation change immediately cancels capture, not just
  // when recognition or a provider response eventually returns.
  const abandonVoice=()=>close({restoreFocus:false});
  document.addEventListener("novarium:conversation-session-changed",abandonVoice);
  globalThis.addEventListener("storage",event=>{
    if(event.key===VOICE_BINDING_KEY&&event.newValue!==voiceOptions().binding)abandonVoice();
  });
  document.addEventListener("novarium:signed-in",abandonVoice);
  globalThis.addEventListener("pagehide",abandonVoice);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)abandonVoice();});
  for(const id of ["sidebarLogoutBtn","logoutBtn"])
    document.getElementById(id)?.addEventListener("click",abandonVoice,{capture:true});
  const visibilityObserver=new MutationObserver(()=>{
    if((plain||liveRun)&&(dialog.hidden||dialog.getClientRects().length===0||document.getElementById("appShell")?.hidden))abandonVoice();
  });
  visibilityObserver.observe(dialog,{attributes:true,attributeFilter:["hidden"]});
  const shell=document.getElementById("appShell");
  if(shell)visibilityObserver.observe(shell,{attributes:true,attributeFilter:["hidden"]});
  const workspace=document.getElementById("workspacePanel");
  if(workspace)visibilityObserver.observe(workspace,{attributes:true,attributeFilter:["hidden"]});

  // The only visible microphone sits in the composer, beside the chat controls.
  const mountButton = () => {
    const button = document.getElementById("liveVoiceMenuBtn");
    button?.addEventListener("click", () => {
      document.dispatchEvent(new CustomEvent("novarium:live-voice"));
    });
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountButton);
  } else {
    mountButton();
  }
})();
