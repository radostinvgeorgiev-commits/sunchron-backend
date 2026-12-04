(() => {
  // "Дневна викторина за Звезди": 3 quick daily trivia questions for closed-loop Stars.
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;

  const dialog = document.createElement("div");
  dialog.className = "share-dialog quiz-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <div class="share-card" style="max-height:88dvh;overflow-y:auto;">
      <div class="share-head"><h2></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <p class="share-note quiz-stats"></p>
      <form class="community-form quiz-form"></form>
      <p class="share-status" role="status"></p>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("🎮 Дневна викторина за Звезди");
  const status = (msg) => ($(".share-status").textContent = msg || "");
  const close = () => (dialog.hidden = true);

  const renderQuiz = (data) => {
    $(".quiz-stats").textContent = `${text("Спечелени Звезди от викторини:")} ⭐ ${data.totalQuizStars || 0} · ${text("Серия:")} ${data.streakDays || 0} ${text("дни")}`;
    const form = $(".quiz-form");
    if (data.playedToday) {
      form.replaceChildren();
      status(text("✓ Вече изигра днешната викторина! Върни се утре за нови 3 въпроса и бонус Звезди."));
      return;
    }
    const nodes = (data.questions || []).map((q, idx) => {
      const box = document.createElement("fieldset");
      box.className = "avatar-upgrades";
      const legend = document.createElement("legend");
      legend.style.fontWeight = "700";
      legend.textContent = `${idx + 1}. ${q.question}`;
      box.appendChild(legend);
      (q.options || []).forEach((opt, optIdx) => {
        const label = document.createElement("label");
        label.className = "quiz-option-row";
        label.style.cssText = "display:flex;align-items:center;gap:8px;padding:4px 0;cursor:pointer;text-align:left;";
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = q.id;
        radio.value = String(optIdx);
        radio.required = true;
        radio.style.cssText = "width:auto;min-width:16px;height:16px;margin:0;flex:0 0 auto;";
        const span = document.createElement("span");
        span.textContent = opt;
        label.append(radio, span);
        box.appendChild(label);
      });
      return box;
    });
    const submitBtn = document.createElement("button");
    submitBtn.type = "submit";
    submitBtn.className = "primary";
    submitBtn.textContent = text("Провери отговорите");
    nodes.push(submitBtn);
    form.replaceChildren(...nodes);
  };

  $(".quiz-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const answers = {};
    for (const input of form.querySelectorAll('input[type="radio"]:checked')) {
      answers[input.name] = Number(input.value);
    }
    status(text("Проверка…"));
    try {
      const res = await fetch("/api/quiz/submit", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || text("Нещо се обърка."));
      const shareQuizBtn = document.createElement("button");
      shareQuizBtn.type = "button";
      shareQuizBtn.className = "primary";
      shareQuizBtn.textContent = `🤝 ${text("Сподели резултата в Общност")}`;
      shareQuizBtn.addEventListener("click", async () => {
        shareQuizBtn.disabled = true;
        const body = `🎮 ${text("Дневна викторина в NovariumAI:")} ${data.correctCount}/${data.totalQuestions} · +⭐ ${data.earnedStars} ${text("Звезди")} (${text("Общо:")} ⭐ ${data.totalQuizStars})`;
        try {
          const postRes = await fetch("/api/community", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category: "good", body }),
          });
          if (!postRes.ok) throw new Error();
          shareQuizBtn.textContent = `✓ ${text("Споделено в Общност!")}`;
        } catch {
          shareQuizBtn.disabled = false;
        }
      });
      form.replaceChildren(shareQuizBtn);
      $(".quiz-stats").textContent = `${text("Резултат:")} ${data.correctCount}/${data.totalQuestions} · +⭐ ${data.earnedStars} ${text("Звезди")} (${text("Общо:")} ⭐ ${data.totalQuizStars})`;
      status(
        (data.review || [])
          .map((r, i) => `${i + 1}. ${r.isCorrect ? "✓" : "✕"} ${r.fact}`)
          .join(" | "),
      );
    } catch (error) {
      status(error.message);
    }
  });

  $(".share-close").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  document.addEventListener("novarium:daily-quiz", async () => {
    dialog.hidden = false;
    status(text("Зареждане…"));
    try {
      const res = await fetch("/api/quiz/today", { credentials: "same-origin" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || text("Викторината не се зареди."));
      status("");
      renderQuiz(data);
    } catch (error) {
      status(error.message);
    }
  });
})();
