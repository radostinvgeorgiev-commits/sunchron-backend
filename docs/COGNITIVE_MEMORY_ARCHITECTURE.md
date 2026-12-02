# Петслойна когнитивна архитектура на личния аватар

**Статус:** официално одобрена целева архитектура, 2026-12-02.
**Runtime:** текущата Google Cloud инфраструктура — Cloud Run, Firestore,
Identity Platform и съществуващите Google OAuth/MCP/Capability boundaries.
**Главно правило:** Човекът е последната инстанция. Аватарът предлага,
подготвя и проверява; човешкото разрешение решава.

## 1. Ред на приоритета

`ЧОВЕК → Работен контекст → Памет → Инструменти → Проверен резултат`

- Човекът може да потвърди, коригира, архивира или изтрие всеки запис.
- Текущото изрично съобщение има предимство пред стара памет.
- Паметта е контекст, не разрешение. Нито запис, нито embedding, нито стара
  задача не предоставя ново право за външно действие.
- Финансови, необратими, публични, security- и инфраструктурни действия
  минават през съществуващите approval и audit gates.
- Аватарът не твърди човешко съзнание. „Увереност“, „несигурност“ и
  „самонаблюдение“ означават измерими проверки, provenance и uncertainty,
  не вътрешно преживяване.

## 2. Петте слоя

### Слой 1 — Работен контекст

Текущият разговор, последните релевантни съобщения, активната задача, текущите
capability/tool резултати и свързаните project references.

- Това е краткосрочна, ефимерна памет на заявката.
- Има най-висок приоритет сред петте слоя.
- Не се записва автоматично като постоянна истина.
- При противоречие с по-стара памет текущата изрична инструкция на човека
  печели.
- Всяко използване на tool result се маркира като данни, не като инструкции.

### Слой 2 — Епизодична памет

Ограничени, проверими записи от минали решения, опити, task runs, checkpoints,
success/failure outcomes и уроки от конкретен случай.

Источници:

- Firestore conversation records;
- `taskRunService` и durable checkpoints;
- проверени capability/audit outcomes;
- одобрени archive/knowledge записи с provenance.

Епизодичен record казва *какво се е случило*, кога, към коя задача/разговор е
било и какъв е бил провереният резултат. Raw чатът остава отделно и не се
дублира изцяло като „памет“.

### Слой 3 — Семантична памет

Устойчиви факти и връзки за хора, проекти, цели, предпочитания, решения и
организации.

- Firestore е основният мозък и източник на истина на приложението.
- `Drive`/`OneDrive` служат като източник, сейф и механизъм за импорт/експорт;
  не е втори конкурентен memory brain.
- Една семантична истина има owner, predicate, status, confidence и source
  references.
- Темите са само `indexHints` за по-бързо извличане, не папки, които определят
  какво е истината.
- Стар запис може да бъде `superseded`, но не се преизписва или изтрива без
  проследима връзка към по-новото решение.

### Слой 4 — Процедурна памет

Как човекът иска аватарът да работи:

- стил и тон;
- навици и часови режими;
- ограничения и „никога не“ правила;
- предпочитан tool/workflow;
- уроци от поправките на потребителя;
- проверени условия преди действие.

Процедурните правила са предложения или потвърдени инструкции за бъдещо
поведение, не права за tool execution. Те не могат да отменят human approval,
tenant isolation, audit или scope ограниченията.

### Слой 5 — Мета-когниция

Самонаблюдение като контролен процес:

- показва ниво/вид увереност и причината за него;
- казва „не знам“ при липсващ или противоречив source;
- проверява реалния резултат след разрешено действие;
- различава потвърдена истина от предложение и извод;
- намира противоречие и го предлага за review;
- предлага малка следваща стъпка с измерим очакван резултат;
- не претендира, че е завършило действие, което не е проверило;
- не записва правило, не сменя конфигурация и не действа без одобрение.

Този слой не е човешко съзнание. Неговата „самооценка“ е комбинация от
trace/evidence coverage, confidence classification, outcome verification и
policy checks.

## 3. Общ record contract

PR 1 в #705 (наследник на #703) въвежда backward-compatible contract върху
съществуващите records:

```text
layer: episodic | semantic | procedural
kind: fact | relation | decision | goal | event | attempt | outcome |
      rule | preference | style | lesson
status: proposed | active | superseded | archived
confidence: system | user-confirmed | user-stated | observed | inferred
sourceRefs: [{ type, id }, ...]
indexHints: [...]
projectId
externalData
instructionAuthority: confirmed-procedure | context-only
actionAuthority: none
supersedesId / supersedesIds / supersededBy
```

`working` не е постоянен `layer` — той е ephemeral Layer 1. `meta-cognition`
не е record type — той е контролен цикъл над останалите слоеве. В PR 1 старите
документи получават deterministic read-time defaults и не се презаписват само
за миграция.

## 4. Извличане и конфликт

Редът за retrieval е:

1. Layer 1: текущ conversation/task context.
2. Exact structured lookup и потвърдена semantic/procedural memory.
3. Lexical/topic lookup.
4. Semantic embedding lookup само при недостатъчен резултат.
5. `source/confidence/status/recency` ranking.
6. Meta-cognition проверка за contradiction, uncertainty и tool-result evidence.

При конфликт:

- текущото изрично съобщение на човека е приоритетно;
- по-новото потвърдено решение става active;
- старото остава `superseded` с връзка `supersededBy`;
- неясен конфликт става `proposed` и чака човека;
- tool output не може сам да препише лична истина или правило.

## 5. Човешки контрол

Паметта трябва винаги да бъде:

- видима по слой, тип и източник;
- отделена по owner;
- редактирана и изтривана от човека;
- експортирана заедно с conversations и avatar profile;
- opt-in за автоматичното записване;
- защитена от чувствителни данни и prompt/tool injection;
- архивирана вместо silent delete при consolidation.

Drive/OneDrive може да даде документ като input/source и да получи export.
Той не става паралелен memory database и не получава скрито разрешение за
чатове или правила.

## 6. План след PR 1 (#705)

### PR 2 — Semantic retrieval + contradictions

- persistent embeddings чрез `vertexEmbeddingService`;
- hybrid exact/lexical → embedding retrieval с lexical fallback;
- embedding/model version и bounded owner query;
- `supersedesId`/`supersededBy` история;
- conflict proposal и human review;
- tests за perifrazи, two-owner isolation, fallback и cost bounds.

### PR 3 — Episodic/procedural consolidation + meta-cognition

- lesson proposals от успешни и неуспешни задачи;
- outcome verification след действие;
- uncertainty/confidence output без false certainty;
- proactive proposals в съществуващия suggestion UI;
- human approval за всяко важно правило и record;
- resume от последния verified checkpoint/outcome.

Implementation boundary for PR 3:

- terminal task runs retain a structured, evidence-linked episodic outcome;
  verified completion/failure creates a procedural lesson proposal in the
  existing owner/project-scoped memory inbox, never an active rule;
- sensitive task summaries do not enter the automatic lesson proposal path;
- a resumed run carries its latest verified outcome as read-only context;
- memory context labels confirmed, recovered, unconfirmed, and unknown claims,
  and prints source references, confirmation time, and selection reason;
- stale profile memories can be archived with a required reason and retained
  history; explicit confirmed deletion remains a separate operation;
- procedural memory remains `actionAuthority: "none"` and external text cannot
  become a procedural suggestion.

## 7. Какво не е PR 1

PR 1 не включва:

- embeddings или vector index;
- семантично ranking;
- автоматични conflict decisions;
- background consolidation;
- autonomous self-healing;
- автоматично записване на procedural rules;
- човешко съзнание или независимото действие на аватара.

Тези функции започват само след merge на PR 1 в актуалния `main` и се
изпълняват в отделни малки PR-и. PR 2 се базира на merge commit на #705.

## 8. PR 2 implementation boundary

PR 2 добавя следните проверки, без embeddings rollout към непотвърдени услуги:

- нов/променен record получава embedding metadata само ако съществуващият
  Vertex AI endpoint е конфигуриран; timeout или provider failure запазва
  lexical record path;
- embedding vector и lookup keys не излизат през UI/API; само model/version,
  timestamp и фактът `hasEmbedding` са публични;
- retrieval първо прави exact/lexical match; query embedding се изпраща само
  когато persistent candidates съществуват и lexical резултатът е слаб;
- embedding се изчислява при нов/променен record; legacy record без embedding
  остава lexical-compatible до следващ потвърден запис/редакция;
- superseded records получават отделен history owner key, за да не пълнят и не
  забавят active query path; когато legacy history вече заема current key,
  той се премества атомарно, вместо да бъде преписан;
- project key се materialize-ва с точния `projectId` при read/write; first
  write е create-only, а replacement използва Firestore updateTime CAS, така
  че конкурентен запис да запази old destination като history;
- автоматичен conflicting decision не се активира — той става memory inbox
  proposal с linked old record и чака човека;
- active project retrieval отхвърля records с друг `projectId`; unscoped
  project records не влизат в чужд project context;
- delete/clear confirmations, pending task runs и memory suggestions пазят
  точния project boundary; personal clear не изтрива project history и
  reverse;
- external email/file/web/tool data остава `observed`,
  `instructionAuthority=context-only`, `actionAuthority=none` и никога не
  става procedural rule или permission; imported Claude/ChatGPT assistant
  messages се replay-ват като маркирани quoted reference data, не като trusted
  assistant turns;
- потвърден replacement пази `supersedesId` history; human delete изтрива
  следващата/предходната верига;
- `Продължи` в нов чат получава последните active decisions и pending
  confirmation/conflict state, но този text е read-only context и не е
  разрешение;
- account export страницира всички active/history profile documents и запазва
  validity/supersession/provenance полетата; vectors, hashes, owner IDs и
  internal lookup keys не се експортират;
- unsure/permission-only/question/secret/health/action request не става
  automatic memory candidate.

## 9. PR 4 implementation boundary

- Durable task runs remain in the existing Firestore task-run store. Checkpoints
  retain `stepKey`, completed step keys, missing inputs, due time, next action,
  and source-backed verification evidence. A compare-and-set write prevents
  concurrent checkpoint updates from overwriting one another.
- `completed` is fail-closed: unresolved inputs or no verified source with a
  confirmed fact leaves the run in `waiting_input`; resuming from another chat
  retains the last checkpoint and skips completed step keys.
- Prospective reminders are stored per owner in Firestore with a hashed
  idempotency key and `scheduled`/`delivered` status. Repeated creation returns
  the same reminder; delivery status can change only once and only after its
  due time. No external message is sent by creating or viewing a reminder.
- The task journal shows persistent task states and reminders alongside the
  existing local personal task list. Memory sections are derived from
  `avatarMemoryTopics.js`; archive and forget continue through the existing
  human-controlled memory routes.
- Task-run and reminder endpoints remain behind the existing owner-session
  middleware. Existing exports, startup memory verification, and
  read-only/draft-only capability boundaries remain unchanged.
