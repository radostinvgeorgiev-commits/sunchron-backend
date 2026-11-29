(() => {
  // "Моят аватар": the person tells their avatar who they are, how they speak,
  // their goals, habits and limits, and upgrades their avatar with a primary
  // role/profession plus up to 4 additional specialist modules/interests.
  // Saved per account and used in every answer.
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
        <button type="button" class="avatar-clear"></button>
        <button type="button" class="avatar-save primary"></button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
  const $ = (selector) => dialog.querySelector(selector);
  $("h2").textContent = text("Моят аватар");
  $(".share-note").textContent = text(
    "Сглоби и настрой своя личен аватар: избери основна роля, добави модули по твоите интереси и му разкажи за себе си. Виждаш го само ти и можеш да го промениш или изтриеш по всяко време.",
  );
  $(".avatar-save").textContent = text("Запази");
  $(".avatar-clear").textContent = text("Изтрий всичко");
  const status = (message) => ($(".share-status").textContent = message || "");

  let selectedAddedRoles = [];
  let maxAddedRoles = 4;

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

  const render = ({ profile = {}, fields = [], roles = [], limits = {} }) => {
    maxAddedRoles = Number(limits?.maxAddedRoles) || 4;
    selectedAddedRoles = Array.isArray(profile.addedRoles) ? [...profile.addedRoles] : [];

    const nodes = [];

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
    const consentCheck = dialog.querySelector('input[name="wellnessConsent"]');
    const wellnessArea = dialog.querySelector('textarea[name="wellnessNotes"]');
    out.baseRole = baseSelect ? baseSelect.value : "";
    out.addedRoles = [...selectedAddedRoles];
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
    save(values(), text("Записано. Аватарът вече е обновен с твоите модули и профил.")),
  );
  $(".avatar-clear").addEventListener("click", () => save({}, text("Профилът е изтрит.")));
  const close = () => (dialog.hidden = true);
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
      render(await call("GET"));
      status("");
    } catch (error) {
      status(error.message);
    }
  });
})();
