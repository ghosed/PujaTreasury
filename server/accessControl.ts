import type { AccessControlEntry, AuthMode, UserRole } from '../src/types/auth.ts';
import {
  getServiceAccountAccessToken,
  isServiceAccountConfigured,
} from './googleServiceAccount.ts';

export const DEFAULT_USERS_SPREADSHEET_ID = '1zGosTfypLYDwTHgA3PF1HpThuDcYhb3taANrz2GFrpo';

export function getUsersSpreadsheetId(): string {
  return process.env.CHATBOT_USERS_SPREADSHEET_ID?.trim() || DEFAULT_USERS_SPREADSHEET_ID;
}

function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function normalizeRole(raw: string): UserRole | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (v === 'admin' || v === 'administrator' || v === 'superadmin' || v === 'super admin') {
    return 'Admin';
  }
  if (
    v === 'viewer' ||
    v === 'read-only' ||
    v === 'readonly' ||
    v === 'chatbot' ||
    v === 'chatbot viewer' ||
    v === 'user'
  ) {
    return 'Viewer';
  }
  return null;
}

function normalizeAuthMode(raw: string, fallbackRole: UserRole | null): AuthMode | null {
  const v = raw.trim().toLowerCase();
  if (v) {
    if (v.includes('google') || v.includes('oauth') || v.includes('sso')) {
      return 'Google sign-in';
    }
    if (v.includes('otp') || v.includes('email') || v.includes('code') || v.includes('passcode')) {
      return 'OTP';
    }
    return null;
  }
  if (fallbackRole === 'Admin') return 'Google sign-in';
  if (fallbackRole === 'Viewer') return 'OTP';
  return null;
}

function normalizeIsActive(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return true;
  if (
    v === 'inactive' ||
    v === 'disabled' ||
    v === 'no' ||
    v === 'false' ||
    v === '0' ||
    v === 'revoked' ||
    v === 'blocked' ||
    v === 'suspended'
  ) {
    return false;
  }
  return true;
}

export function isValidEmailFormat(email: string): boolean {
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) && trimmed.length <= 254;
}

export function parseAccessControlRows(
  rows: Array<Array<string | number>>
): AccessControlEntry[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  let headerRowIdx = -1;
  let emailCol = -1;
  let roleCol = -1;
  let authModeCol = -1;
  let nameCol = -1;
  let statusCol = -1;

  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const row = (rows[i] ?? []).map((cell) => normalizeHeaderKey(String(cell ?? '')));
    const eIdx = row.findIndex(
      (h) =>
        h.includes('email') ||
        h.includes('mail') ||
        ['userid', 'account', 'user'].includes(h)
    );
    const rIdx = row.findIndex(
      (h) =>
        h.includes('role') ||
        h.includes('permission') ||
        h.includes('accesslevel') ||
        ['access', 'type'].includes(h)
    );
    const aIdx = row.findIndex(
      (h) =>
        h.includes('auth') ||
        h.includes('login') ||
        h.includes('signin') ||
        h.includes('mode') ||
        h.includes('method')
    );

    if (eIdx !== -1 && (rIdx !== -1 || aIdx !== -1)) {
      headerRowIdx = i;
      emailCol = eIdx;
      roleCol = rIdx;
      authModeCol = aIdx;
      nameCol = row.findIndex((h) => h.includes('name'));
      statusCol = row.findIndex(
        (h) =>
          h.includes('status') ||
          h.includes('active') ||
          h.includes('enabled') ||
          h === 'state'
      );
      break;
    }
  }

  // Fallback for headerless sheets: auto-detect which column has emails
  if (headerRowIdx === -1) {
    let detectedEmailCol = 0;
    outer: for (let r = 0; r < Math.min(rows.length, 5); r++) {
      const row = rows[r] ?? [];
      for (let c = 0; c < row.length; c++) {
        if (isValidEmailFormat(String(row[c] ?? ''))) {
          detectedEmailCol = c;
          break outer;
        }
      }
    }
    emailCol = detectedEmailCol;
    roleCol = detectedEmailCol + 1;
    authModeCol = detectedEmailCol + 2;
    nameCol = detectedEmailCol === 0 ? 3 : 0;
  }

  const startIdx = headerRowIdx === -1 ? 0 : headerRowIdx + 1;
  const byEmail = new Map<string, AccessControlEntry>();

  for (let r = startIdx; r < rows.length; r++) {
    const row = rows[r] ?? [];
    const rawEmail = String(row[emailCol] ?? '').trim();
    if (!rawEmail || !isValidEmailFormat(rawEmail)) continue;

    const rawRole = roleCol !== -1 ? String(row[roleCol] ?? '') : '';
    const rawAuthMode = authModeCol !== -1 ? String(row[authModeCol] ?? '') : '';
    const rawName = nameCol !== -1 ? String(row[nameCol] ?? '').trim() : '';
    const rawStatus = statusCol !== -1 ? String(row[statusCol] ?? '') : '';

    const role = normalizeRole(rawRole);
    const authMode = normalizeAuthMode(rawAuthMode, role);
    if (!role || !authMode) continue;

    const normalizedEmail = rawEmail.toLowerCase();
    byEmail.set(normalizedEmail, {
      email: normalizedEmail,
      name: rawName || normalizedEmail.split('@')[0],
      role,
      authMode,
      isActive: normalizeIsActive(rawStatus),
      sheetRowNumber: r + 1,
    });
  }

  return Array.from(byEmail.values());
}

interface UsersCache {
  entries: AccessControlEntry[];
  fetchedAtMs: number;
}

const USERS_CACHE_TTL_MS = 60_000;
let usersCache: UsersCache | null = null;

export function clearAccessControlCache(): void {
  usersCache = null;
}

interface SpreadsheetMeta {
  sheets?: Array<{
    properties?: {
      title?: string;
    };
  }>;
}

async function fetchSheetValuesWithToken(
  spreadsheetId: string,
  accessToken: string
): Promise<Array<Array<string | number>>> {
  const metaUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}?fields=sheets.properties.title`;

  const metaRes = await fetch(metaUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!metaRes.ok) {
    let errMsg = `Google Sheets error (${metaRes.status})`;
    try {
      const errBody = (await metaRes.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) errMsg = errBody.error.message;
    } catch {
      // ignore
    }
    throw new Error(`Unable to read AI_Chatbot_Users sheet: ${errMsg}`);
  }

  const meta = (await metaRes.json()) as SpreadsheetMeta;
  const titles = (meta.sheets ?? [])
    .map((s) => s.properties?.title?.trim() ?? '')
    .filter(Boolean);

  if (titles.length === 0) {
    return [];
  }

  const preferredTab =
    titles.find((t) =>
      ['users', 'ai_chatbot_users', 'aichatbotusers', 'access', 'roles'].includes(
        normalizeHeaderKey(t)
      )
    ) ?? titles[0];

  const escapedTab = `'${preferredTab.replace(/'/g, "''")}'!A:Z`;
  const valuesUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(escapedTab)}?valueRenderOption=FORMATTED_VALUE`;

  const valRes = await fetch(valuesUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!valRes.ok) {
    let errMsg = `Google Sheets error (${valRes.status})`;
    try {
      const errBody = (await valRes.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) errMsg = errBody.error.message;
    } catch {
      // ignore
    }
    throw new Error(`Unable to read users from tab "${preferredTab}": ${errMsg}`);
  }

  const valJson = (await valRes.json()) as { values?: Array<Array<string | number>> };
  return valJson.values ?? [];
}

export async function fetchAccessControlUsers(options?: {
  explicitAccessToken?: string;
  forceRefresh?: boolean;
}): Promise<AccessControlEntry[]> {
  const now = Date.now();
  if (
    !options?.forceRefresh &&
    usersCache &&
    now - usersCache.fetchedAtMs < USERS_CACHE_TTL_MS
  ) {
    return usersCache.entries;
  }

  let token: string | null = null;
  if (isServiceAccountConfigured()) {
    try {
      token = await getServiceAccountAccessToken();
    } catch (err) {
      if (!options?.explicitAccessToken) {
        throw err;
      }
    }
  }

  if (!token && options?.explicitAccessToken) {
    token = options.explicitAccessToken;
  }

  if (!token) {
    throw new Error(
      'Google Service Account is not configured on the server. Set GOOGLE_SERVICE_ACCOUNT_JSON in Secrets and share AI_Chatbot_Users with the service account email as Viewer.'
    );
  }

  const rows = await fetchSheetValuesWithToken(getUsersSpreadsheetId(), token);
  const entries = parseAccessControlRows(rows);
  usersCache = { entries, fetchedAtMs: now };
  return entries;
}

export async function findAuthorizedUser(
  emailRaw: string,
  expectedRole: UserRole,
  expectedAuthMode: AuthMode,
  explicitAccessToken?: string
): Promise<AccessControlEntry | null> {
  const email = emailRaw.trim().toLowerCase();
  if (!isValidEmailFormat(email)) return null;

  let entries = await fetchAccessControlUsers({ explicitAccessToken });
  let match = entries.find((e) => e.email === email) ?? null;

  // If not found in warm cache, refresh once so newly added rows work immediately
  if (!match) {
    entries = await fetchAccessControlUsers({
      explicitAccessToken,
      forceRefresh: true,
    });
    match = entries.find((e) => e.email === email) ?? null;
  }

  if (!match || !match.isActive) return null;
  if (match.role !== expectedRole || match.authMode !== expectedAuthMode) {
    return null;
  }

  return match;
}
