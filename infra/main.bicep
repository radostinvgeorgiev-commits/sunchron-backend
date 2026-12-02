targetScope = 'resourceGroup'

@description('Azure region for all resources.')
param location string = 'westeurope'

@description('Short lower-case project prefix.')
@minLength(3)
@maxLength(18)
param namePrefix string = 'novarium'

@description('Deployment environment.')
@allowed([
  'staging'
  'production'
])
param environment string = 'staging'

@description('Container image, including immutable tag or digest.')
param containerImage string

@description('Public origin served by the application.')
param publicOrigin string = 'https://staging.novariumai.com'

@description('Microsoft Foundry project endpoint.')
param foundryProjectEndpoint string

@description('Microsoft Foundry deployment name.')
param foundryModelDeployment string

@description('Microsoft-owned Foundry catalog ID.')
@allowed([
  'Phi-4'
  'Phi-4-mini-instruct'
  'Phi-4-mini-reasoning'
  'Phi-4-multimodal-instruct'
  'Phi-4-reasoning'
])
param foundryModelCatalogId string = 'Phi-4'

@description('Conservative USD reservation for every Foundry request.')
param foundryReservationUsdPerCall string = '0.1'

@description('Microsoft Foundry account name in this resource group, for the model-use role assignment.')
param foundryAccountName string

@description('Microsoft Entra External ID authority.')
param entraExternalAuthority string

@description('Microsoft Entra External ID application client ID.')
param entraExternalClientId string

@description('Primary owner stable ID used by existing imported data.')
param memoryOwnerId string = 'primary-user'

@secure()
@description('Application session-encryption key. Stored only in Key Vault.')
param sessionEncryptionKey string

@minValue(0)
@maxValue(2)
param minReplicas int = 0

@minValue(1)
@maxValue(10)
param maxReplicas int = 2

var suffix = uniqueString(resourceGroup().id, namePrefix, environment)
var cleanPrefix = toLower(replace(namePrefix, '-', ''))
var identityName = '${namePrefix}-${environment}-identity'
var containerAppName = '${namePrefix}-${environment}-app'
var containerEnvironmentName = '${namePrefix}-${environment}-env'
var logAnalyticsName = '${namePrefix}-${environment}-logs'
var registryName = take('${cleanPrefix}${environment}${suffix}', 50)
var cosmosAccountName = take('${cleanPrefix}-${environment}-${suffix}', 44)
var cosmosDatabaseName = 'novarium'
var cosmosContainerName = 'documents'
var storageAccountName = take('${cleanPrefix}${environment}${suffix}', 24)
var blobContainerName = 'novarium-files'
var keyVaultName = take('${cleanPrefix}-${environment}-${suffix}', 24)
var tags = {
  application: 'NOVARIUM AI'
  environment: environment
  managedBy: 'bicep'
}

resource managedIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: identityName
  location: location
  tags: tags
}

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsName
  location: location
  tags: tags
  properties: {
    retentionInDays: 30
    sku: {
      name: 'PerGB2018'
    }
    features: {
      enableLogAccessUsingOnlyResourcePermissions: true
    }
  }
}

resource containerRegistry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: registryName
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false
    publicNetworkAccess: 'Enabled'
  }
}

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: keyVaultName
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      name: 'standard'
      family: 'A'
    }
    enableRbacAuthorization: true
    enablePurgeProtection: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 30
    publicNetworkAccess: 'Enabled'
  }
}

resource sessionEncryptionSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'user-session-encryption-key'
  properties: {
    value: sessionEncryptionKey
    contentType: 'text/plain'
  }
}

resource storageAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: {
    name: 'Standard_LRS'
  }
  properties: {
    supportsHttpsTrafficOnly: true
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    publicNetworkAccess: 'Enabled'
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storageAccount
  name: 'default'
  properties: {
    deleteRetentionPolicy: {
      enabled: true
      days: 7
    }
    containerDeleteRetentionPolicy: {
      enabled: true
      days: 7
    }
  }
}

resource blobContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: blobContainerName
  properties: {
    publicAccess: 'None'
  }
}

resource cosmosAccount 'Microsoft.DocumentDB/databaseAccounts@2024-11-15' = {
  name: cosmosAccountName
  location: location
  tags: tags
  kind: 'GlobalDocumentDB'
  properties: {
    databaseAccountOfferType: 'Standard'
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
    capabilities: [
      {
        name: 'EnableServerless'
      }
    ]
    consistencyPolicy: {
      defaultConsistencyLevel: 'Session'
    }
    locations: [
      {
        locationName: location
        failoverPriority: 0
        isZoneRedundant: false
      }
    ]
    backupPolicy: {
      type: 'Periodic'
      periodicModeProperties: {
        backupIntervalInMinutes: 240
        backupRetentionIntervalInHours: 192
        backupStorageRedundancy: 'Local'
      }
    }
  }
}

resource cosmosDatabase 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases@2024-11-15' = {
  parent: cosmosAccount
  name: cosmosDatabaseName
  properties: {
    resource: {
      id: cosmosDatabaseName
    }
  }
}

resource cosmosContainer 'Microsoft.DocumentDB/databaseAccounts/sqlDatabases/containers@2024-11-15' = {
  parent: cosmosDatabase
  name: cosmosContainerName
  properties: {
    resource: {
      id: cosmosContainerName
      partitionKey: {
        paths: [
          '/partition'
        ]
        kind: 'Hash'
        version: 2
      }
      indexingPolicy: {
        automatic: true
        indexingMode: 'consistent'
        includedPaths: [
          {
            path: '/*'
          }
        ]
      }
    }
  }
}

var roleAcrPull = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '7f951dda-4ed3-4680-a7ca-43fe172d538d')
var roleKeyVaultSecretsUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var roleStorageBlobDataContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')

resource acrPullRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(containerRegistry.id, managedIdentity.id, roleAcrPull)
  scope: containerRegistry
  properties: {
    principalId: managedIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleAcrPull
  }
}

resource keyVaultSecretsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(keyVault.id, managedIdentity.id, roleKeyVaultSecretsUser)
  scope: keyVault
  properties: {
    principalId: managedIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

resource storageBlobRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storageAccount.id, managedIdentity.id, roleStorageBlobDataContributor)
  scope: storageAccount
  properties: {
    principalId: managedIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleStorageBlobDataContributor
  }
}

resource cosmosDataRole 'Microsoft.DocumentDB/databaseAccounts/sqlRoleAssignments@2024-11-15' = {
  parent: cosmosAccount
  name: guid(cosmosAccount.id, managedIdentity.id, 'built-in-data-contributor')
  properties: {
    principalId: managedIdentity.properties.principalId
    roleDefinitionId: '${cosmosAccount.id}/sqlRoleDefinitions/00000000-0000-0000-0000-000000000002'
    scope: cosmosAccount.id
  }
}

resource foundryAccount 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = if (!empty(foundryAccountName)) {
  name: foundryAccountName
}

resource foundryModelRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(foundryAccountName)) {
  name: guid(resourceGroup().id, foundryAccountName, managedIdentity.id, 'cognitive-services-openai-user')
  scope: foundryAccount
  properties: {
    principalId: managedIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd')
  }
}

resource containerEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: containerEnvironmentName
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

resource containerApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: containerAppName
  location: location
  tags: tags
  dependsOn: [
    acrPullRole
    keyVaultSecretsRole
    cosmosDataRole
    storageBlobRole
    foundryModelRole
  ]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${managedIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerEnvironment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'http'
        allowInsecure: false
      }
      registries: [
        {
          server: containerRegistry.properties.loginServer
          identity: managedIdentity.id
        }
      ]
      secrets: [
        {
          name: 'user-session-encryption-key'
          identity: managedIdentity.id
          keyVaultUrl: '${keyVault.properties.vaultUri}secrets/user-session-encryption-key'
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'novarium'
          image: containerImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '8080' }
            { name: 'PUBLIC_ORIGIN', value: publicOrigin }
            { name: 'MICROSOFT_ONLY_RUNTIME', value: 'on' }
            { name: 'PERSISTENCE_BACKEND', value: 'cosmos' }
            { name: 'MEMORY_BACKEND', value: 'cosmos' }
            { name: 'AUTH_BACKEND', value: 'entra-external-id' }
            { name: 'AI_CORE_PROVIDER', value: 'foundry' }
            { name: 'AZURE_CLIENT_ID', value: managedIdentity.properties.clientId }
            { name: 'COSMOS_DB_ENDPOINT', value: cosmosAccount.properties.documentEndpoint }
            { name: 'COSMOS_DB_DATABASE_ID', value: cosmosDatabaseName }
            { name: 'COSMOS_DB_CONTAINER_ID', value: cosmosContainerName }
            { name: 'AZURE_STORAGE_ACCOUNT_URL', value: storageAccount.properties.primaryEndpoints.blob }
            { name: 'AZURE_STORAGE_CONTAINER', value: blobContainerName }
            { name: 'FOUNDRY_PROJECT_ENDPOINT', value: foundryProjectEndpoint }
            { name: 'FOUNDRY_MODEL_DEPLOYMENT', value: foundryModelDeployment }
            { name: 'FOUNDRY_MODEL_CATALOG_ID', value: foundryModelCatalogId }
            { name: 'FOUNDRY_RESERVATION_USD_PER_CALL', value: foundryReservationUsdPerCall }
            { name: 'ENTRA_EXTERNAL_AUTHORITY', value: entraExternalAuthority }
            { name: 'ENTRA_EXTERNAL_CLIENT_ID', value: entraExternalClientId }
            { name: 'MEMORY_OWNER_ID', value: memoryOwnerId }
            { name: 'USER_REGISTRATION_MODE', value: 'public' }
            { name: 'USER_SESSION_ENCRYPTION_KEY', secretRef: 'user-session-encryption-key' }
          ]
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/health'
                port: 8080
              }
              initialDelaySeconds: 10
              periodSeconds: 10
              failureThreshold: 10
            }
            {
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 8080
              }
              periodSeconds: 30
              failureThreshold: 5
            }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [
          {
            name: 'http-concurrency'
            http: {
              metadata: {
                concurrentRequests: '10'
              }
            }
          }
        ]
      }
    }
  }
}

output containerAppFqdn string = containerApp.properties.configuration.ingress.fqdn
output containerRegistryLoginServer string = containerRegistry.properties.loginServer
output managedIdentityClientId string = managedIdentity.properties.clientId
output cosmosEndpoint string = cosmosAccount.properties.documentEndpoint
output storageAccountUrl string = storageAccount.properties.primaryEndpoints.blob
