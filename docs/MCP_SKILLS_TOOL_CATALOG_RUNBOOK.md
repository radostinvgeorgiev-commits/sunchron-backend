# MCP/Skills Tool Catalog Runbook (Task 7 readiness)

## Какво добавихме

- `skillCatalogService` вече чете и нормализира допълнителни метаданни от `SKILL.md` frontmatter:
  - `version`
  - `license`
  - `cost`
  - `permissions`
  - `dependencies`
- `toolRegistry` връща единен каталог за всеки инструмент с:
  - `description`, `version`, `license`, `cost`
  - `permissions` + огледално поле `rights`
  - `dependencies`
  - текущо runtime състояние (`enabled`, `healthStatus`, runtime availability в MCP/health отговорите)
- Read-only endpoint-ите вече излагат метаданните без секрети:
  - `GET /health/integrations`
  - MCP `list_available_capabilities`
  - `GET /api/tools/check`

## Автоматични предложения за липсващ инструмент (с одобрение)

`toolLiveCheckService` генерира `suggestions` при неуспешна live проверка:

- предложенията са **само read-only сигнал**;
- всяко предложение е маркирано с `requiresApproval: true`;
- няма автоматично инсталиране/включване/платени операции;
- предложението съдържа зависимостта и кратка стъпка за ръчно одобрено действие.

Формат (пример):

```json
{
  "id": "suggest-google-cloud-read",
  "toolId": "google-cloud-read",
  "dependency": "google-cloud-runtime",
  "reason": "Google Cloud не отговори.",
  "requiresApproval": true,
  "proposedAction": "Провери Cloud Run средата и Firestore достъпа в Google Cloud."
}
```

## Ограничения

- Това не променя API договорите за съществуващите полета; добавя само нови read-only полета.
- Не стартираме shell/инсталации/скъпи cloud операции автоматично.
- Не се извеждат токени, secret стойности или лични данни.
