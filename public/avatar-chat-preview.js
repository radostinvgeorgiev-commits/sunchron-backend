(() => {
  const enabled = new URLSearchParams(location.search).get("avatar-preview") === "1";
  if (!enabled) return;
  document.documentElement.dataset.avatarPreview = "true";
  const drafts = new Map();
  function review(session, text, history = []) {
    const clean = text.trim();
    const pending = drafts.get(session);
    if (/^(?:откажи|отказ|cancel)[.!\s]*$/iu.test(clean) && pending) {
      drafts.delete(session);
      return { reply: "Отказах уточнението. Не изпратих въпрос към модела." };
    }
    if (pending) {
      if (pending.detail && /^(?:да|точно така|правилно|да[,]? така|yes|correct)[.!\s]*$/iu.test(clean)) {
        drafts.delete(session);
        return { prompt: `Първоначална заявка: ${pending.original}\nУточнение, потвърдено от човека: ${pending.detail}` };
      }
      if (!pending.detail && /^(?:да|yes)[.!\s]*$/iu.test(clean)) {
        return { reply: "Кой е точният резултат, който искаш? Напиши го с няколко думи." };
      }
      pending.detail = clean;
      return { reply: `Разбрах уточнението така: „${clean}“. Ако това е правилно, напиши „да“. Можеш да ме поправиш или да напишеш „откажи“.` };
    }
    const last = history.at(-1)?.content || "";
    const multipleChoices = /(?:^|\n)\s*(?:1[.)]|вариант\s+1|option\s+1)/iu.test(last) &&
      /(?:^|\n)\s*(?:2[.)]|вариант\s+2|option\s+2)/iu.test(last);
    const bare = /^(?:(?:направи(?:\s+го)?|продължи|пусни|оправи)\s*(?:го|това|онова)?|това ли|давай|do it|go ahead)[.!?\s]*$/iu.test(clean);
    if (bare && (!last.trim() || multipleChoices)) {
      if (drafts.size >= 20) drafts.delete(drafts.keys().next().value);
      drafts.set(session, { original: clean, detail: "" });
      return { reply: "Кое точно имаш предвид? Кажи какво искаш да получиш или кой от вариантите избираш." };
    }
    return {};
  }
  globalThis.NovariumAvatarPreview = { review };
})();
