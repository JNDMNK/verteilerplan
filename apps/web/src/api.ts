/**
 * Dünner Fetch-Wrapper für die API.
 * - Cookies (Session) werden automatisch mitgeschickt (same-origin).
 * - Schreibende Anfragen tragen den CSRF-Header X-Requested-With.
 * - Fehler kommen als ApiError mit deutscher Meldung vom Server.
 */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public body?: any) {
    super(message);
  }
}

/** true, wenn der Fehler ein Netzwerkproblem ist (offline, Server nicht erreichbar). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof ApiError && (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504));
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Requested-With'] = 'verteilerplaner';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* kein JSON */
  }
  if (!res.ok) {
    throw new ApiError(res.status, data?.message ?? `Fehler ${res.status}`, data?.code, data);
  }
  return data as T;
}

export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const put = <T = any>(url: string, body?: unknown) => api<T>('PUT', url, body ?? {});
export const patch = <T = any>(url: string, body?: unknown) => api<T>('PATCH', url, body ?? {});
export const del = <T = any>(url: string) => api<T>('DELETE', url);
