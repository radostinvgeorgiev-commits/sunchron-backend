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

PR 1 в #703 въвежда backward-compatible contract върху съществуващите records:

```text
layer: episodic | semantic | procedural
kind: fact | relation | decision | goal | event | attempt | outcome |
      rule | preference | style | lesson
status: proposed | active | superseded | archived
confidence: system | user-confirmed | user-stated | observed | inferred
sourceRefs: [{ type, id }, ...]
indexHints: [...]
supersedesId / supersededBy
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

## 6. План след #703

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

## 7. Какво не е PR 1

PR 1 не включва:

- embeddings или vector index;
- семантично ranking;
- автоматични conflict decisions;
- background consolidation;
- autonomous self-healing;
- автоматично записване на procedural rules;
- човешко съзнание или независимото действие на аватара.

Тези функции започват само след явното потвърждение, че #703 е слят в
актуалния `main`, и се изпълняват в отделни малки PR-и.
