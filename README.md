# NovariumAI

Лична AI операционна система, достъпна на
[cloudaicore.com](https://cloudaicore.com). NovariumAI разговаря, пази изолирана
памет и изпълнява само разрешени инструменти.

## Архитектура

- Node.js 22 + Express;
- Google Cloud Run production runtime;
- Firestore за памет, задачи, workspace, OAuth сесии, потвърждения и audit;
- Google Identity Platform за вход и тестови профили;
- сайтът с чата за всеки човек (`public/index.html`, `public/app.js`) и тъмно
  табло на `/panel` (`public/panel.html`, `public/panel.js`, `public/panel.css`)
  с бутони за endpoint-и, конектори и API конзола (бутонът само зарежда
  заявката, а входът и „Connect“ водят направо към Google или GitHub и после
  връщат в сайта; заявка, която променя данни, пита след „Изпълни“, преди да
  се изпрати; файл в отговора се сваля с връзка);
- Claude Haiku 5.5 за основния разговор по подразбиране (избран в кода);
- OpenAI, Gemini и Grok като допълнителни AI двигатели при конфигурирани ключове;
- Claude като водещ кодов изпълнител в owner-controlled branch/PR поток. Codex
  не е забранен, но автоматичната връзка с него не е проверена на живо; от
  външните агенти са доказани само възлагането към Claude и върнатият резултат,
  а автоматичното продължаване (#998) е блокирано;
- GitHub OAuth за read и защитени branch/commit/PR операции;
- Google OAuth за Drive, Gmail и Calendar;
- OAuth-защитен MCP адрес: `https://novariumai.com/mcp`.

Task Orchestrator разделя заявката на стъпки, избира capability и изпълнява
реалния адаптер. При кодова задача трите AI двигателя първо предлагат решения.
Claude синтезира ограничен набор от цели файлове, а записът
в този поток започва само след точно еднократно потвърждение (prepare/confirm).
`main` никога не се променя директно от задачата. Кога одобрена задача се слива
и публикува без ново административно питане и кое иска изрично одобрение, е
описано в `AGENTS.md`, „Автономна работа по одобрени задачи“.

Паметта и всички данни са във Firestore, а входът е само през Identity
Platform. Старият вход през Supabase и старото хранилище OpenSearch са
премахнати. Локално, без Google Cloud проект, данните се пазят само в паметта
на процеса (режим `local`, никога в production).

## Локално стартиране

```bash
npm ci
cp .env.example .env
npm start
```

Попълни тайните само в локалния `.env` или Google Secret Manager. Не ги
commit-вай и не ги изпращай в чат.

## Проверка

```bash
npm test
```

Production acceptance изисква exact-SHA `/health`, зелено `/health/ready`,
Firestore + Identity Platform проверки, актуален MCP каталог и успешен
`synchron/production-smoke`.

Виж:

- `docs/OPERATIONS_RUNBOOK.md`
- `docs/CURRENT_PRODUCT_ACCEPTANCE.md`
- `docs/DEPLOYMENT_READINESS_CHECKLIST.md`
- `docs/OWNER_ACCEPTANCE_RUNBOOK.md`
- `docs/AVATAR_CORE_CONTRACT.md` (канонични инварианти на единния аватар)
- `docs/AVATAR_ROADMAP.md` (посока, фази, модел на парите)
- `docs/PRODUCT_DIRECTION.md`
- `docs/GOOGLE_CLOUD_CONFIGURATION_CATALOG.md`
