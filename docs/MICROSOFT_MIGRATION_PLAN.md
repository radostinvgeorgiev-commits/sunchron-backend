# План за миграция към Microsoft

**Статус:** одобрена целева посока; миграция и production cutover не са
изпълнени.

**Одобрение:** собственик, 2026-12-02.

**Изходен код:** `main` на `d5684f21024aa88de95bcd50f3a88c03a817f18e`.

## 1. Одитна снимка

### Проверени факти

- Backend-ът е Node.js 22 + Express; frontend-ът е статичен и се обслужва от
  същото приложение.
- Текущият runtime и постоянните данни са Google Cloud Run, Firestore и Google
  Identity Platform. Има Google OAuth връзки и отделни AI доставчици.
- Паметта, задачите, workspace, OAuth сесиите, потвържденията и audit използват
  Firestore-базирани хранилища. Самото хранилище получава Google service
  identity token през metadata endpoint; production конфигурацията е
  Google-специфична.
- Task Orchestrator → Capability Engine → Tool Registry е реалният път за
  планиране, разрешения и изпълнение. Налични са owner-scoped durable task run
  записи и approval gate за рискови capabilities.
- Продуктът вече съдържа MCP OAuth, много AI адаптери, множество маршрути и
  отделни runtime Skills. `.github/skills` са помощни умения за разработка;
  те не стават автоматично инструменти за потребителската платформа.
- GitHub Actions включва тестове, CodeQL, production smoke, UI robot и mobile
  build. Не е намерен Azure deployment workflow или Azure infra-as-code.
- `aiSpendService` вече има CAS-based USD reservation/admission gate. Чат,
  файлове, изображения, видео, глас, live, meetings, web search и tool calls
  резервират разхода преди network I/O; резервирането включва owner context.
  Потребителските AI кредити остават отделен продуктово-счетоводен лимит.
- Добавени са adapters за Cosmos DB, Microsoft Foundry, Entra External ID,
  Microsoft Graph и Azure Blob Storage. Те са изключени по default за текущия
  Google production runtime и се активират чрез отделна staging конфигурация.
- `MICROSOFT_ONLY_RUNTIME=on` блокира fail-closed външни AI provider-и и
  Google/Facebook sign-in/integration paths. Aikido или друг външен security
  SaaS не получава код, тайни или deployment права.
- Документацията за базовия AI модел не съвпада напълно с fallback-а в кода.
  Реалната production provider конфигурация трябва да се установи от
  проверим health/config отчет, без да се разкриват тайни.

### Инвентар на основните продуктови модули

Кодът и свързаните тестове съдържат маршрути/компоненти за следните области.
Това доказва наличие на реализация в хранилището, не production acceptance:

| Област | Кодова основа | Какво остава за проверка |
|---|---|---|
| Чат, Council и работен център | `src/routes/chat.js`, `src/services/aiCouncilService.js`, `public/app.js`, `public/work-center.js` | Live отговор, model failover, browser behavior |
| Памет, профил и файлове | `memory*`, `avatarProfile*`, `knowledgeFiles*`, `firestore*` services | owner isolation, CRUD, износ/изтриване и миграционна вярност |
| Проекти, задачи и approval | `workspacesRouter`, `tasksRouter`, `taskRunsRouter`, `taskOrchestratorService` | реално pause/resume, checkpoint recovery и дълги фонови задачи |
| Инструменти и MCP | `src/tools/*`, `mcpRouter`, `mcpOAuthRouter` | точни scopes, client compatibility, tenant isolation и външни MCP client-и |
| Програмиране | `codeWorkspaceRouter`, `githubWriteService`, `claudeWorkService` | действителен branch/PR поток, одобрение и Microsoft-only заменител |
| Документи, търсене и Calendar | `googleWorkspaceService`, `googleDriveService`, `webSearchService`, `calendarService` | Microsoft Graph parity, consent и крайни заявки |
| Изображения, видео, глас | `imageGenerationService`, `videoGenerationService`, `voiceTranscriptionService`, `geminiLiveService` | Microsoft-owned model availability, цена, качество и ограничения |
| Медия, общност, пазар и плащания | `mediaChannelsService`, `communityFeedService`, `marketplaceService`, `productPaymentService` | права за съдържание; Stripe кодът е изключен; Microsoft commerce parity |
| Администрация, езици и мобилност | owner/admin routes, `public/locales/*`, `mobile/*` | реална auth acceptance, пълнота на преводите и store release |

### Проверки и ограничения

- `npm ci` завърши и съобщи 0 уязвимости в dependency audit.
- `npm test` с Node 22.22.2: 1640 успешни, 1 пропуснат, 0 неуспешни.
- `npm audit --omit=dev --audit-level=moderate`: 0 уязвимости в production
  dependencies.
- От тази среда DNS не разреши `cloudaicore.com` или `novariumai.com`; live
  health, регистрация, вход и browser acceptance не са проверени.
- `CURRENT_PRODUCT_ACCEPTANCE.md` отбелязва незавършени production/staging
  проверки за backup/restore, audit read, recovery и реален browser acceptance.
- Одитът описва архитектура и изпълними тестове, но не удостоверява всяка
  функция на live продукта. Модулите се приемат за готови само след реален
  краен тест.

## 2. Целева архитектура и правила

| Област | Целева услуга | Миграционно правило |
|---|---|---|
| Сайт + backend | Azure Container Apps | Един и същ контейнер продължава да обслужва UI, API и MCP; първо staging |
| Публични домейни | `novariumai.com` + `cloudaicore.com` | Запазват се canonical адресът, redirect-ите и API пътищата; DNS/TLS се превключват последни |
| Данни | Azure Cosmos DB | Миграция с owner mapping, проверки за броя/хешовете и изолирани тестови данни |
| Идентичност | Microsoft Entra External ID | Планира се account linking/повторно удостоверяване; не се приема, че пароли могат да се пренесат |
| Тайни | Azure Key Vault | Managed Identity; без ключове в GitHub, образи или логове |
| Файлове | Azure Blob Storage | Износ, checksum, права и lifecycle проверка преди пренасочване |
| AI | Microsoft Foundry, само модели, притежавани от Microsoft | `@azure/ai-projects` adapter и explicit Phi catalog allowlist; неизвестен catalog ID се отказва |
| Автоматизация | GitHub Actions + OIDC | Краткоживееща федерация; без постоянни cloud credentials в repository secrets |
| Агентно изпълнение | Текущият deterministic orchestrator + Foundry model backend | Copilot SDK остава developer runtime; Agent Framework JS е beta; виж `MICROSOFT_AGENT_RUNTIME_DECISION.md` |

Това е целева карта, не доказателство за налични Azure ресурси. GCP остава
активен, докато данните, identity flows, основните функции, сигурността,
разходите и rollback не преминат acceptance. Публичният canonical host в кода
е `novariumai.com`; `cloudaicore.com`/`www.cloudaicore.com` са старите имена с
path-aware redirect-и и отделни OAuth/session изключения. И двата домейна,
TLS, static assets, API, MCP, OAuth callbacks, SEO и PWA/service-worker
поведение се приемат за част от миграцията на сайта. Не се мести регистраторът
на домейните; DNS промени се подготвят с rollback и се изпълняват последни.

### Граница за външни услуги

- Google Workspace връзките се оценяват за замяна с Microsoft Graph
  (OneDrive/SharePoint, Outlook и Calendar) с отделен per-user consent.
- След cutover не се изпращат заявки към OpenAI, Anthropic, xAI/Grok, Google
  Gemini или други външни model vendors. Foundry каталогът се филтрира до
  модели, притежавани от Microsoft, а не само модели, които Microsoft хоства.
- Кодът съдържа Stripe checkout, но плащанията са конфигурационно изключени.
  Проверява се Microsoft Marketplace commerce/ISV Success; ако няма
  съвместим Microsoft-owned вариант, плащанията остават изключени до ново
  решение — Stripe не се активира като временен заместител.
- Външните sign-in, MCP и социални/медийни връзки се инвентаризират отделно.
  За Microsoft-only целта се запазва само Microsoft/GitHub еквивалент; без
  еквивалент функцията не се представя като работеща след cutover. Законните
  публични медийни източници се описват като съдържание, а не като Microsoft
  услуга, и не се заменят с непроверени потоци.

## 3. Агентен framework: проверка преди избор

- **Microsoft Agent Framework:** кандидат за контролирана оркестрация,
  workflows, middleware, сесии и MCP/tool интеграция. Трябва да се измери
  интеграционната цена спрямо текущия Node.js backend и съществуващия
  Capability Engine.
- **GitHub Copilot SDK:** кандидат за вграждане на Copilot agent runtime в
  приложения. Преди продуктова употреба се проверяват лицензът, Copilot
  entitlement, runtime lifecycle, multi-tenant isolation и сметката; Copilot
  за разработка не е автоматично безплатен inference за потребители.
- **Microsoft Foundry Agent Service:** кандидат за управляван hosted runtime.
  Сравняват се latency, telemetry, human approval, deployment model и пълната
  цена на hosted agent + model + supporting resources.

Създаден е предварителен избор за staging: local deterministic orchestrator
плюс Microsoft Foundry Projects SDK. Причините са Node.js интеграция,
Managed Identity и възможност за exact model allowlist. Copilot SDK остава само
за разработка, защото BYOK flow изисква API ключ и model entitlement може да
включва външни доставчици; Agent Framework JS е `0.0.1-beta`. Host/managed
Foundry agents остават отделен PoC. Сценариите трябва да покрият: задача с два
capability call-а; отказ на инструмент и възстановяване; confirmation gate;
MCP read tool; продължаване след checkpoint; два отделни потребителя и
проверка на изолацията; лимит на разходите. Използват се само Microsoft-owned
модели и услуги; външни AI доставчици и SaaS са изключени.

## 4. Етапи и изходни критерии

1. **Базова снимка:** фиксиране на commit, маршрути, stores, providers,
   capabilities, OAuth scopes, CI/CD и open acceptance gaps. Публичните health
   проверки се повтарят щом DNS е достъпен.
2. **Каталог на готовите решения:** оценка на лицензи, поддръжка, advisories,
   зависимости и compatibility за всяко конкретно избрано решение. Без
   масово инсталиране на `awesome-copilot`, Microsoft skills или MCP servers.
3. **Архитектура и разходи:** PoC и сравнение, Azure cost sheet за избран
   регион/натоварване, лимит/аларми и точни платени зависимости.
4. **Изолирана миграционна среда:** Azure subscription/resource group,
   Managed Identity, Key Vault references, OIDC deployment и budget alerts.
   Създаването на ресурси чака конкретно ценово одобрение.
5. **Адаптери:** създадени са document/Cosmos, Entra, Blob, Graph и Foundry
   adapters; старият GCP adapter остава достъпен до успешна миграция. Следват
   реален provider PoC, import tooling и parity acceptance за всеки модул.
6. **Данни и идентичности:** read-only inventory; защитен export; owner mapping;
   dry-run; импорт в тестова среда; count/checksum/relationship validation;
   account linking и повторен вход; backup/restore drill.
7. **Сайт и функционална съвместимост:** HTTPS и redirect-и за двата домейна,
   canonical/SEO, static assets, PWA, login/signup, чат, памет CRUD, task
   pause/resume, tool permissions, approval/audit, MCP OAuth, файлове и
   основните UI модули минават реални staging тестове.
8. **Сигурност и икономичност:** tenant isolation, prompt/tool injection
   boundaries, Managed Identity, secret scan, least privilege, rate/concurrency
   caps, измерен AI spend и блокиране при лимит.
9. **Shadow/сравнително изпълнение:** без странични write ефекти; сравняват се
   резултатите и разходите на GCP и Azure върху синтетични/изолирани данни.
10. **Owner acceptance и cutover:** exact SHA, зелени CI/security checks,
    signup/login, AI разговор, памет, разрешен tool + approval + audit, backup
    restore, browser acceptance през двата домейна, rollback rehearsal и
    DNS/TLS проверки. Cutover и прекратяване на Google услугите изискват
    отделно потвърждение.

## 5. Разходни ограничения

- Ориентирът за AI API е около 10 USD/месец; Copilot е отделен разход.
- Никой ориентировъчен Azure free tier или цена не се третира като гаранция.
  Изискват се регион, SKU, replicas/min replicas, storage/throughput,
  networking/logging, backup и model usage, за да се даде проверима оценка.
- Нови платени ресурси не се активират преди показване на еднократната и
  месечната цена, лимитите/алармите и rollback/cleanup плана и отделно
  одобрение.
- USD gate вече е enforced преди network I/O чрез атомарни резервации. Лимитът
  по подразбиране е $10, но при Microsoft Foundry остава консервативна оценка,
  докато реалната model цена не е фиксирана от deployment/SKU и проверена с
  Azure billing. `FOUNDRY_RESERVATION_USD_PER_CALL` е default 0.10 и се отчита
  отделно от Azure infrastructure.

## 6. Партньорска програма на Microsoft

- Кандидатът за оценка е [Microsoft AI Cloud Partner Program](https://partner.microsoft.com/)
  през Partner Center. За софтуерни компании се проверява
  [ISV Success](https://learn.microsoft.com/en-us/partner-center/membership/isv-success):
  технически консултации, marketplace подготовка и евентуални cloud/product
  benefits според актуалните условия и eligibility.
- Това не е hosting платформа и не е гарантиран безплатен бюджет. Програмата
  не е предпоставка за техническата миграция и не оправдава създаване на
  платени ресурси без отделно ценово одобрение.
- Преди enrollment се проверяват приложимостта за фирмата, условията,
  задълженията за marketplace публикуване, цената на benefits пакетите,
  сроковете и използваемостта на Azure sponsorship за избрания регион.
- Засега това е само оценъчна възможност; акаунт не е създаван и нищо не е
  активирано.
- Съществуващ партньорски интерес/анкети не доказва активен Microsoft Partner
  Center tenant, ISV Success eligibility, Azure sponsorship или billable
  credit. Тези права се проверяват само през вход на собственика.

## 7. Първи безопасни задачи

- Измерване на текущите зависимости от Firestore/Auth/Cloud Run по адаптер и
  маршрут.
- Реален Entra External ID tenant/app registration и owner sign-in smoke test.
- Cosmos role assignment, data adapter probe и export/import dry-run.
- Microsoft Graph delegated scopes и parity тест за OneDrive, Outlook и Calendar.
- Foundry deployment probe без production traffic; exact model price и billing
  alert.
- Azure staging deploy workflow с owner-approved environment; не се включва
  production DNS или Google shutdown.
