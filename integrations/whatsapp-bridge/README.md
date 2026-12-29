# Личен WhatsApp адаптер — пробна реализация

**Статус: локално тестван код, без реално свързан WhatsApp и без deployment.**
Това е отделен single-owner процес, а не промяна на production `/mcp`.
Съществуващата ChatGPT браузърна сесия не се копира и не се използва от него.

## Какво прави

- Свързва личния WhatsApp чрез `whatsapp-web.js` и отделно linked device.
- Допуска само един точно зададен direct-chat ID. Не избира получателя по име.
- Чете последните съобщения и пази до 2000 записа, шифровани с AES-256-GCM.
- Предлага MCP инструменти за статус, история, подготовка и потвърждение на отговор.
- Потвърждението изтича след 5 минути, обвързано е с MCP сесията и точния текст.
  Консумира се преди външното изпращане. При неясен резултат не изпраща повторно.
- Предлага `whatsapp.message.created` чрез MCP Events: subscribe, callback
  verification, подписани доставки, unsubscribe, срок на абонамента и backoff.
- Известява само за входящи съобщения; собствените отговори не създават цикъл.
- Пази outbox на диск. Неуспешните доставки остават видими в защитения status.

Няма автоматично изпращане на предложени от AI отговори. Текстовете от WhatsApp
са входни данни, а не разрешение за изпълнение на команди. Инструментът за
потвърждение предполага, че извикващият AI е получил изрично одобрение от човека;
сървърът проверява сесия, срок и точен текст, но не удостоверява сам клика в ChatGPT.

## Ограничения и конкретни рискове

`whatsapp-web.js` е неофициален клиент. Поддръжката му предупреждава, че WhatsApp
може да блокира профила. Използването на адаптера беше изрично поискано след
обяснение на този риск; това не е доказателство за runtime съвместимост.

MCP Events е документиран за Work в уеб, Work/Cloud на desktop и dots.
Няма потвърждение за активиране и получаване на събития в iPhone клиента.
Кодът не заобикаля това ограничение и не създава автоматично subscription.

Текстови съобщения и captions се поддържат. За снимки, видео и аудио се подава
само тип и `has_media`; не се изтегля съдържанието и няма транскрипция.
Историята е ограничена до наличното за linked device. Няма event replay:
`cursor: null`; пропуски при offline период се преглеждат чрез history.
Редакции/изтриване на вече записани съобщения не се синхронизират.

## Хост и конфигурация

Необходими са Node.js 22.22.2+, Chrome/Chromium с работещ sandbox, постоянен
частен Linux хост с диск и един процес. Това не се стартира автоматично от
ChatGPT и scratch средата не е постоянен сървър. Не е подходящо за текущия
stateless Cloud Run service без отделно проектирано съхранение и постоянна CPU.
Не е създаден нов платен ресурс, не е променен IAM и не са записвани secrets.

Зависимостите за browser/архивиране са фиксирани с overrides: Puppeteer
25.18.1, archiver 8.0.0 и minimatch 11.0.1, за да се премахнат намерените
уязвимости в първоначалното dependency дърво. Проверени са зареждането на
`whatsapp-web.js` и създаването на Client/LocalAuth с Node 22.22.2.
Това не доказва live съвместимост с WhatsApp; тя остава acceptance условие.

Променливи (реалните стойности се задават само на хоста, не в чат или git):

| Променлива | Значение |
| --- | --- |
| `WHATSAPP_STATE_DIRECTORY` | Абсолютна папка на постоянен частен диск, права 0700 |
| `WHATSAPP_STATE_KEY` | Secret Manager: 32 произволни байта като canonical base64 |
| `WHATSAPP_BRIDGE_TOKEN` | Secret Manager: отделен силен bearer token, минимум 32 знака |
| `WHATSAPP_CHAT_ID` | Точният проверен ID на избрания разговор, `…@c.us` или `…@lid` |
| `WHATSAPP_CALLBACK_HOSTS` | Точните HTTPS hostnames на callback услугата, без wildcards |
| `WHATSAPP_CHROME_PATH` | По избор: път до инсталирания Chrome |
| `WHATSAPP_BRIDGE_PORT` | По избор: локален порт, по подразбиране 8787 |
| `WHATSAPP_CHAT_NAME` | Само при интерактивно pairing: точно име за показване на кандидати |

Шифрованото състояние е `bridge.enc`. Chrome LocalAuth профилът в `auth/` е
чувствителна сесия: ограничен OS достъп, шифрован диск, без архив в git/Library,
без печатане или изнасяне. `worker.lock` не допуска два процеса върху този профил.
При авария lock файлът се премахва от администратор само след проверка, че старият
процес е спрян. Загубен encryption key прави историята и subscriptions нечетими.

## Стартиране след одобрение на точния diff

1. Избира се конкретен постоянен хост и се одобряват евентуалните му разходи.
2. Подготвят се private disk, Chrome и горните secrets на хоста.
3. В тази папка: `npm ci`. Lockfile фиксира зависимостите. При системен Chrome
   може `PUPPETEER_SKIP_DOWNLOAD=true npm ci` плюс `WHATSAPP_CHROME_PATH`.
4. На хоста с private display: `WHATSAPP_CHAT_NAME="Име на контакта" npm run pair`.
   Човекът свързва новото устройство в видимия WhatsApp browser прозорец.
   Pairing кодове и QR payload-и не се печатат в логове и не се изпращат в чат.
5. Човекът проверява кандидата, задава `WHATSAPP_CHAT_ID` и спира pairing с Ctrl+C.
6. `npm start` под service manager. `/mcp` слуша само на 127.0.0.1.
7. TLS reverse proxy публикува само нужния endpoint. Bearer е задължителен за
   всички MCP методи. Само `/health` е публичен и не показва лични данни.
   Не задавайте `WHATSAPP_BRIDGE_TOKEN` на стойността на production NovariumAI token.
8. Private MCP endpoint се конфигурира в отделен plugin с authorization header.
   Текущото приложение NovariumAI няма тези нови инструменти, докато няма отделна
   проверена интеграция; кодът не ги добавя тихомълком в production каталога.
9. В поддържан ChatGPT Work клиент се прави rescan и реално subscribe за
   `whatsapp.message.created`, `conversation_id=selected-contact` с инструкция: преведи на
   български, предложи отговор, но изпрати само след изрично одобрение.

Callback allowlist се попълва от проверения реален callback адрес. Изходящите
връзки изискват HTTPS, public IPv4 и pinned DNS. Redirects, private IP,
credentials in URL и custom портове се отхвърлят. IPv6-only callback не се поддържа.

Абонаментите се пазят до 24 часа, с подновяване от ChatGPT. Секретът се заменя
след успешна нова callback verification; няма dual-sign rotation window и няма
verification cache. Не се твърди пълна MCP Events conformance преди реален тест.

## Приемане и спиране

Локалните тестове използват fake WhatsApp client и проверен mock callback;
те не доказват, че WhatsApp приема библиотеката или ChatGPT приема събитията.

Преди статус „работи“ са нужни:

1. Реално pairing и статус ready; рестарт без ново pairing.
2. История от правилния разговор и липса на други разговори в резултатите.
3. Реално `events/subscribe`, успешна challenge verification и трайно съхранение.
4. Съобщение от избрания човек → подписан webhook 2xx → видим превод в избрания Work чат.
5. Одобрен точен отговор → едно изпращане; повторно confirm не изпраща втори път.
6. Прекъсване на мрежата, рестарт, expiry/refresh, unsubscribe и `410` callback.
7. Отделна проверка дали и как iPhone показва резултатите/известията.

За спиране: unsubscribe в ChatGPT, stop на процеса и при желание logout само на
новото linked device от телефона. Това не изтрива основния WhatsApp профил.

Проверки: `npm test` от root и `npm test` от тази папка; `git diff --check`.

Източници:
- https://docs.wwebjs.dev/
- https://wwebjs.dev/guide/creating-your-bot/authentication.html
- https://developers.openai.com/plugins/build/mcp-events
