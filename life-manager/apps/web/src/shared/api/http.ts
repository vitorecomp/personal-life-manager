/**
 * Shared JSON transport for every feature: `fetch` wrappers that throw `ApiError` on non-2xx
 * responses, list unwrapping for the backend's envelope shapes, and the UUID guard.
 */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ApiError extends Error {
  status: number;
  body: any;

  constructor(message: string, status: number, body?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export function unwrapList<T = any>(payload: any, candidateKeys: string[] = []): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (!payload || typeof payload !== 'object') return [];
  for (const key of [...candidateKeys, 'data', 'items', 'results', 'rows']) {
    if (Array.isArray(payload[key])) {
      return payload[key] as T[];
    }
  }
  if (payload.data && typeof payload.data === 'object') {
    for (const key of candidateKeys) {
      if (Array.isArray(payload.data[key])) {
        return payload.data[key] as T[];
      }
    }
  }
  return [];
}

export async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  if (typeof globalThis.fetch !== 'function') {
    throw new ApiError('Fetch unavailable', 503);
  }
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };
  const response = await globalThis.fetch(path, {
    ...init,
    headers,
  });
  const text = await response.text();
  let parsed: any = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!response.ok) {
    const errMsg =
      (parsed && typeof parsed === 'object' && (parsed.error || parsed.message || parsed.detail)) ||
      `HTTP ${response.status}`;
    throw new ApiError(String(errMsg), response.status, parsed);
  }
  return parsed as T;
}

export function apiGet<T = any>(path: string, headers?: Record<string, string>): Promise<T> {
  return requestJson<T>(path, { method: 'GET', headers });
}

export function apiPost<T = any>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  return requestJson<T>(path, {
    method: 'POST',
    body: body !== undefined ? JSON.stringify(body) : JSON.stringify({}),
    headers,
  });
}

export function apiPut<T = any>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  return requestJson<T>(path, {
    method: 'PUT',
    body: body !== undefined ? JSON.stringify(body) : JSON.stringify({}),
    headers,
  });
}

export function apiPatch<T = any>(
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<T> {
  return requestJson<T>(path, {
    method: 'PATCH',
    body: body !== undefined ? JSON.stringify(body) : JSON.stringify({}),
    headers,
  });
}

export function apiDelete<T = any>(path: string, headers?: Record<string, string>): Promise<T> {
  return requestJson<T>(path, { method: 'DELETE', headers });
}
