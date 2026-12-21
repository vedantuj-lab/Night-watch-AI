const TOKEN_STORAGE_KEY = 'nw_token';

let inMemoryToken: string | null = (() => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
})();

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  try {
    if (typeof localStorage !== 'undefined') {
      if (token) {
        localStorage.setItem(TOKEN_STORAGE_KEY, token);
      } else {
        localStorage.removeItem(TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  const contentType = response.headers.get('content-type') || '';
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    if (contentType.includes('application/json')) {
      try {
        const errJson = (await response.json()) as {
          error?: string;
          code?: string;
          issues?: Array<{ path: string; message: string }>;
        };
        if (errJson.issues && errJson.issues.length > 0) {
          message = errJson.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
        } else if (errJson.error) {
          message = errJson.error;
        }
        code = errJson.code;
      } catch {
        // fallback to status message
      }
    }
    throw new ApiError(message, response.status, code);
  }

  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  return (await response.text()) as unknown as T;
}
