import { CacheLookupPolicy, InteractionRequiredAuthError, PublicClientApplication } from '@azure/msal-browser';

export interface AppConfig {
  apiBase: string;
  auth:
    | { mode: 'entra'; tenantId: string; clientId: string }
    | { mode: 'local'; token: string };
  gaMeasurementId?: string;
}

declare global {
  interface Window {
    APP_CONFIG?: AppConfig;
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export async function initAuth(config: AppConfig) {
  if (config.auth.mode === 'local') {
    const { token } = config.auth;
    return { account: 'Local development', signedInNow: false, getToken: async () => token };
  }
  const { clientId, tenantId } = config.auth;
  const scopes = ['api://' + clientId + '/access_as_user'];
  const origin = window.location.origin;
  const msal = new PublicClientApplication({
    auth: {
      clientId,
      authority: 'https://login.microsoftonline.com/' + tenantId,
      redirectUri: origin + '/auth-redirect.html',
      postLogoutRedirectUri: origin + '/',
    },
    cache: { cacheLocation: 'sessionStorage' },
  });
  await msal.initialize();
  const result = await msal.handleRedirectPromise();
  const account = result?.account ?? msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  if (account) msal.setActiveAccount(account);

  return {
    account: account?.name || account?.username || '',
    signedInNow: Boolean(result?.account),
    signIn: () => msal.loginRedirect({ scopes }),
    signOut: () => msal.logoutRedirect(account ? { account } : {}),
    async getToken() {
      if (!account) throw new Error('Sign in to open your planner.');
      try {
        return (await msal.acquireTokenSilent({ account, scopes, cacheLookupPolicy: CacheLookupPolicy.AccessTokenAndRefreshToken })).accessToken;
      } catch (error) {
        if (error instanceof InteractionRequiredAuthError) {
          await msal.acquireTokenRedirect({ account, scopes });
          throw new Error('Microsoft sign-in is required to continue.');
        }
        throw error;
      }
    },
  };
}
