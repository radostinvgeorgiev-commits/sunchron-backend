# Фонова работа и изолиран виртуален браузър — Етап 4

## Какво доказва тази промяна

- Личният изпълнител вече пази `result.executionPath` и същото поле в последната `history` запис, заедно с occurrence ID, времето и хешовете на артефактите в съществуващия атомарен commit. Стойностите са само `interactive` (ръчно извикване) или `due_worker` (сървърен път за настъпили задачи); не идват от клиента, модела или body. Стар резултат без поле остава четим, без ретроактивно приписване.
- До личния резултат в „Моят ден“ се вижда начинът на последното успешно изпълнение. Непълно/несъвпадащо доказателство не получава етикет за успех. Това не добавя документ, заявка, runner или платен AI инструмент.
- `due_worker` доказва пътя на изпълнение, **не** дали Cloud Scheduler е извикал worker автоматично, нито че устройството на потребителя е било затворено. `workerConfigured` означава само наличен подходящ secret или изрично пълна OIDC конфигурация; `workerStatus: trigger_not_verified` не се заменя с optimistic success.
- Единствено вече разрешените лични workflow-и участват. Стара рутина, която записва `lastRunAt` и отваря чат, не е извършена задача; напомняне, известие, моделна заявка и изпълнен артефакт са различни събития.

## След одобрение: реален тест за устойчивост

1. Read-only проверка на наличния Scheduler, route, service identity, права и режим на Cloud Run; не променяме IAM, тайни или production. Проверяваме съществуващите Firestore правила и разходи. Не записваме secret в командата, webhook, лог или потребителски документ.
2. Ако липсва trigger, отделно одобрение за един общ Cloud Scheduler през 5 минути към съществуващия `/api/internal/personal-skills/run-due`, защитен с вече съществуващия secret или изрично одобрена OIDC identity и ограничение на партидата; не вътрешен setInterval и не Scheduler за всеки профил. До 8640 HTTP извиквания за 30 дни, минимум 8640 Firestore document reads за празните проверки; плюс реални задачи и квоти на съществуващата инфраструктура. Цена на този patch: без допълнителни DB заявки, нови ресурси или доставчици; преди активиране проверяваме действителния billing и свободните квоти.
3. Тестова ежедневна маркетинг задача с безобидни факти и 0 AI units през собствен тестов профил; клиентът е затворен преди часа. Съпоставяме действителния timestamp на автоматичния trigger в Google Cloud logs, агрегираното `checked/claimed/committed/completed` и запазения occurrence ID, `due_worker`, checksum на изтегления файл и следващ час след повторно отваряне. Повторно извикване не създава втори артефакт; пропуснат trigger/грешка и възстановяване не се отчитат като успешен резултат. Втори профил няма достъп, revoke/cancel не допуска остарял commit. Синтетичните тестове не заместват тази проверка.

## Task 9 — изрична OIDC готовност, не активиран Scheduler

Кодовата промяна е само за съществуващия server-to-server POST
`/api/internal/personal-skills/run-due`. Няма нов route, scheduler, queue,
Cloud Run service, IAM права, secret, billing или автоматичен production job.
Съществуващият валиден `X-Reminder-Cron-Secret` (минимум 32 bytes, timing-safe)
остава съвместим. OIDC е изключен по подразбиране; при липса/невалидност на
дори една настройка няма OIDC проверка и няма достъп през bearer.

- `PERSONAL_SKILL_WORKER_OIDC_AUDIENCE`: точен, предварително проверен HTTPS
  audience, без userinfo/query/fragment. Не се извлича от Host или body.
- `PERSONAL_SKILL_WORKER_OIDC_SUBJECT`: точният стабилен цифров uniqueId/Sub
  на предварително одобрения Scheduler service account, не email/име или
  user identity. Не се предполагат стойности и не се създава нов account.
- Съществуващият google-auth-library проверява подписа на Google ID token от
  `Authorization: Bearer`; приложението отделно проверява точен issuer
  (accounts.google.com или https://accounts.google.com), audience, подадения
  стабилен subject, `email_verified === true`, service-account email и
  строго неизтекъл integer exp. Отказът е фиксиран 401 преди due service,
  без raw claim/token/exception. Scheduler headers не удостоверяват заявка.
  OIDC token не действа като потребителска сесия и не дава други права.
- `workerConfigured` не означава, че trigger е активен или работещ:
  дори при пълна конфигурация `workerStatus: trigger_not_verified`.
  Локалните тестове използват синтетични claims и offline RSA key/certs с
  действителната library signature проверка, без заявки към Google,
  Firestore production, AI модели или потребителски акаунти.

Преди отделно одобрена активация: read-only проверка на наличния Scheduler,
enabled/paused/configured job, точния target, service account uniqueId,
ефективните IAM права и квоти/текущи разходи. Не записваме shared secret
като Scheduler header и не създаваме нови права автоматически. Един общ
job, първоначално през 5 или 15 минути; JSON `maxBatch: 3`; без ownerId,
recipient или лични данни. Не променяме публичния Cloud Run auth режим.
Google Scheduler OIDC и приложението трябва реално да получат непроменен,
валиден подписан Authorization token; не ползваме signature-stripped
X-Serverless-Authorization и не минаваме на unsigned claims при отказ.
[OIDC HTTP target](https://docs.cloud.google.com/scheduler/docs/http-target-auth),
[Cloud Run auth headers](https://docs.cloud.google.com/run/docs/authenticating/service-to-service).
При невъзможност за проверка остава изключено.

Ориентировъчни публични квоти: [Scheduler](https://cloud.google.com/scheduler/pricing)
3 jobs/month за billing account; 5-min интервал е 288/day, 8640/30 дни HTTP
извиквания и минимум толкова Firestore reads дори при празни due queries;
15-min е 96/day, 2880/30 дни. [Cloud Run/Firestore Free Tier](https://docs.cloud.google.com/free/docs/free-cloud-features)
е споделен с наличното приложение, а реалните jobs добавят reads/writes,
CPU, RAM и мрежови разходи. [Firestore minimum query charge](https://firebase.google.com/docs/firestore/pricing).
Няма гаранция за нулеви разходи без проверка на текущото потребление.
Cloud Tasks/Workflows не са нужни за този кратък bounded due scan.

Истинското приемане изисква автоматичен Scheduler tick (не ръчен Run Now),
затворен клиент, timestamp на trigger и съответстващ Cloud Run receipt,
същия occurrenceId/checksum след ново отваряне, no duplicate при retry и
изтекъл lease, спрян преди работа job и втори профил без достъп. Проверяват
се реални metrics/разходи и rollback (pause на job). До тогава не се
твърди, че задачите се изпълняват автоматично на живия сайт.

## Виртуален компютър, а не iframe: граница и следваща реализация

Съществуващият `public/web-panel.js` е браузър в интерфейса (iframe/табове); той не е виртуален машинен процес. Съществуващият Cloud Run backend държи identity, Firestore и secret достъп. Не стартираме произволен Chromium/Playwright process в същата доверителна зона. MCP Playwright каталог/описание не доказва наличен executor, изолация или работен резултат.

Предложение: отделна, по подразбиране изключена и краткоживееща worker среда с виртуален браузър, която се активира единствено след отделно техническо и бюджетно одобрение. Първи пилот само фиксиран синтетичен HTML fixture, без мрежов достъп и без реални акаунти:

- Core създава строг тип задача: фиксиран fixture ID и version, случайно job ID, tenant binding, лимит на операции/време/размери, разрешение. Никакви произволни URL, JavaScript, shell, файлови пътища или bearer tokens в payload. Runner има затворена таблица от допустими действия и отказва неизвестни.
- Работникът има отделна минимална service identity; няма директен достъп до Firestore на платформата, Cloud metadata token, Secret Manager, собственическа конзола, API ключове или GitHub credentials. Няма host mounts, shared browser profile, persistent cookies или междупотребителско пространство. Всяка задача получава чист процес/container и временен filesystem; прекратява се при cancel/timeout. Не приема произволни външни команди от уебстраница.
- Действията се доказват от screenshot/DOM извлечение и SHA-256, не от текст на модела. Core валидира входа/изхода по schema, tenant/job binding и текущ lease; проверява размера/MIME и обслужва file download само към профила. При провал няма фалшиво „готово“. Артефактът е пасивен файл, не изпълним код на основния сайт.
- След доказан fixture тест, разширение до строго разрешени публични сайтове: отделен network enforcement със забранени private/loopback/link-local/metadata адреси, DNS rebinding/redirect защита на всяка заявка (включително subresources, WebSocket, downloads), ограничения за размер и време. Само инфраструктурна egress защита, не URL regex. Сайт съдържанието е недоверено; не дава права на агента. Реални акаунти и side effects изискват отделно разрешение, минимален OAuth scope или изолиран user-controlled session, видима предварителна стъпка и проверим резултат. Без универсален proxy или shared admin browser.
- Тестов праг: два профила, независими browser sessions; fixture A не може да прочете видимо съдържание на fixture B или друг job; отказ на arbitrary URL/JS/shell, забранени мрежови destinations/redirects, cookies и secrets; termination при timeout/cancel; quota и файлов hash; lease replay; никакво излизане в интернет при първия fixture. Отделни negative tests преди първа външна страница. Няма внедрен production browser runner или доказано production виртуално устройство в текущия patch. Не създаваме ресурси, не активираме billing, Scheduler или нови IAM/OAuth права.


### Локален прототип (не е активиран в production)

`tests/ui/synthetic_browser_worker.py` изпълнява действителни действия в Chromium през Python Playwright, с включен Chromium sandbox. Това е синтетичен test harness, без HTTP маршрут, Cloud ресурс или потребителска интеграция. Всеки job приема единствено фиксирани fixture/account/action стойности; произволен URL, селектор, код, CLI или credentials се отказват преди browser context. Всички requests се обработват от in-process fixture interceptor, като единственото допустимо document request се изпълнява с фиксиран локален HTML. Няма мрежови fetch към него, няма външни страници, downloads или service workers; WebSocket също се отказва. Всеки job създава чист browser context и го затваря дори при грешка; браузърът е тестов, не профил на потребителя. Не приемаме, че context замества production OS/container tenant isolation или инфраструктурна egress защита.

Тестът доказва реален click на бутон, прочитане на точния DOM резултат, истински PNG screenshot в паметта и SHA-256, два изолирани фиктивни акаунта и чисто състояние при повторно изпълнение. Фиксирана забранена навигация се прихваща и връща `denied` без success artifact; произволен URL или неизвестно действие се отказват. Изпълнение с предварително инсталирани Python Playwright и Chromium (без сваляне на зависимости при теста):

```sh
CHROMIUM_EXECUTABLE=/path/to/existing/chromium python tests/ui/test_synthetic_browser_worker.py -v
```

Отделният runtime, реалните права/credentials, инфраструктурният egress контрол, lease-integrated execution, продължаване след спиране на браузъра и реален професионален virtual desktop остават следващото отделно внедряване. Не добавяме този прототип като публична услуга или инструмент към avatar chat.


### Gate за затворен клиент, прекъснат отговор и ново отваряне (локално)

`tests/ui/durable-workspace.mjs` е автоматична локална стъпка в UI robot при pull request/push, без secrets. Използва Chromium с реалните UI панели и router/service върху синтетични акаунти и един общ in-process document store. Показва насрочената маркетинг задача, затваря tab, извиква защитения due worker; след атомарния commit прекъсва синтетично успешния HTTP acknowledgement (503). Създава нова service instance върху същия store, повторно извикване не claim-ва задачата; след нов tab същият ID, occurrence и checksum се показват и се проверяват срещу действителните байтове. Другият профил не вижда резултата и не сваля артефакта. Независимо, преди настъпил час вторият акаунт натиска действителния „Спри“, затваря tab; след worker tick и нова service instance новият tab показва „Спряна“, без резултат или history. Това е тест на загубен acknowledgement и нова service instance върху локалния адаптер, не физическо спиране на Cloud Run или реален Firestore/Scheduler.

Проверяваме единствено видимия вход Още → Браузър за owner/member, 1280px/390px. Адресното поле се отваря празно, натиска се „Отвори“ за точния `https://novariumai.com/`; при локалния тест URL е прихванат и върнат фиксиран синтетичен HTML, без live мрежова заявка. Проверява се действителният sandboxed iframe, на десктоп панелите не се припокриват, на телефон се превключват; черновата в чата се запазва след затваряне без изпращане. В Начало terminal link е видим само за собственика на разрешен hostname; локалните роли са синтетични. Същата видима последователност замества остарелия live robot click на скрития вътрешен бутон (същия failure като #918/#920). Новият live check не изпраща чат и не стартира Shell; реалният сайт/iframe/push и signed-in тест остава след одобрено публикуване.

### Произход на резултатите от личните умения

Линковете „Изтегли“ в „Моят ден“ са обвързани с конкретния `occurrenceId` и SHA-256 от показания резултат. При следващо изпълнение на същата периодична задача идентификаторът на файла може да се повтори, но старият линк връща 409 `PERSONAL_SKILL_ARTIFACT_STALE`, без нов файл. Обнови задачата и прегледай актуалното доказателство. Сървърът проверява собственика, същия запис и реалните байтове; само старите линкове без никакви query ключове остават съвместими и връщат последния резултат, не исторически файл. Невалидни, повторени или допълнителни ключове се отказват без файл. Това не добавя архив, памет, автоматични уроци или права.
