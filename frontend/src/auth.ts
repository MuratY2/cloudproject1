import { InteractionRequiredAuthError, PublicClientApplication, type AccountInfo } from '@azure/msal-browser';

/** Values written to config.js at deploy time (none of them are secrets). */
export interface AppConfig {
  readonly apiBase: string;
  readonly auth:
    | { readonly mode: 'entra'; readonly tenantId: string; readonly clientId: string }
    | { readonly mode: 'local'; readonly token: string };
  readonly gaMeasurementId?: string;
}

declare global {
  interface Window {
    APP_CONFIG?: AppConfig;
    appAuth?: { getToken(): Promise<string | null>; signOut(): Promise<void> };
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __gaClientId?: string;
  }
}

const byId = (id: string) => document.getElementById(id);

function startAnalytics(measurementId: string | undefined): void {
  if (!measurementId || !/^G-[A-Z0-9]{4,20}$/.test(measurementId)) return;
  window.dataLayer = window.dataLayer ?? [];
  window.gtag = function gtag() { window.dataLayer!.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', measurementId);
  window.gtag('get', measurementId, 'client_id', (id: unknown) => { if (typeof id === 'string') window.__gaClientId = id; });
  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
  document.head.appendChild(script);
}

function showAccount(account: AccountInfo | null): void {
  const line = byId('account-line');
  const signOut = byId('signout-btn');
  if (line) line.textContent = account ? `Signed in as ${account.name || account.username}` : '';
  if (signOut) signOut.hidden = !account;
}

function showGate(visible: boolean, error = ''): void {
  const gate = byId('signin-gate');
  if (gate) gate.hidden = !visible;
  const message = byId('signin-error');
  if (message) message.textContent = error;
}

async function startEntra(config: { tenantId: string; clientId: string }): Promise<void> {
  const scopes = [`api://${config.clientId}/access_as_user`];
  const msal = new PublicClientApplication({
    auth: {
      clientId: config.clientId,
      authority: `https://login.microsoftonline.com/${config.tenantId}`,
      redirectUri: window.location.origin + '/',
      postLogoutRedirectUri: window.location.origin + '/',
    },
    cache: { cacheLocation: 'sessionStorage' },
  });
  const ready = (async () => {
    await msal.initialize();
    const result = await msal.handleRedirectPromise();
    const account = result?.account ?? msal.getAllAccounts()[0] ?? null;
    if (account) msal.setActiveAccount(account);
    if (result?.account) window.gtag?.('event', 'login', { method: 'Microsoft Entra ID' });
    return account;
  })();

  window.appAuth = {
    async getToken() {
      const account = await ready;
      if (!account) { showGate(true); return null; }
      try {
        return (await msal.acquireTokenSilent({ scopes, account })).accessToken;
      } catch (error) {
        if (error instanceof InteractionRequiredAuthError) { await msal.acquireTokenRedirect({ scopes, account }); return null; }
        throw error;
      }
    },
    async signOut() {
      const account = await ready;
      await msal.logoutRedirect(account ? { account } : {});
    },
  };

  byId('signin-btn')?.addEventListener('click', () => {
    msal.loginRedirect({ scopes }).catch(error => showGate(true, `Sign-in failed: ${error instanceof Error ? error.message : String(error)}`));
  });
  byId('signout-btn')?.addEventListener('click', () => { void window.appAuth?.signOut(); });

  try {
    const account = await ready;
    showAccount(account);
    showGate(!account);
  } catch (error) {
    showGate(true, `Sign-in failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const config = window.APP_CONFIG;
startAnalytics(config?.gaMeasurementId);
if (!config) {
  showGate(true, 'Missing config.js: this deployment is not configured.');
} else if (config.auth.mode === 'local') {
  const token = config.auth.token;
  window.appAuth = { getToken: async () => token, signOut: async () => {} };
  showAccount({ name: 'Local development', username: 'local' } as AccountInfo);
} else {
  void startEntra(config.auth);
}
