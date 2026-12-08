const preference = 'study-planner-analytics';
const measurementId = window.APP_CONFIG?.gaMeasurementId ?? '';
export const analyticsAvailable = /^G-[A-Z0-9]{4,20}$/.test(measurementId);

function storedChoice(): boolean {
  try { return localStorage.getItem(preference) === 'yes'; }
  catch { return false; }
}

let enabled = analyticsAvailable && storedChoice();
let started = false;

export function analyticsEnabled(): boolean {
  return enabled;
}

export function startAnalytics(): void {
  if (!enabled || started) return;
  started = true;
  window.dataLayer = window.dataLayer ?? [];
  window.gtag = function gtag() { window.dataLayer!.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', measurementId, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    page_location: window.location.origin + '/',
    page_referrer: '',
  });
  window.gtag('event', 'page_view');
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + measurementId;
  document.head.appendChild(script);
}

export function setAnalyticsEnabled(value: boolean): void {
  enabled = value && analyticsAvailable;
  try { localStorage.setItem(preference, enabled ? 'yes' : 'no'); }
  catch { /* The choice still applies on this page. */ }
  Reflect.set(window, 'ga-disable-' + measurementId, !enabled);
  startAnalytics();
}

export function recordEvent(name: 'login' | 'task_created' | 'task_completed' | 'plan_exported'): void {
  if (enabled) window.gtag?.('event', name);
}

async function getTagField(field: 'client_id' | 'session_id'): Promise<string | undefined> {
  return new Promise(resolve => {
    const timeout = window.setTimeout(() => resolve(undefined), 600);
    window.gtag?.('get', measurementId, field, (value: unknown) => {
      window.clearTimeout(timeout);
      resolve(typeof value === 'string' || typeof value === 'number' ? String(value) : undefined);
    });
  });
}

export async function analyticsSession(): Promise<{ clientId?: string; sessionId?: string }> {
  if (!enabled || !window.gtag) return {};
  const [clientId, sessionId] = await Promise.all([getTagField('client_id'), getTagField('session_id')]);
  return enabled && clientId && sessionId ? { clientId, sessionId } : {};
}
