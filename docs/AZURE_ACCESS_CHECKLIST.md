# Какво трябва да подготви собственикът

Съобщението в Azure Portal: „To view Service Health events, users must have
the `reader` role on a subscription“ означава, че текущият потребител вижда
портала, но няма дори read access до subscription. Браузърната сесия не дава
access на GitHub Actions или на agent средата.

## 1. Изолиран staging subscription/resource group

Създай или избери отделен resource group за:

```text
novarium-microsoft-staging
```

Не ползвай текущия production resource group. На техническия workflow identity
дай:

| Роля | Scope | Причина |
|---|---|---|
| Reader | subscription | read-only inventory и Service Health |
| Contributor | staging resource group | създаване/обновяване на staging ресурси |
| Role Based Access Control Administrator | staging resource group | role assignments за Container App Managed Identity |
| AcrPush | staging ACR | immutable image push от GitHub Actions |

Role assignment за RBAC Administrator е необходим, защото Bicep прилага
least-privilege роли към Managed Identity. Ако ролята е изрично неприемлива,
deployment блокира; не използвай secrets като workaround.

## 2. GitHub OIDC, без client secret

В Entra External/organizational tenant:

1. Създай application/service principal само за
   `radostinvgeorgiev-commits/sunchron-backend`.
2. Добави Federated Identity Credential за GitHub environment
   `azure-staging`.
3. Дай ролите по-горе на този principal.
4. В GitHub repository Environment `azure-staging` добави като variables
   (не secrets):
   - `AZURE_CLIENT_ID`
   - `AZURE_TENANT_ID`
   - `AZURE_SUBSCRIPTION_ID`
5. Включи required reviewer approval за environment-а.

Не изпращай client secret, subscription key, Azure token, парола, GitHub PAT
или Entra refresh token.

## 3. Microsoft Entra External ID

Създай External ID tenant/public-client application за сайта и запиши само
non-secret стойностите:

- `ENTRA_EXTERNAL_AUTHORITY`
- `ENTRA_EXTERNAL_CLIENT_ID`

Redirect URI за staging:

```text
https://<staging-origin>/api/auth/microsoft/callback
```

Production redirect URI за `novariumai.com` се добавя при cutover, не от
разрешаването на staging.

## 4. Microsoft Foundry

Създай или избери project и Microsoft-owned Phi deployment. Нужни са само:

- `FOUNDRY_PROJECT_ENDPOINT`
- `FOUNDRY_MODEL_DEPLOYMENT`
- `FOUNDRY_MODEL_CATALOG_ID=Phi-4`
- текущата цена/limits на deployment-а

Managed Identity на Container App получава model-use role през Bicep. Не се
добавя Foundry API key.

## 5. Ценово одобрение

Преди първото `az deployment group create` се дават:

- регион;
- Azure subscription и resource group;
- проверима оценка от Azure Pricing Calculator/Cost Management;
- resource-group budget и alert;
- максимален месечен AI spend ($10 target);
- потвърждение, че production домейните не се превключват.

До тези стъпки agent work остава в `migration/microsoft-platform`; не се
създават платени ресурси, не се местят данни и Google production остава
непроменен.
