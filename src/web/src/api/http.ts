export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  body?: unknown;
  signal?: AbortSignal;
  accept?: string;
  /** Set to false to handle 401 responses locally (used by auth endpoints). */
  authRedirect?: boolean;
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

function extractMessage(data: unknown, status: number): { code: string; message: string } {
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    const error = record['error'];
    if (error && typeof error === 'object') {
      const detail = error as Record<string, unknown>;
      const code = typeof detail['code'] === 'string' ? detail['code'] : 'http_error';
      const message = typeof detail['message'] === 'string' ? detail['message'] : '';
      if (message) return { code, message };
    }
    if (typeof record['message'] === 'string' && record['message']) {
      return { code: 'http_error', message: record['message'] };
    }
  }
  return {
    code: status === 0 ? 'network_error' : 'http_error',
    message:
      status === 0
        ? 'Verbindung zum Server fehlgeschlagen.'
        : `Anfrage fehlgeschlagen (HTTP ${status}).`,
  };
}

export async function requestResponse(
  path: string,
  options: RequestOptions = {},
): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: options.accept ?? 'application/json' };
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body !== undefined && !isFormData) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'include',
      headers,
      body:
        options.body === undefined
          ? undefined
          : isFormData
            ? (options.body as BodyInit)
            : JSON.stringify(options.body),
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'network_error', 'Verbindung zum Server fehlgeschlagen.');
  }

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw responseError(data, response.status, options.authRedirect);
  }
  return response;
}

export function responseError(data: unknown, status: number, authRedirect = true): ApiError {
  const { code, message } = extractMessage(data, status);
  if (status === 401 && authRedirect) unauthorizedHandler?.();
  return new ApiError(status, code, message);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await requestResponse(path, options);
  const contentType = response.headers.get('content-type') ?? '';
  let data: unknown = null;
  if (response.status !== 204) {
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      await response.text().catch(() => '');
    }
  }

  return data as T;
}

export function normalizeList<T>(data: unknown, key: string): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    const value = (data as Record<string, unknown>)[key];
    if (Array.isArray(value)) return value as T[];
  }
  return [];
}

export function unwrapResource<T>(data: unknown, key: string): T {
  if (data && typeof data === 'object' && key in data) {
    return (data as Record<string, unknown>)[key] as T;
  }
  return data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Ein unbekannter Fehler ist aufgetreten.';
}
