# Microsoft staging infrastructure

`main.bicep` is an opt-in, isolated Azure staging template. It does not deploy
by itself and is not a production-cutover declaration.

## Resources

- Azure Container Apps, scale-to-zero staging configuration.
- Azure Container Registry Basic for immutable application images.
- Azure Cosmos DB for NoSQL in serverless mode. The initial template uses one
  `/partition` value so existing multi-document CAS writes remain atomic in the
  low-cost staging footprint; owner-aware repartitioning is required before
  high-volume production acceptance.
- Azure Blob Storage with public access and shared-key authentication disabled.
- Azure Key Vault with RBAC and the session-encryption key stored as a secret.
- Log Analytics with 30-day retention.
- One user-assigned Managed Identity with least-privilege data-plane roles.

The Container App starts in `MICROSOFT_ONLY_RUNTIME=on`, Entra External ID,
Cosmos DB and Microsoft Foundry mode. Google, OpenAI, Anthropic and xAI runtime
providers are blocked rather than assumed to be absent.

## Required external configuration

These resources must already exist and be separately approved:

1. A Microsoft Foundry project containing a permitted Microsoft-owned `Phi`
   model deployment.
2. A Microsoft Entra External ID tenant and public-client application with the
   exact staging callback URI.
3. The Container Apps managed identity needs the expected model-use role in the
   Foundry account. The template assigns Cognitive Services OpenAI User when
   `foundryAccountName` is in the same resource group.

## First deployment

Install/sign in to the Azure CLI, select the intended subscription, then run
from an operator terminal:

```bash
az group create --name <staging-resource-group> --location westeurope

read -r -s -p 'New session encryption key: ' SESSION_KEY
echo

az deployment group create \
  --resource-group <staging-resource-group> \
  --template-file infra/main.bicep \
  --parameters \
    containerImage='<registry>.azurecr.io/novarium:<immutable-sha>' \
    foundryProjectEndpoint='https://<account>.services.ai.azure.com/api/projects/<project>' \
    foundryModelDeployment='<deployment>' \
    foundryAccountName='<foundry-account>' \
    entraExternalAuthority='https://<tenant>.ciamlogin.com/<tenant-id>/v2.0' \
    entraExternalClientId='<application-client-id>' \
    sessionEncryptionKey="${SESSION_KEY}"

unset SESSION_KEY
```

No cloud secret belongs in GitHub, the image, the Bicep file or a workflow
input. The GitHub `azure-staging.yml` workflow uses federation/OIDC and only
updates an already-created isolated staging app.

## Data dry-run

Create a read-only Firestore JSONL export through the existing Google service
identity:

```bash
GOOGLE_CLOUD_PROJECT='<source-project>' \
node scripts/exportFirestoreDocuments.js --output=export.jsonl
```

Use `--collections=collection-a,collection-b` for a bounded rehearsal. The
file contains one record per Firestore document:

```json
{"collection":"synchron-profile-memory-v1","id":"document-id","data":{"ownerId":"user","fact":"example"}}
```

Run verification first:

```bash
PERSISTENCE_BACKEND=cosmos \
COSMOS_DB_ENDPOINT='https://<account>.documents.azure.com' \
node scripts/importCosmosDocuments.js export.jsonl
```

The actual import is create-only and requires a second explicit gate:

```bash
ALLOW_COSMOS_IMPORT=on node scripts/importCosmosDocuments.js export.jsonl --apply
```

The script refuses target checksum mismatches and never overwrites an existing
document. Export generation remains read-only until the source count/owner
mapping and Firestore backup have been approved.

## Cost and production gates

- Validate the region's ACR, Container Apps, Cosmos serverless, Blob, Key Vault,
  Log Analytics and Foundry prices in Azure Cost Management before deployment.
- Configure a resource-group budget and owner alert before the first model
  request.
- Do not add custom DNS or production secrets to staging.
- Production requires data count/checksum validation, Entra account linking,
  a successful backup/restore drill, Microsoft-only smoke tests and an explicit
  owner cutover approval.
