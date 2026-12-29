# NovariumAI operations runbook

## Production proof

```bash
curl --fail --silent --show-error https://novariumai.com/health
curl --fail --silent --show-error https://novariumai.com/health/ready
curl --fail --silent --show-error https://novariumai.com/health/dependencies
curl --silent --show-error https://novariumai.com/health/backups
curl --fail --silent --show-error https://novariumai.com/health/storage-report
curl --fail --silent --show-error https://novariumai.com/api/auth/session
npm run gcp:verify:backups:readonly
```

Сравни `health.commit` с exact SHA на `main` и изчакай пет последователни
съвпадения. Провери `synchron/production-smoke`, Cloud Run revision, Firestore
и Identity Platform. Health status не доказва, че нов потребител реално може
да се регистрира — това се тества с изолиран профил.

### Един merge наведнъж

Всеки merge в `main` пуска отделен Cloud Build (`synchron-main-deploy`).
Когато няколко merge-а влязат един след друг, builds се застъпват и
последният може да се провали (на 25.11.2026 build-ът за `86e6d31` завърши с
FAILURE, докато предишният още се публикуваше). Прави merge, изчакай
`Production smoke check` за точния SHA и чак тогава следващия. Ако build се
провали така, нов commit в `main` (например следващ PR) публикува всичко
натрупано.

## MCP

Изпрати JSON-RPC `tools/list` към `https://novariumai.com/mcp`. Каталогът
трябва да съдържа `get_google_cloud_runtime_status`, task capabilities и GitHub
write инструментите. За private tool очаквай 401 OAuth challenge със scope.

За една bounded проверка от аватара използвай
`get_google_cloud_project_diagnostics`. Тя проверява health/readiness, MCP,
Cloud Run, Cloud Build, връзката с Firestore и статуса на текущия Google Cloud
проект. За последните 30 минути отчита наличие на Cloud Run метрики и дали е
намерен запис със сериозност ERROR или по-висока. За Secret Manager показва
сумарен статус на версиите, към които сочи Cloud Run. Отчетът връща агрегирани
данни за метрики, логове и версии.

За пълна проверка активирай Cloud Monitoring, Cloud Logging, Cloud Resource
Manager и Secret Manager API в проекта. Работният акаунт на Cloud Run се
нуждае от `monitoring.timeSeries.list`, `logging.logEntries.list`,
`resourcemanager.projects.get` и `secretmanager.versions.get` за съответните
ресурси. За метриките и журналите могат да се използват `roles/monitoring.viewer`
и `roles/logging.viewer`. За версиите използвай роля за метаданни, например
`roles/secretmanager.viewer` върху тайните, към които сочи услугата.
`PARTIAL` показва кои проверки са върнали грешка или са недостъпни.

За owner-confirmed deploy се използва
`prepare_google_cloud_action` с `operation=run_cloud_build_trigger`,
`triggerName=synchron-main-deploy`, `location=global`, `branch=main` и точен
40-символен `commitSha`; `confirm_google_cloud_action` първо препроверява
trigger-а и после стартира само този SHA.

Разговорният аватар използва същия проверен capability engine. Read-only
заявките могат да върнат реален резултат в разговора; write заявките спират на
точна confirmation стъпка и не променят външна система преди owner потвърждение.

Claude и Codex не се приемат за работещи само защото са видими в UI. За всеки
двигател се проверяват конфигурацията, capability gate-ът, audit следата и
краен acceptance тест. Production write действия остават blocked без owner
confirmation.

## Кодова задача

1. Влез като owner и свържи GitHub OAuth.
2. Задай точна, ограничена задача.
3. Провери предложенията на OpenAI, Gemini и Grok и списъка с файлове.
4. Потвърди само точния confirmation id.
5. Провери PR diff и CI.
6. След merge изчакай exact-SHA Cloud Run deployment и тествай в браузър.

## Copilot cloud agent task

Този поток е preview и не се приема за production-ready без реален owner
acceptance. След като owner изрично поиска кодова промяна в чата, системата
автоматично създава NovariumAI GitHub Issue и го възлага на
`copilot-swe-agent` в конфигурираното хранилище и `main` base branch — без
допълнително потвърждение за всяка задача. Owner GitHub OAuth връзката трябва
вече да е активна; не се въвеждат ключове в чата. Не включвай ключове, пароли,
токени или други тайни.

Проследи Issue номера за резултат, свързан PR и CI проверки. Прегледай diff-а и
проверките. Потокът не слива PR и не deploy-ва; тези действия остават отделни.
При неясен отговор от GitHub първо провери дали Issue вече съществува, преди да
опиташ отново. Първият реален dispatch може да изисква GitHub/Copilot preview
и OAuth права, които не се доказват от локалните тестове.
При реалния тест GitHub създаде празен draft PR и branch автоматично, въпреки
инструкцията за read-only задача. Инструкциите към агента не са техническа
гаранция, че такива артефакти няма да бъдат създадени.

## Rollback

За лош application commit създай отделен PR с `git revert <sha>`, пусни всички
тестове и повтори production proof. Не използвай force push и не изтривай
данни. Не стартирай restore/fork без показани цел, цена, cleanup и изрично
разрешение.

Owner acceptance е описан в `OWNER_ACCEPTANCE_RUNBOOK.md`.
Изолираният restore тест (разходи, стъпки, cleanup) е в
`FIRESTORE_BACKUP_RESTORE_RUNBOOK.md`.

## Проследяване на първата кампания в ChatGPT Ads

Рекламите водят към `https://novariumai.com/plans` с
`utm_source=chatgpt&utm_medium=paid&utm_campaign=novarium-launch` и
`utm_content=variant-1`, `variant-2` или `variant-3`.

В Logs Explorer филтрирай по следните условия:

```text
resource.type="cloud_run_revision"
resource.labels.service_name="synchron-backend-google"
jsonPayload.utm_campaign="novarium-launch"
jsonPayload.utm_content!="smoke-test"
```

Сравнявай броя на събитията по `jsonPayload.event` и `jsonPayload.utm_content`.
`campaign_landing` брои зареждания, включително повторни. `campaign_early_access`
брои нови заявки за покана. `campaign_registration` брои създадени профили,
когато регистрацията е запазила адреса с параметрите на кампанията.
Тестовият вариант `smoke-test` може да се провери отделно.

## Език на публичния интерфейс

Параметърът `lang` избира езика на страницата, например `/plans?lang=tr`.
При липса на параметъра сайтът използва запомнения избор, после езика на
браузъра и накрая английски. Параметрите на кампанията се запазват при
преминаване към регистрация.

Българският текст е в HTML и в интерфейсните скриптове. Английските
съответствия са в `public/locale-en.js`. Допълнителните JSON речници
в `public/locales/` използват английския израз като ключ, така че промяната
на един израз да не размества останалите преводи. Допълнителните каталози
са подготвени предварително с M2M100. Липсващи преводи използват английския
текст. Разговори, профили и лична памет не се изпращат към преводача.

### Cloud Run latency (same read-only diagnostics)

Existing `get_google_cloud_project_diagnostics` additionally requests the automatic
`run.googleapis.com/request_latencies` DELTA DISTRIBUTION metric in milliseconds
for the verified runtime `K_REVISION` and configured project/service/region.
No new tool, permission, metric provider or infrastructure is required. The
separate original request-count presence check remains unchanged. Scope covers
all HTTP request statuses reaching that specific revision, not just chat, not a
benchmark of the AI model, not end-to-end browser latency or first token time.

The fixed 30-minute interval ends at a UTC minute boundary at least two minutes
before the check (Monitoring sample visibility delay). Four pages of at most
250 points each, within one eight-second read deadline shared with regional
Cloud Run inventory (or smaller existing diagnostic timeout); complete returned histograms only. Identical
bucket schemas across pages/label shards are summed by counts; percentile
nearest ranks use a uniform-within-bucket approximation, include their bucket
ranges and observed sample count. Missing, incomplete, duplicate, inconsistent,
permission-denied or truncated results have no percentile estimate; a rank in an
open overflow bucket likewise gives no estimate. Observed bounds and point
count describe returned data, not proof of traffic in every minute. Fewer than
100 returned requests are labelled a small sample. No raw metric labels,
exemplars, request content or credentials leave the diagnostic projection.

Primary references: [Cloud Run latency metric](https://docs.cloud.google.com/stackdriver/docs/solutions/slo-monitoring/sli-metrics/req-resp-metrics),
[distribution percentiles](https://docs.cloud.google.com/monitoring/api/v3/distribution-metrics),
[time series pagination](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list).
A real reading requires existing Monitoring access and actual samples; synthetic
tests do not establish production numbers. Compare the same revision/window and
request class for later analysis; production AI timing requires separate approval.

### Owner diagnostics: avatar HTTP request latency (existing request logs)

`checks.logging.chatLatency` is a separate read-only projection of existing Cloud Run request logs. It selects only `POST /chat/chat` on the two exact HTTPS canonical site hosts (`novariumai.com`, `cloudaicore.com`), for the current configured project/service/location and verified runtime revision. A direct `run.app` or alternate host is intentionally outside this scope. The filter and returned rows are both checked; query strings cannot change the path/host match. A partial response mask requests only the necessary request metadata; URL and insert ID are validated/deduplicated in memory, never returned or stored by the diagnostic. No raw texts, IPs, labels, URL/query, individual IDs or user identity in the result. No new log writes, metrics, access grants, infrastructure, route, or AI provider invocation.

Uses `httpRequest.latency` (Google's request-processing duration, server receipt to response sent) from `run.googleapis.com/requests`, over a 30-minute UTC half-open window ending at least 120 seconds before inspection. At most four pages of 100 rows share the existing optional diagnostics deadline (up to 8 seconds). Invalid durations/timestamps/scope/status, duplicates, unknown envelope, repeated/truncated pages, denial/timeout or missing sample are unavailable, never partial numeric claims. Empty pages with a continuation token are not completion. Returns exact nearest-rank p50/p95 of **returned logged HTTP durations**, all statuses and separate 2xx with separate counts, observation minutes, and small-sample marker. HTTP 2xx can include an SSE error and is not proof of AI success. Completed pagination is not evidence that Cloud Logging ingested every request or that exclusions are absent. No TTFT, browser/network latency, model quality, or provider-cost claim. Guarded tests synthesize the provider response; actual permission/availability and canonical-host log coverage need owner read-back after approval. No new paid resource or log sampling/config change is introduced.

Official references: [Cloud Run platform request logs](https://docs.cloud.google.com/logging/docs/api/platform-logs), [LogEntry/HttpRequest](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry), [entries.list](https://docs.cloud.google.com/logging/docs/reference/v2/rest/v2/entries/list), [query language](https://docs.cloud.google.com/logging/docs/view/logging-query-language), and [response field masks](https://docs.cloud.google.com/apis/docs/system-parameters).
