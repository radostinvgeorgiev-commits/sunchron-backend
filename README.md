# NovariumAI

Лична AI операционна система, достъпна на
[novariumai.com](https://novariumai.com). `cloudaicore.com` остава стар адрес с
redirect-и и нужните API/OAuth изключения. NovariumAI разговаря, пази изолирана
памет и изпълнява само разрешени инструменти.

Целевата Microsoft миграция е одобрена, но не е production внедрена. Текущото
състояние и етапите са в
[плана за миграция](docs/MICROSOFT_MIGRATION_PLAN.md).

## Архитектура

- Node.js 22 + Express;
- Google Cloud Run production runtime;
- Firestore за памет, задачи, workspace, OAuth сесии, потвърждения и audit;
- Google Identity Platform за вход и тестови профили;
- AI адаптери за Google/Vertex, OpenAI, Claude и Grok; source fallback-ът на
  `AI_CORE_PROVIDER` е Gemini, а production изборът се доказва чрез health/
  provider status, не от документацията;
- Claude като водещ кодов изпълнител в owner-controlled branch/PR поток (Codex
  вече не се използва);
- GitHub OAuth за read и защитени branch/commit/PR операции;
- Google OAuth за Drive, Gmail и Calendar;
- OAuth-защитен MCP адрес: `https://novariumai.com/mcp`.

Task Orchestrator разделя заявката на стъпки, избира capability и изпълнява
реалния адаптер. При кодова задача трите AI двигателя първо предлагат решения.
Claude синтезира ограничен набор от цели файлове, а записът
започва само след точно еднократно потвърждение. `main` никога не се променя
директно от задачата.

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
- `docs/AVATAR_ROADMAP.md` (посока, фази, модел на парите)
- `docs/PRODUCT_DIRECTION.md`
- `docs/GOOGLE_CLOUD_CONFIGURATION_CATALOG.md`
