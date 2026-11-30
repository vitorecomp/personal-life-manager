/** `?session=<key>` deep-link helpers for the Hermes workspace (F25-R03, F25-R18). */

export function readSessionParamFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const val = params.get('session')?.trim();
    return val || null;
  } catch {
    return null;
  }
}

export function syncSessionParamToUrl(sessionKey: string): void {
  if (typeof window === 'undefined' || !sessionKey) return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('session') === sessionKey) return;
    url.searchParams.set('session', sessionKey);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore history API restrictions in test harnesses
  }
}
