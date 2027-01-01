import { QueryClient } from '@tanstack/react-query';

export class ApiError extends Error {
  status: number;
  code: string;
  fields?: Record<string, string>;
  details?: unknown;
  constructor(status: number, code: string, message: string, fields?: Record<string, string>, details?: unknown) {
    super(message);
    this.status = status; this.code = code; this.fields = fields; this.details = details;
  }
}

/** Sends JSON, or a file (Blob) as it is. */
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: { 'x-requested-with': 'crm', ...(body instanceof Blob ? { 'content-type': body.type } : body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body instanceof Blob ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch { throw new ApiError(0, 'OFFLINE', 'Can’t reach the server. Check your internet connection and try again.'); }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown;
  try { data = text ? JSON.parse(text) : undefined; } catch { data = text; }
  if (!res.ok) {
    const e = (data as { error?: { code: string; message: string; fields?: Record<string, string>; details?: unknown } })?.error;
    // Signed out elsewhere, or the session ran out: ask who is signed in again, and the app shell goes to the sign-in page.
    if (e?.code === 'UNAUTHENTICATED' && queryClient.getQueryState(['me'])?.status === 'success') void queryClient.resetQueries({ queryKey: ['me'] });
    // An admin has just made two-step sign-in compulsory: the app shell asks for it.
    if (e?.code === 'TWO_STEP_REQUIRED') void queryClient.invalidateQueries({ queryKey: ['me'] });
    throw new ApiError(res.status, e?.code ?? 'HTTP_ERROR', e?.message ?? ([502, 503, 504].includes(res.status) ? 'The server isn’t answering right now. Try again in a moment.' : `Request failed (${res.status})`), e?.fields, e?.details);
  }
  return data as T;
}

export const api = {
  get: <T>(p: string) => request<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => request<T>('POST', p, b),
  patch: <T>(p: string, b: unknown = {}) => request<T>('PATCH', p, b),
  put: <T>(p: string, b: unknown = {}) => request<T>('PUT', p, b),
  del: <T = void>(p: string, b?: unknown) => request<T>('DELETE', p, b),
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    },
  },
});

// Texts that wait to be sent in the Inbox (features/inbox/drafts.ts) stay until sign-out.
queryClient.setQueryDefaults(['inbox-draft'], { gcTime: Infinity });

export function qsOf(params: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/** For customers' pages: the server's own words, or `fallback` when it gave none or never answered (fetch's TypeError). */
export const publicError = (e: unknown, fallback: string) => (e instanceof Error && !(e instanceof TypeError) && e.message && e.message !== 'error' ? e.message : fallback);

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
