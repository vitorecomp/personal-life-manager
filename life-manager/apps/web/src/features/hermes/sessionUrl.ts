/**
 * Deep links of the Hermes workspace: `?session=<gateway session id>` opens a gateway session,
 * `?legacy=<session key>` a read-only session of the local archive. A `?session=` value the
 * gateway does not know is retried as a legacy key (old links, Courses' "Quiz Me in Hermes").
 */

export type HermesSelection =
  | { kind: 'gateway'; id: string }
  | { kind: 'legacy'; id: string };

export interface SelectionParams {
  session: string | null;
  legacy: string | null;
}

export function readSelectionParams(): SelectionParams {
  if (typeof window === 'undefined') return { session: null, legacy: null };
  try {
    const params = new URLSearchParams(window.location.search);
    return {
      session: params.get('session')?.trim() || null,
      legacy: params.get('legacy')?.trim() || null,
    };
  } catch {
    return { session: null, legacy: null };
  }
}

/** Mirrors the selection into the URL (`replaceState`; no history entry per click). */
export function syncSelectionToUrl(selection: HermesSelection | null): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const before = url.search;
    url.searchParams.delete('session');
    url.searchParams.delete('legacy');
    if (selection) {
      url.searchParams.set(selection.kind === 'gateway' ? 'session' : 'legacy', selection.id);
    }
    if (url.search === before) return;
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Ignore history API restrictions in test harnesses
  }
}
