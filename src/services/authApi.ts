import type {
  AuthConfigStatus,
  AuthSessionResponse,
  AuthSessionUser,
  ChatbotServerDataResponse,
} from '../types/auth';

// Session token is kept strictly in JS memory (never localStorage or sessionStorage).
let inMemorySessionToken: string | null = null;

export class ApiAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiAuthError';
    this.status = status;
  }
}

export function getSessionToken(): string | null {
  return inMemorySessionToken;
}

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token && token.trim() ? token.trim() : null;
}

export function clearSessionToken(): void {
  inMemorySessionToken = null;
}

export function getAuthHeaders(): Record<string, string> {
  if (!inMemorySessionToken) return {};
  return { Authorization: `Bearer ${inMemorySessionToken}` };
}

async function parseJsonResponse<T>(res: Response, fallbackError: string): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error
        : `${fallbackError} (${res.status})`;
    throw new ApiAuthError(msg, res.status);
  }
  return data as T;
}

export async function fetchAuthConfig(): Promise<AuthConfigStatus> {
  const res = await fetch('/api/auth/config');
  return parseJsonResponse<AuthConfigStatus>(res, 'Unable to load authentication settings');
}

export async function verifyGoogleAdminSession(
  googleAccessToken: string
): Promise<AuthSessionResponse> {
  const res = await fetch('/api/auth/google/session', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${googleAccessToken}`,
    },
    body: JSON.stringify({}),
  });

  const session = await parseJsonResponse<AuthSessionResponse>(
    res,
    'Google Admin verification failed'
  );
  setSessionToken(session.sessionToken);
  return session;
}

export async function requestOtpCode(
  email: string
): Promise<{ message: string; expiresInSeconds: number }> {
  const res = await fetch('/api/auth/otp/request', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });

  return parseJsonResponse<{ message: string; expiresInSeconds: number }>(
    res,
    'Unable to send OTP verification code'
  );
}

export async function verifyOtpCode(
  email: string,
  code: string
): Promise<AuthSessionResponse> {
  const res = await fetch('/api/auth/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code }),
  });

  const session = await parseJsonResponse<AuthSessionResponse>(
    res,
    'OTP verification failed'
  );
  setSessionToken(session.sessionToken);
  return session;
}

export async function fetchCurrentSession(): Promise<AuthSessionUser | null> {
  if (!inMemorySessionToken) return null;
  const res = await fetch('/api/auth/session', {
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    clearSessionToken();
    return null;
  }
  const data = (await res.json()) as { user?: AuthSessionUser };
  return data.user ?? null;
}

export async function logoutSession(): Promise<void> {
  const token = inMemorySessionToken;
  clearSessionToken();
  if (!token) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Non-blocking logout notification
  }
}

export async function fetchChatbotServerData(
  forceRefresh = false
): Promise<ChatbotServerDataResponse> {
  const url = forceRefresh ? '/api/chatbot/data?refresh=1' : '/api/chatbot/data';
  const res = await fetch(url, {
    headers: getAuthHeaders(),
  });
  return parseJsonResponse<ChatbotServerDataResponse>(
    res,
    'Failed to load read-only ledger data for AI Chatbot'
  );
}
