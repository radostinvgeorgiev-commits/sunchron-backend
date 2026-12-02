# Решение за Microsoft agent runtime

**Статус:** техническо решение за staging; не е production acceptance.

## Резултат

Текущият детерминистичен **Task Orchestrator → Capability Engine → Tool
Registry** остава управляващ слой. Microsoft Foundry се добавя като model и
agent backend, но разрешенията, tenant isolation, confirmation gate, audit и
USD reservations остават в приложението. Това запазва вече работещите
capabilities и позволява последователна миграция.

## Сравнение

| Кандидат | Node.js готовност | Microsoft-only модел | Managed Identity | Решение |
|---|---|---|---|---|
| Microsoft Agent Framework JS | Пакетът е `0.0.1-beta`, публикацията е означена „In Development“ | Изисква допълнителна проверка по модел | Изисква отделна auth интеграция | **Не за production** |
| GitHub Copilot SDK | Актуален Node SDK, но отделен runtime и Copilot entitlement/BYOK | Copilot list включва външни доставчици; BYOK документацията поддържа само API ключове, не Managed Identity | Не за текущия BYOK flow | **Само developer environment; не е product runtime** |
| Microsoft Foundry Agent Service / Projects SDK | Официалният `@azure/ai-projects` е наличен за Node | Fail-closed allowlist за Microsoft `Phi` catalog entries | `DefaultAzureCredential` + Managed Identity | **Избран staging backend** |

Copilot остава главната среда за разработка. Това не означава, че Copilot
subscription автоматично разрешава безплатно consumer inference или че
потребителският агент може да ползва произволен Copilot model.

## Измерими PoC критерии

1. Два независими user contexts не могат да четат чужди memory/tool records.
2. `capability.execute` изпълнява само регистриран tool с текущата policy.
3. Финансово, необратимо или security-чувствително действие изисква approval.
4. AI отказ/timeout връща контролирана грешка; task checkpoint остава
   възобновим.
5. Всеки платен Foundry call е резервиран преди network I/O, включително owner
   contexts.
6. MCP tool може да бъде открит и извикан само с валиден OAuth scope.
7. Резултатите се записват с owner, task, model, reservation и последваща
   проверка, без чувствителни данни.

## Граници

- Agent Skills, използвани от Copilot при разработка, не са автоматично
  runtime plugin-и на потребителската платформа.
- Runtime MCP servers/skills преминават през каталог, version/license/security
  check, least-privilege manifest и approval.
- Copilot SDK не се добавя като dependency, докато няма Microsoft Foundry flow
  без API ключ и гаранция, че model catalog остава Microsoft-owned.
- Microsoft Agent Framework JS се преоценява, когато има production-grade
  Node.js release, migration path и security update policy.

## Предложения

### Задължителни

- Foundry model allowlist и USD hard gate — защитава бюджета; без нов Azure
  SKU, с нисък runtime риск.
- Managed Identity и Entra External ID — премахва persistent provider keys;
  изисква One-time Entra/role assignment.
- Durable task checkpoints — вече съществуват; Cosmos adapter трябва да премине
  migration и resume acceptance.

### Препоръчителни

- Добавяне на Foundry hosted agent само за контролирани research/document
  workflows. Полза: managed lifecycle/telemetry. Ресурс: отделен Foundry
  agent/connection. Риск: hosting/model цена и data boundary.
- Microsoft Graph delegated connectors за OneDrive, Outlook и Calendar.
  Полза: замяна на Google Workspace. Риск: consent complexity.

### Бъдещи

- Copilot SDK runtime при условията по-горе, ако въведе Entra/Managed Identity
  и строг model filtering.
- Self-healing router за multiple Microsoft-owned Phi deployments след реални
  latency/quality/cost измервания, без fan-out на всяка заявка.

## Проверени източници

- Microsoft Foundry JavaScript SDK:
  `https://learn.microsoft.com/javascript/api/overview/azure/ai-projects-readme`
- Microsoft Agent Framework JS package:
  `https://www.npmjs.com/package/@microsoft/agent-framework`
- Microsoft/GitHub Copilot SDK:
  `https://github.com/github/copilot-sdk`
- Пакетни версии към 2026-12-02: `@azure/ai-projects` 2.11.0,
  `@github/copilot-sdk` 1.0.34, `@microsoft/agent-framework` 0.0.1-beta.
