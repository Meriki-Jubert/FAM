import { getActiveViewYear } from './yearContext';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const viewYear = getActiveViewYear();
  if (viewYear && !headers.has('X-Fams-View-Year')) {
    headers.set('X-Fams-View-Year', viewYear);
  }
  const isFormData = typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(
      'Unable to reach the FAMS HTTPS server. Confirm the server container is running and reachable over your LAN.',
      0,
      'NETWORK_ERROR',
    );
  }

  const contentType = response.headers.get('content-type') || '';
  const isJson = contentType.includes('application/json');
  const payload = isJson ? ((await response.json()) as Record<string, unknown>) : null;

  if (!response.ok) {
    const message =
      payload && typeof payload.error === 'string'
        ? payload.error
        : response.status >= 500
          ? 'The FAMS server encountered an error. Check the container logs.'
          : `Request failed with status ${response.status}.`;
    const code = payload && typeof payload.code === 'string' ? payload.code : 'HTTP_ERROR';
    const retryAfterSeconds =
      payload && typeof payload.retryAfterSeconds === 'number'
        ? payload.retryAfterSeconds
        : undefined;
    throw new ApiError(message, response.status, code, retryAfterSeconds);
  }

  if (!isJson || payload === null) {
    throw new ApiError(
      'The FAMS API backend is not responding at this address. This preview serves the frontend only unless connected to the Docker HTTPS server and PostgreSQL.',
      0,
      'BACKEND_UNAVAILABLE',
    );
  }

  return payload as T;
}
