# Deployment readiness checklist

Този checklist се използва преди merge към `main` и преди production deployment.
Той не стартира deployment сам по себе си.

## 1. Source of truth

- Repository: `radostinvgeorgiev-commits/sunchron-backend`.
- Release branch: отделен branch, не директен commit към `main`.
- Canonical site: `https://novariumai.com`; `cloudaicore.com` е старо име с
  path-aware redirect-и и API/OAuth/session изключения.
- Runtime: Cloud Run.
- Storage: Firestore за памет и operational state.
- Auth: Identity Platform.
- MCP endpoint: `https://novariumai.com/mcp`.
- AI providers: приложението има Google/Vertex, OpenAI, Claude и Grok адаптери;
  source fallback-ът на `AI_CORE_PROVIDER` е Gemini. Активният production
  provider се доказва чрез health/status; Claude е текущият code-task
  изпълнител през branch/PR поток, ако е конфигуриран.

## 2. Преди merge

- [ ] PR diff е прегледан.
- [ ] Няма secret стойности в diff-а.
- [ ] `npm test` минава.
- [ ] `git diff --check` минава.
- [ ] Няма промяна на production secrets.
- [ ] Няма direct push към `main`.
- [ ] Няма нов външен side effect без owner confirmation gate.
- [ ] Отворените PR-и са проверени за конфликт или дублиране.

## 3. Production health преди deployment

- [ ] `GET https://cloudaicore.com/health` връща `ok`.
- [ ] `/health` връща exact SHA, който съвпада с expected release commit.
- [ ] `GET https://cloudaicore.com/health/ready` връща `ready`.
- [ ] `GET https://cloudaicore.com/health/storage-report` показва healthy Firestore.
- [ ] Identity Platform health е healthy.
- [ ] MCP/OAuth endpoint е reachable.
- [ ] AI provider report показва очакваните configured/unconfigured състояния за
      Claude, OpenAI, Gemini, Grok и кодовия агент (Claude).

## 4. Acceptance преди deployment

- [ ] A1: стабилен owner разговор е проверен в browser.
- [ ] A2: memory lifecycle е проверен с тестов факт и отделни потвърждения.
- [ ] A3: неразрешено действие се отказва без външен side effect.
- [ ] A4: разрешено действие спира на confirmation gate, изпълнява се след точно
      потвърждение и audit read връща проверим запис.
- [ ] A5: staging fault injection доказва контролирана грешка и възстановяване.
- [ ] Claude acceptance: заявка през Claude/OAuth стига до NovariumAI, без да
      променя чужди grants.
- [ ] Код acceptance (Claude): ако е enabled, code task подготвя branch/PR и не променя
      `main` без owner approval.

## 5. След deployment

- [ ] `/health` връща новия exact SHA.
- [ ] `/health/ready` остава `ready`.
- [ ] `/health/storage-report` остава healthy.
- [ ] Production smoke е зелен.
- [ ] Browser smoke: сайтът зарежда, AI разговорът отговаря, Council режимът не
      губи наличните отговори при частичен provider failure.
- [ ] Ако има проблем, използвай `OPERATIONS_RUNBOOK.md` за rollback.

## 6. Блокиращи условия

Deployment не се прави, ако има поне едно от следните:

- exact SHA не съвпада;
- health или ready не минава;
- storage-report не е healthy;
- има failing CI;
- има secret в diff-а;
- A4 audit read остава непроверен;
- A5 recovery остава само локално проверен;
- Claude или кодовият агент са показани като готови без реална конфигурация и тест;
- owner не е дал отделно потвърждение за merge/deploy.

## 7. Яснота в документацията

- [ ] Активните docs не представят `synchron.foundation`, OpenSearch или
      Supabase като текуща production истина.
- [ ] Legacy/архивните контексти са отделени в migration/archive документация.
- [ ] Ако нещо не е доказано, е отбелязано като недоказано, а не като факт.
