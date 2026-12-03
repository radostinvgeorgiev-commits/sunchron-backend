const SCOPES_READ = [
  'https://graph.microsoft.com/Mail.Read',
  'https://graph.microsoft.com/Calendars.Read',
  'https://graph.microsoft.com/Files.Read'
];

const SCOPES_WRITE = [
  'https://graph.microsoft.com/Mail.Send',
  'https://graph.microsoft.com/Calendars.ReadWrite',
  'https://graph.microsoft.com/Files.ReadWrite'
];

export function getM365Config(env = process.env) {
  const clientId = env.MS_CLIENT_ID;
  const tenant = env.MS_TENANT_ID || 'common';
  const redirectUri = env.MS_REDIRECT_URI || 'https://novariumai.com/auth/m365/callback';

  if (!clientId) {
    return {
      enabled: false,
      reason: 'MS_CLIENT_ID missing',
      failClosed: true
    };
  }

  return {
    enabled: true,
    clientId,
    tenant,
    redirectUri,
    authority: `https://login.microsoftonline.com/${tenant}`,
    scopesRead: SCOPES_READ.slice(),
    scopesWrite: SCOPES_WRITE.slice()
  };
}

export function buildM365AuthUrl(config, state) {
  if (!config || !config.enabled) {
    throw new Error('M365 connector is not configured');
  }
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: config.redirectUri,
    response_mode: 'query',
    scope: [...config.scopesRead, 'offline_access'].join(' '),
    state: state || crypto.randomUUID()
  });
  return `${config.authority}/oauth2/v2.0/authorize?${params.toString()}`;
}

export function evaluateM365Action(actionKind) {
  const readActions = ['read-mail', 'read-calendar', 'read-files', 'list'];
  const writeActions = ['send-mail', 'create-event', 'write-file', 'delete'];

  if (readActions.includes(actionKind)) return 'allow';
  if (writeActions.includes(actionKind)) return 'confirm';
  return 'confirm'; // fail-closed
}
