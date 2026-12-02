(() => {
  // "Моят аватар": the person tells their avatar who they are, how they speak,
  // their goals, habits and limits, upgrades their avatar with a primary
  // role/profession plus up to 4 additional specialist modules/interests, and
  // tracks their avatar level, closed-loop Stars ("Звезди"), missions, and
  // chosen social cause ("Игра за добро").
  const text = (value) => globalThis.NovariumLocale?.text?.(value) ?? value;
  const HINTS = {
    about: "Например: казвам се Мария, счетоводител съм, живея в Пловдив, имам две деца.",
    style: "Например: кратко и директно, без сложни думи, с малко хумор.",
    goals: "Например: да отворя собствена кантора до края на годината; да спортувам три пъти седмично.",
    habits: "Например: ставам в 6:30, най-добре работя сутрин, в неделя не работя.",
    limits: "Например: не изпращай нищо от мое име без да питаш; не ми предлагай кредити.",
    wellnessNotes:
      "Например: лягам в 23:00, пия магнезий вечер, напомняй ми за профилактичен преглед през октомври.",
  };

  const dialog = document.createElement("div");
  dialog.className = "share-dialog avatar-dialog";
  dialog.hidden = true;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.innerHTML = `
    <div class="share-card">
      <div class="share-head"><h2></h2><button type="button" class="share-close" aria-label="${text("Затвори")}">✕</button></div>
      <p class="share-note"></p>
      <form class="avatar-form"></form>
      <p class="share-status" role="status"></p>
      <div class="share-actions">
        <button type="button" class="avatar-visitor-link"></button>
        <button type="button" class="avatar-clear"></button>
        <button type="button" class="avatar-save primary"></button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("Моят аватар");
  $(".share-note").textContent = text(
    "Сглоби и настрой своя личен аватар: избери основна роля, добави модули по твоите интереси и избери кауза. Виждаш го само ти и можеш да го промениш или изтриеш по всяко време.",
  );
  $(".avatar-save").textContent = text("Запази");
  $(".avatar-clear").textContent = text("Изтрий всичко");
  $(".avatar-visitor-link").textContent = text("Настрой линка за посетители");
  const status = (message) => ($(".share-status").textContent = message || "");

  let selectedAddedRoles = [];
  let maxAddedRoles = 4;
  let communityCauses = [];

  const call = async (method, body) => {
    const response = await fetch("/api/avatar-profile", {
      method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || text("Нещо се обърка. Опитай отново."));
    return data;
  };

  const loadCauses = async () => {
    try {
      const response = await fetch("/api/causes", { credentials: "same-origin" });
      if (!response.ok) return [];
      const data = await response.json().catch(() => ({}));
      return Array.isArray(data?.causes)
        ? data.causes
            .filter((item) => item?.id && item?.title)
            .map((item) => ({ id: String(item.id), title: String(item.title) }))
        : [];
    } catch {
      return [];
    }
  };

  const render = ({
    profile = {},
    fields = [],
    roles = [],
    limits = {},
    game = null,
    defaultCauses = [],
  }) => {
    maxAddedRoles = Number(limits?.maxAddedRoles) || 4;
    selectedAddedRoles = Array.isArray(profile.addedRoles) ? [...profile.addedRoles] : [];

    const nodes = [];

    if (game) {
      const gameCard = document.createElement("section");
      gameCard.className = "avatar-game-card";

      const head = document.createElement("div");
      head.className = "avatar-game-head";
      const levelBadge = document.createElement("strong");
      levelBadge.className = "avatar-level-badge";
      levelBadge.textContent = `${text("Ниво")} ${game.level} · ${text(game.levelTitle)}`;
      const starsBadge = document.createElement("span");
      starsBadge.className = "avatar-stars-badge";
      starsBadge.textContent = `⭐ ${game.stars} ${text("Звезди")}`;
      head.append(levelBadge, starsBadge);

      const track = document.createElement("div");
      track.className = "avatar-progress-track";
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      track.setAttribute("aria-valuenow", String(game.progressPercent || 0));
      const fill = document.createElement("div");
      fill.className = "avatar-progress-fill";
      fill.style.width = `${game.progressPercent || 0}%`;
      track.appendChild(fill);

      const causeWrap = document.createElement("label");
      causeWrap.className = "avatar-cause-wrap";
      const causeLabel = document.createElement("span");
      causeLabel.textContent = text("Твоята кауза (80% от печалбата отива за каузи с публичен отчет)");
      const causeSelect = document.createElement("select");
      causeSelect.name = "preferredCause";
      causeSelect.className = "avatar-role-select";
      const emptyCause = document.createElement("option");
      emptyCause.value = "";
      emptyCause.textContent = text("Избери кауза, която подкрепяш…");
      causeSelect.appendChild(emptyCause);

      const allCauses = [];
      const seenCauseIds = new Set();
      for (const item of [...communityCauses, ...(Array.isArray(defaultCauses) ? defaultCauses : [])]) {
        if (!item?.id || seenCauseIds.has(item.id)) continue;
        seenCauseIds.add(item.id);
        allCauses.push(item);
      }
      if (profile.preferredCauseId && !seenCauseIds.has(profile.preferredCauseId)) {
        allCauses.unshift({
          id: profile.preferredCauseId,
          title: profile.preferredCauseTitle || profile.preferredCauseId,
        });
      }
      for (const item of allCauses) {
        const opt = document.createElement("option");
        opt.value = item.id;
        opt.dataset.title = item.title;
        opt.textContent = text(item.title);
        causeSelect.appendChild(opt);
      }
      causeSelect.value = profile.preferredCauseId || "";
      causeWrap.append(causeLabel, causeSelect);

      const impactLine = document.createElement("p");
      impactLine.className = "avatar-cause-impact";
      const syncImpact = () => {
        const opt = causeSelect.selectedOptions[0];
        const chosenTitle = opt && opt.value ? opt.textContent : "";
        impactLine.textContent = chosenTitle
          ? `${text("Твоят принос подкрепя:")} ${chosenTitle} · ⭐ ${game.stars} ${text("Звезди")}`
          : text("Избери кауза, за да получиш +30 ⭐ бонус Звезди и личен брояч на приноса.");
      };
      causeSelect.addEventListener("change", syncImpact);
      syncImpact();

      const missionsDetails = document.createElement("details");
      missionsDetails.className = "avatar-missions";
      const summary = document.createElement("summary");
      summary.textContent = `${text("Мисии за бонус Звезди")} (${game.completedCount} / ${game.totalMissions})`;
      const list = document.createElement("ul");
      for (const mission of game.missions || []) {
        const li = document.createElement("li");
        li.className = mission.done ? "is-done" : "";
        const mark = document.createElement("span");
        mark.textContent = mission.done ? "✓" : "○";
        const title = document.createElement("span");
        title.textContent = text(mission.title);
        const reward = document.createElement("strong");
        reward.textContent = `+${mission.stars} ⭐`;
        li.append(mark, title, reward);
        list.appendChild(li);
      }
      missionsDetails.append(summary, list);

      const quizBtn = document.createElement("button");
      quizBtn.type = "button";
      quizBtn.className = "avatar-role-chip is-active";
      quizBtn.textContent = `🎮 ${text("Дневна викторина (+Звезди)")}`;
      quizBtn.addEventListener("click", () => {
        document.dispatchEvent(new CustomEvent("novarium:daily-quiz"));
      });

      const shareBtn = document.createElement("button");
      shareBtn.type = "button";
      shareBtn.className = "avatar-role-chip";
      shareBtn.textContent = `🤝 ${text("Сподели в Общност")}`;
      shareBtn.addEventListener("click", async () => {
        shareBtn.disabled = true;
        const opt = causeSelect.selectedOptions[0];
        const causeNote = opt && opt.value ? ` · ${text("Кауза:")} ${opt.textContent}` : "";
        const body = `${text("Достигнах ниво")} ${game.level?.name || 1} ⭐ ${game.stars} ${text("Звезди")} ${text("в NovariumAI — Игра за добро!")}${causeNote}`;
        try {
          const res = await fetch("/api/community", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category: "good", body }),
          });
          if (!res.ok) throw new Error();
          shareBtn.textContent = `✓ ${text("Споделено в Общност!")}`;
        } catch {
          shareBtn.disabled = false;
          shareBtn.textContent = `🤝 ${text("Сподели в Общност")}`;
        }
      });

      const actionRow = document.createElement("div");
      actionRow.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:6px;";
      actionRow.append(quizBtn, shareBtn);

      const closedLoopNote = document.createElement("small");
      closedLoopNote.className = "avatar-stars-note";
      closedLoopNote.textContent = text(
        "Звездите са затворени вътрешни точки за игра и напредък — не се прехвърлят и нямат парична стойност.",
      );

      gameCard.append(head, track, causeWrap, impactLine, missionsDetails, actionRow, closedLoopNote);
      nodes.push(gameCard);
    }

    if (Array.isArray(roles) && roles.length) {
      const upgrades = document.createElement("section");
      upgrades.className = "avatar-upgrades";

      const baseWrap = document.createElement("label");
      const baseTitle = document.createElement("span");
      baseTitle.textContent = text("Основна роля / професия на аватара");
      const baseSelect = document.createElement("select");
      baseSelect.name = "baseRole";
      baseSelect.className = "avatar-role-select";
      const universalOpt = document.createElement("option");
      universalOpt.value = "";
      universalOpt.textContent = text("Универсален аватар (без фиксирана роля)");
      baseSelect.appendChild(universalOpt);
      for (const role of roles) {
        const opt = document.createElement("option");
        opt.value = role.id;
        opt.textContent = text(role.label);
        baseSelect.appendChild(opt);
      }
      baseSelect.value = profile.baseRole || "";
      baseWrap.append(baseTitle, baseSelect);

      const modulesHead = document.createElement("div");
      modulesHead.className = "avatar-modules-head";
      const modulesLabel = document.createElement("span");
      modulesLabel.textContent = text("Добавени модули и интереси");
      const modulesCount = document.createElement("small");
      modulesCount.className = "avatar-modules-count";
      modulesHead.append(modulesLabel, modulesCount);

      const chipGrid = document.createElement("div");
      chipGrid.className = "avatar-role-chips";

      const syncChips = () => {
        const currentBase = baseSelect.value;
        selectedAddedRoles = selectedAddedRoles.filter((id) => id !== currentBase);
        modulesCount.textContent = `${selectedAddedRoles.length} / ${maxAddedRoles}`;
        for (const btn of chipGrid.querySelectorAll("button.avatar-role-chip")) {
          const id = btn.dataset.roleId;
          const active = selectedAddedRoles.includes(id);
          const isBase = id === currentBase;
          const atLimit = !active && selectedAddedRoles.length >= maxAddedRoles;
          btn.classList.toggle("is-active", active);
          btn.setAttribute("aria-pressed", String(active));
          btn.disabled = isBase || atLimit;
        }
      };

      for (const role of roles) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "avatar-role-chip";
        btn.dataset.roleId = role.id;
        btn.title = text(role.hint || role.label);
        btn.textContent = text(role.label);
        btn.addEventListener("click", () => {
          if (selectedAddedRoles.includes(role.id)) {
            selectedAddedRoles = selectedAddedRoles.filter((id) => id !== role.id);
          } else if (selectedAddedRoles.length < maxAddedRoles && baseSelect.value !== role.id) {
            selectedAddedRoles.push(role.id);
          }
          syncChips();
        });
        chipGrid.appendChild(btn);
      }

      baseSelect.addEventListener("change", syncChips);
      syncChips();
      upgrades.append(baseWrap, modulesHead, chipGrid);
      nodes.push(upgrades);
    }

    for (const { id, label, max } of fields) {
      const wrap = document.createElement("label");
      const title = document.createElement("span");
      title.textContent = text(label);
      const area = document.createElement("textarea");
      area.name = id;
      area.rows = 3;
      area.maxLength = max;
      area.placeholder = text(HINTS[id] || "");
      area.value = profile[id] || "";
      wrap.append(title, area);
      nodes.push(wrap);
    }

    // Optional opt-in routine & wellness section (GDPR Art. 9 explicit consent).
    const wellnessBox = document.createElement("div");
    wellnessBox.className = "avatar-wellness";
    const consentLabel = document.createElement("label");
    consentLabel.className = "avatar-consent-row";
    const consentCheck = document.createElement("input");
    consentCheck.type = "checkbox";
    consentCheck.name = "wellnessConsent";
    consentCheck.checked = profile.wellnessConsent === true;
    const consentText = document.createElement("span");
    consentText.textContent = text(
      "Режим и здраве (по желание): съгласен съм аватарът да помни бележки за съня, храненето и режима ми — само за организация и напомняния, не за медицинска диагноза.",
    );
    consentLabel.append(consentCheck, consentText);

    const wellnessArea = document.createElement("textarea");
    wellnessArea.name = "wellnessNotes";
    wellnessArea.rows = 2;
    wellnessArea.maxLength = Number(limits?.wellnessMax) || 1000;
    wellnessArea.placeholder = text(HINTS.wellnessNotes);
    wellnessArea.value = profile.wellnessConsent ? profile.wellnessNotes || "" : "";
    wellnessArea.hidden = !consentCheck.checked;

    consentCheck.addEventListener("change", () => {
      wellnessArea.hidden = !consentCheck.checked;
      if (!consentCheck.checked) wellnessArea.value = "";
    });
    wellnessBox.append(consentLabel, wellnessArea);
    nodes.push(wellnessBox);

    $(".avatar-form").replaceChildren(...nodes);
  };

  const values = () => {
    const out = Object.fromEntries(
      [...dialog.querySelectorAll(".avatar-form textarea")]
        .filter((area) => area.name !== "wellnessNotes")
        .map((area) => [area.name, area.value]),
    );
    const baseSelect = dialog.querySelector('select[name="baseRole"]');
    const causeSelect = dialog.querySelector('select[name="preferredCause"]');
    const consentCheck = dialog.querySelector('input[name="wellnessConsent"]');
    const wellnessArea = dialog.querySelector('textarea[name="wellnessNotes"]');
    const chosenCauseOpt = causeSelect?.selectedOptions?.[0];
    out.baseRole = baseSelect ? baseSelect.value : "";
    out.addedRoles = [...selectedAddedRoles];
    out.preferredCauseId = causeSelect ? causeSelect.value : "";
    out.preferredCauseTitle =
      chosenCauseOpt && chosenCauseOpt.value ? chosenCauseOpt.dataset.title || chosenCauseOpt.textContent : "";
    out.wellnessConsent = Boolean(consentCheck?.checked);
    out.wellnessNotes = out.wellnessConsent && wellnessArea ? wellnessArea.value : "";
    return out;
  };

  const save = async (profile, done) => {
    status(text("Записване…"));
    try {
      render(await call("PUT", { profile }));
      status(done);
    } catch (error) {
      status(error.message);
    }
  };

  $(".avatar-save").addEventListener("click", () =>
    save(values(), text("Записано. Аватарът и Звездите ти са обновени.")),
  );
  $(".avatar-clear").addEventListener("click", () => save({}, text("Профилът е изтрит.")));
  const close = () => (dialog.hidden = true);
  $(".avatar-visitor-link").addEventListener("click", () => {
    close();
    document.dispatchEvent(new CustomEvent("novarium:avatar-link"));
  });
  $(".share-close").addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dialog.hidden) close();
  });
  document.addEventListener("novarium:avatar-profile", async () => {
    dialog.hidden = false;
    status(text("Зареждане…"));
    try {
      const [profileData, causesList] = await Promise.all([call("GET"), loadCauses()]);
      communityCauses = causesList;
      render(profileData);
      status("");
    } catch (error) {
      status(error.message);
    }
  });

  // Continuous Avatar Learning: 1-click "Да, запомни" card under the chat reply.
  document.addEventListener("novarium:avatar-learning", (event) => {
    const bubble = event.detail?.bubble;
    const suggestion = event.detail?.suggestion;
    const turn = bubble?.closest?.(".assistant-turn") || bubble?.parentElement;
    if (!turn || !suggestion?.field || !suggestion?.fact) return;
    if (turn.querySelector(":scope > .avatar-learn-card")) return;

    const card = document.createElement("div");
    card.className = "avatar-learn-card";
    const copy = document.createElement("span");
    copy.className = "avatar-learn-text";
    if (suggestion.requiresApproval) {
      copy.textContent =
        suggestion.proposalStatus === "proposed"
          ? `${text("Предложението е във „Входящи“ и чака твоето одобрение.")} „${suggestion.fact}“`
          : text("Предложението не се запази във „Входящи“. Опитай отново.");
      card.append(copy);
      if (suggestion.proposalStatus === "proposed") {
        const openInbox = document.createElement("button");
        openInbox.type = "button";
        openInbox.className = "avatar-learn-yes";
        openInbox.textContent = text("Отвори Входящи");
        openInbox.addEventListener("click", () => {
          document.getElementById("inboxBtn")?.click();
        });
        card.append(openInbox);
      }
      turn.appendChild(card);
      return;
    }
    copy.textContent = `🧠 ${text("Да запомня ли в Моят аватар")} (${text(suggestion.fieldLabel || suggestion.field)}): „${suggestion.fact}“?`;

    const actions = document.createElement("div");
    actions.className = "avatar-learn-actions";
    const yesBtn = document.createElement("button");
    yesBtn.type = "button";
    yesBtn.className = "avatar-learn-yes";
    yesBtn.textContent = text("Да, запомни");
    const noBtn = document.createElement("button");
    noBtn.type = "button";
    noBtn.className = "avatar-learn-no";
    noBtn.textContent = text("Не");

    yesBtn.addEventListener("click", async () => {
      yesBtn.disabled = true;
      noBtn.disabled = true;
      yesBtn.textContent = text("Записване…");
      try {
        const res = await fetch("/api/avatar-profile/learn", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ field: suggestion.field, fact: suggestion.fact }),
        });
        if (!res.ok) throw new Error();
        card.classList.add("is-saved");
        card.textContent = `✓ ${text("Запомнено в Моят аватар")} (${text(suggestion.fieldLabel || suggestion.field)}).`;
      } catch {
        yesBtn.disabled = false;
        noBtn.disabled = false;
        yesBtn.textContent = text("Опитай пак");
      }
    });
    noBtn.addEventListener("click", () => card.remove());

    actions.append(yesBtn, noBtn);
    card.append(copy, actions);
    turn.appendChild(card);
  });
})();
