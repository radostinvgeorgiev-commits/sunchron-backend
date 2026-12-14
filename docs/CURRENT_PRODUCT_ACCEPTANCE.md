# Текущ production acceptance

## Прието

- Canonical site: `https://novariumai.com`.
- Legacy адресът `https://cloudaicore.com` остава само като redirect към
  canonical домейна за обратна съвместимост.
- Google OAuth scope justification за verification е в
  `GOOGLE_VERIFICATION_SUBMISSION_PACKAGE.md`.
- Production backend се управлява от `main` и трябва да се доказва с exact SHA
  преди deployment решение.
- Cloud Run е текущият production runtime.
- Firestore е текущият runtime backend за памет и operational state.
- Identity Platform е текущият auth backend.
- Основният двигател на аватара („Автоматичен“) е Gemini 3.8 Flash през
  Vertex AI с service account на Cloud Run, без API ключ (решение от
  2026-12-14). Claude Sonnet/Opus/Haiku, Grok 4.5, GPT-5.3 Codex, Gemma и
  DeepSeek остават в избора на модел.
- Claude участва само при конфигуриран `ANTHROPIC_API_KEY`. Claude е и
  кодовият агент (анализ и branch/PR); Codex вече не се използва и нищо не
  прави direct push към `main`.
- Production defaults са Firestore + Identity Platform. Входът през Supabase и
  хранилището OpenSearch са премахнати.
- Task Orchestrator може да планира multi-step задачи.
- Инструменталните задачи имат owner-scoped durable run с checkpoint-и и
  pause/resume/cancel API.
- Сайтът има Council режим, който пита избраните налични AI двигатели, показва
  наличните отговори при частичен отказ и отделна структурирана препоръка преди
  изпълнение.
- Claude е водещ кодов изпълнител в branch/PR поток под owner confirmation;
  OpenAI, Gemini и Grok дават предложения и са резерва.
- NovariumAI Code Write подготвя ограничен multi-engine plan и след точно
  потвърждение създава отделен branch, commit и Pull Request.
- MCP има OAuth boundary и актуален каталог.
- GitHub, Google Workspace, web search, memory и задачи минават през Capability
  Engine и audit.

## PR 0 draft target (not yet production)

Тази секция описва отворения PR 0. Production остава със стойностите по-горе
до отделно merge/deploy разрешение.

- Gemini е default AI provider за основните пътища.
- Търсене, изображения, поддържан Drive анализ, естествен език и planner
  използват Gemini първо; съществуващият OpenAI fallback остава.
- Gemini води изпълнението на кодови задачи; конфигурираните модели остават
  съветници и резерви.
- Gemini синтезира Council отговорите първо; OpenAI и Claude са резерви.

## Все още не е доказано като готово

1. Production exact-SHA проверка от `/health` не е приложена към този документ.
2. `/health/ready` и `/health/storage-report` трябва да се проверят преди release.
3. Firestore backup/restore остава `unverified`, докато няма отделен restore тест.
4. A4 има owner-scoped read-only audit adapter (`list_action_history`), но
   преди release трябва реална owner проверка с проверим запис.
5. A5 остава незавършен, докато няма реален staging fault-injection/recovery
   тест, а не само локален тест.
6. Browser acceptance след PR промени трябва да се изпълни преди merge/deploy.
7. Claude и кодовият агент не се приемат за работещи само защото са показани в UI;
   трябва да имат конфигурация, capability gate, audit и краен тест.
8. Copilot cloud agent task cycle is not production-accepted until an owner
   verifies a real assignment, the resulting Issue/PR/checks, and browser
   acceptance. Explicit code-change requests dispatch automatically to the
   configured repository after owner GitHub OAuth is connected; the flow does
   not merge or deploy.

## Задължителни проверки преди deployment

1. `/health` връща `ok` и exact SHA, който съвпада с release commit.
2. `/health/ready` е `ready`.
3. `/health/storage-report` показва healthy Firestore и Identity Platform.
4. `npm test` минава на release branch.
5. `git diff --check` няма whitespace грешки.
6. `synchron/production-smoke` е зелен за release commit.
7. Реална owner сесия изпълнява един read и един потвърден write acceptance.
8. Реален нов потребител минава публична регистрация, потвърждава имейла си и
   влиза; профил със запис за достъп, различен от `approved` (например
   `revoked`), остава блокиран. Health проверките не доказват сами реална
   регистрация.
9. Merge и deploy стават по постоянното разрешение на собственика (AGENTS.md,
   т. 9): само при зелени тестове и проверки, по един PR наведнъж, с проверка
   на живия сайт след всеки. Промени в Google Cloud, тайни и права остават
   след изрично „да“.

## Следващо

Списъкът с оставащи задачи и етапите на аватара са в `AVATAR_ROADMAP.md`.
Отворени проверки от този документ:

1. Реален browser acceptance на Council → избор → разрешено действие.
2. Production audit read acceptance за A4.
3. Staging fault-injection/recovery acceptance за A5.

Продуктовата посока е в `PRODUCT_DIRECTION.md`; оперативните стъпки са в
`OPERATIONS_RUNBOOK.md`; MVP статусът е в `MVP_ACCEPTANCE_CHECKLIST_2026-08.md`.
