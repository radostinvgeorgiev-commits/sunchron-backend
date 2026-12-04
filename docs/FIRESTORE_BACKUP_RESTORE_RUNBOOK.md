# Firestore backup/restore runbook (isolated test)

Този runbook е за **изолиран restore тест**. Не прави автоматични write
операции. Реалният restore се стартира ръчно след изрично разрешение.

## 0) Read-only precheck (задължително)

```bash
curl --silent --show-error https://novariumai.com/health/backups
npm run gcp:verify:backups:readonly
```

Очакване: `readOnlyCheck=true`, `restoreTested=false`, `provesRestore=false`.
Това доказва само read-only статус, не реално възстановяване.

Сървърът чете само графика на архивите (`backupSchedules`) и списъка с
архиви (`locations/-/backups`) на Firestore Admin API. `status=verified` и
HTTP 200 значат: има дневен или седмичен график и готов архив на базата,
по-нов от 36 часа (дневен) или 8 дни (седмичен); `latestBackupAt` казва
кога е. `status=scheduled` и HTTP 200 значат: графикът е включен до 36 часа
(дневен) или 8 дни (седмичен) и първият архив още предстои
(`firstBackupPending=true`). `retentionDays` е колко дни се пазят архивите, а
`pointInTimeRecovery` дали е включено възстановяване към минал момент (PITR).
Иначе HTTP 503 с `errorCode`:

- `FIRESTORE_BACKUP_SCHEDULE_MISSING` — няма график за архиви;
- `FIRESTORE_BACKUP_NOT_FOUND` — графикът е по-стар от 36 часа / 8 дни и
  още няма готов архив;
- `FIRESTORE_BACKUP_STALE` — последният архив е по-стар от позволеното;
- `FIRESTORE_BACKUP_PERMISSION_DENIED` — профилът на Cloud Run няма
  `datastore.backupSchedules.list` и `datastore.backups.list` (промяна на
  права само след „да“ от собственика).

## 1) Подготовка на изолиран restore тест

1. Избери отделна test база/проект (никога production `(default)` база).
2. Създай временен bucket/prefix за export artifacts.
3. Ограничи IAM до конкретния оператор и конкретните ресурси.
4. Определи exact test window и cleanup owner.

## 2) Очаквани разходи (преди старт)

Планирай бюджет за:

- Firestore backup/export storage (GB за времето до cleanup);
- Firestore restore writes/index updates в test средата;
- Cloud Storage съхранение и евентуален междурегионален трафик.

Преди теста изчисли оценка по текущия ценови лист на Firestore и Cloud Storage
за точния регион и обем. Без одобрен budget тестът не стартира.

## 3) Изпълнение на restore теста (manual only)

1. Вземи snapshot/export от текущия backup план.
2. Restore към изолираната test база.
3. Изпълни read-only smoke:
   - document count срещу очаквания baseline;
   - произволна семплирана проверка на основни колекции;
   - `/health`, `/health/ready`, `/health/storage-report` в test средата.
4. Запиши evidence: timestamp, source backup, target база, резултат.

## 4) Cleanup (задължително)

1. Изтрий restore-натите test данни или цялата test база.
2. Изтрий временния bucket/prefix с export artifacts.
3. Върни временните IAM роли/достъпи.
4. Потвърди, че няма останали ресурси с активен cost.

## 5) Acceptance update

След успешен изолиран тест обнови оперативната документация:

- дата и owner на последния restore test;
- използван backup source;
- доказан recovery outcome;
- потвърден cleanup.
