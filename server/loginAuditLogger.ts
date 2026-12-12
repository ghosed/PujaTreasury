import type { Request } from 'express';
import geoip from 'geoip-country';
import type { AuthMode, UserRole } from '../src/types/auth.ts';
import { getUsersSpreadsheetId } from './accessControl.ts';
import {
  getServiceAccountAccessToken,
  isServiceAccountConfigured,
} from './googleServiceAccount.ts';

export const LOGIN_LOGS_TAB_NAME = 'Login_Logs';
export const LOGIN_SUMMARY_TAB_NAME = 'Login_Summary';

export const LOGIN_LOGS_HEADERS = [
  'Timestamp (CT)',
  'Timestamp (UTC)',
  'Email',
  'Name',
  'Role',
  'Auth Method',
  'Outcome',
  'Event',
  'Reason / Notes',
  'IP Address',
  'Device / Browser',
  'Session ID',
  'Country',
] as const;

export const LOGIN_SUMMARY_HEADERS = [
  'Email',
  'Name',
  'Role',
  'Auth Method',
  'Last_Login (CT)',
  'Login_Count',
  'Last_Failed_Attempt (CT)',
  'Failed_Count',
] as const;

export type LoginAuditRole = UserRole | 'Unauthorized' | 'Unknown';
export type LoginAuditOutcome = 'Success' | 'Failed';
export type LoginAuditEventType =
  | 'Login Success'
  | 'Login Denied'
  | 'Invalid Token'
  | 'OTP Denied'
  | 'OTP Failed'
  | 'Rate Limited';

export interface LoginRequestMeta {
  ip?: string;
  userAgent?: string;
  country?: string;
}

export interface LoginAuditEvent {
  timestamp?: Date;
  email: string;
  name?: string;
  role: LoginAuditRole;
  authMode: AuthMode;
  outcome: LoginAuditOutcome;
  event: LoginAuditEventType;
  reason?: string;
  ip?: string;
  userAgent?: string;
  country?: string;
  sessionIdPrefix?: string;
  /** Optional fallback Admin OAuth token if Service Account is unavailable */
  fallbackAccessToken?: string;
}

export interface LoginAuditSheetsClient {
  listSheetTitles: (spreadsheetId: string) => Promise<string[]>;
  createSheetTab: (spreadsheetId: string, tabName: string) => Promise<void>;
  readRange: (spreadsheetId: string, rangeA1: string) => Promise<Array<Array<string | number>>>;
  writeRange: (
    spreadsheetId: string,
    rangeA1: string,
    values: Array<Array<string | number>>
  ) => Promise<void>;
  appendRows: (
    spreadsheetId: string,
    rangeA1: string,
    values: Array<Array<string | number>>
  ) => Promise<void>;
}

const FORMULA_LEAD_REGEX = /^[=+\-@]/;

/**
 * Strips control characters, trims, enforces max length, and neutralizes
 * leading formula characters (=, +, -, @) for safe spreadsheet writes.
 */
export function sanitizeSheetText(raw: string | undefined | null, maxLen = 240): string {
  if (raw === undefined || raw === null) return '';
  // Replace control characters (newlines, tabs, null bytes) with single spaces
  let cleaned = String(raw)
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).trim();
  }
  if (!cleaned) return '';

  if (FORMULA_LEAD_REGEX.test(cleaned)) {
    return `'${cleaned}`;
  }
  return cleaned;
}

/**
 * Formats a Date into US Central Time (America/Chicago) with automatic CST/CDT handling,
 * e.g. "2026-12-12 07:22:35 AM CST".
 */
export function formatCentralTimestamp(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });

  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour');
  const minute = get('minute');
  const second = get('second');
  const dayPeriod = get('dayPeriod').toUpperCase();
  const tzName = get('timeZoneName') || 'CT';

  return `${year}-${month}-${day} ${hour}:${minute}:${second} ${dayPeriod} ${tzName}`;
}

/**
 * Produces a concise "Browser on OS" summary from a User-Agent header
 * without logging verbose or untrusted raw header strings.
 */
export function summarizeUserAgent(userAgentRaw: string | undefined | null): string {
  const ua = (userAgentRaw ?? '').trim();
  if (!ua) return 'Unknown';

  let browser = 'Unknown Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/CriOS|Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\/|CriOS/i.test(ua)) browser = 'Safari';
  else if (/curl\//i.test(ua)) browser = 'curl';
  else if (/PostmanRuntime/i.test(ua)) browser = 'Postman';

  let os = 'Unknown OS';
  if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/iPad/i.test(ua)) os = 'iPad';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/CrOS/i.test(ua)) os = 'ChromeOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  if (browser === 'Unknown Browser' && os === 'Unknown OS') {
    return 'Unknown';
  }
  if (os === 'Unknown OS') return browser;
  if (browser === 'Unknown Browser') return os;
  return `${browser} on ${os}`;
}

/**
 * Extracts a normalized client IP from an Express request (preferring Express's
 * trust-proxy-resolved req.ip), stripping IPv6-mapped IPv4 prefixes.
 */
export function extractClientIp(req: Request): string {
  const xff = req.headers?.['x-forwarded-for'];
  let raw = (req.ip || '').trim();
  if (!raw) {
    if (typeof xff === 'string' && xff.trim()) {
      raw = xff.split(',')[0].trim();
    } else if (Array.isArray(xff) && xff[0]) {
      raw = xff[0].split(',')[0].trim();
    } else {
      raw = (req.socket?.remoteAddress || '').trim();
    }
  }
  const stripped = raw.replace(/^::ffff:/i, '');
  return sanitizeSheetText(stripped, 64) || 'unknown';
}

const PROXY_COUNTRY_HEADERS = [
  'x-appengine-country',
  'cf-ipcountry',
  'x-vercel-ip-country',
  'cloudfront-viewer-country',
  'x-country-code',
  'x-geo-country',
] as const;

let regionDisplayNames: Intl.DisplayNames | null = null;
try {
  regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
} catch {
  regionDisplayNames = null;
}

export function isPrivateOrLocalIp(ipRaw: string | undefined | null): boolean {
  const ip = (ipRaw ?? '').trim().replace(/^::ffff:/i, '').toLowerCase();
  if (!ip) return false;
  if (ip === '::1' || ip === '0.0.0.0' || ip === 'localhost') return true;
  if (ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) {
    return true;
  }
  const match172 = /^172\.(\d{1,3})\./.exec(ip);
  if (match172) {
    const secondOctet = Number.parseInt(match172[1], 10);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) {
    return true;
  }
  return false;
}

export function formatCountryCode(codeRaw: string | undefined | null): string | null {
  const code = (codeRaw ?? '').trim().toUpperCase();
  if (!code || code === 'ZZ' || code === 'XX' || code === 'UNKNOWN') return null;
  if (code === 'T1') return 'Tor (T1)';
  if (!/^[A-Z]{2}$/.test(code)) return null;

  try {
    const displayName = regionDisplayNames?.of(code);
    if (displayName && displayName.toUpperCase() !== code) {
      return sanitizeSheetText(`${displayName} (${code})`, 80);
    }
  } catch {
    // Fallback to 2-letter code
  }
  return code;
}

/**
 * Resolves the login country using trusted proxy geo headers first,
 * then falling back to an offline IP-to-country database lookup.
 */
export function resolveCountryFromHeadersAndIp(
  headers: Record<string, string | string[] | undefined> | undefined,
  ipRaw: string | undefined
): string {
  if (headers) {
    for (const headerName of PROXY_COUNTRY_HEADERS) {
      const rawVal = headers[headerName];
      const value = Array.isArray(rawVal) ? rawVal[0] : rawVal;
      const formatted = formatCountryCode(value);
      if (formatted) return formatted;
    }
  }

  const cleanIp = (ipRaw ?? '').trim().replace(/^::ffff:/i, '');
  if (!cleanIp || cleanIp.toLowerCase() === 'unknown') {
    return 'Unknown';
  }
  if (isPrivateOrLocalIp(cleanIp)) {
    return 'Local';
  }

  try {
    const match = geoip.lookup(cleanIp);
    if (match?.country) {
      const formatted = formatCountryCode(match.country);
      if (formatted) return formatted;
      if (match.name) return sanitizeSheetText(`${match.name} (${match.country})`, 80);
    }
  } catch {
    // Ignore lookup failure and fall back to Unknown
  }

  return 'Unknown';
}

export function extractLoginRequestMeta(req: Request): LoginRequestMeta {
  const ip = extractClientIp(req);
  return {
    ip,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
    country: resolveCountryFromHeadersAndIp(req.headers, ip),
  };
}

function normalizeEmailForAudit(raw: string | undefined | null): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (!trimmed) return '(unknown)';
  return sanitizeSheetText(trimmed, 254) || '(unknown)';
}

function parseNonNegativeInt(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.floor(raw));
  }
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function buildLoginLogRow(event: LoginAuditEvent): Array<string | number> {
  const ts = event.timestamp ?? new Date();
  const ctTimestamp = formatCentralTimestamp(ts);
  const utcTimestamp = ts.toISOString();
  const email = normalizeEmailForAudit(event.email);
  const name = sanitizeSheetText(event.name, 120);
  const reason = sanitizeSheetText(event.reason, 240);
  const ip = sanitizeSheetText(event.ip, 64) || 'unknown';
  const device = summarizeUserAgent(event.userAgent);
  const sessionId =
    event.outcome === 'Success' && event.sessionIdPrefix
      ? sanitizeSheetText(event.sessionIdPrefix.slice(0, 8), 16)
      : '';
  const country =
    sanitizeSheetText(event.country, 80) || resolveCountryFromHeadersAndIp(undefined, ip);

  return [
    ctTimestamp,
    utcTimestamp,
    email,
    name,
    event.role,
    event.authMode,
    event.outcome,
    event.event,
    reason,
    ip,
    device,
    sessionId,
    country,
  ];
}

export function computeUpdatedSummaryRow(
  existingRow: Array<string | number> | null,
  event: LoginAuditEvent
): Array<string | number> {
  const ts = event.timestamp ?? new Date();
  const ctTimestamp = formatCentralTimestamp(ts);
  const email = normalizeEmailForAudit(event.email);

  const prevName = existingRow ? String(existingRow[1] ?? '').trim() : '';
  const prevRole = existingRow ? String(existingRow[2] ?? '').trim() : '';
  const prevAuthMode = existingRow ? String(existingRow[3] ?? '').trim() : '';
  const prevLastLogin = existingRow ? String(existingRow[4] ?? '').trim() : '';
  const prevLoginCount = existingRow ? parseNonNegativeInt(existingRow[5]) : 0;
  const prevLastFailed = existingRow ? String(existingRow[6] ?? '').trim() : '';
  const prevFailedCount = existingRow ? parseNonNegativeInt(existingRow[7]) : 0;

  const incomingName = sanitizeSheetText(event.name, 120);

  if (event.outcome === 'Success') {
    return [
      email,
      incomingName || prevName,
      event.role,
      event.authMode,
      ctTimestamp,
      prevLoginCount + 1,
      prevLastFailed,
      prevFailedCount,
    ];
  }

  // On failure, preserve any previously verified Admin/Viewer role & last successful login
  const preservedRole =
    prevRole === 'Admin' || prevRole === 'Viewer'
      ? prevRole
      : event.role;
  const preservedAuthMode = prevAuthMode || event.authMode;

  return [
    email,
    prevName || incomingName,
    preservedRole,
    preservedAuthMode,
    prevLastLogin,
    prevLoginCount,
    ctTimestamp,
    prevFailedCount + 1,
  ];
}

function createGoogleSheetsAuditClient(accessToken: string): LoginAuditSheetsClient {
  const baseFetch = async <T>(url: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body?.error?.message) detail = body.error.message;
      } catch {
        // ignore parse failure
      }
      throw new Error(`Google Sheets audit write error (${detail})`);
    }
    return (await res.json()) as T;
  };

  return {
    async listSheetTitles(spreadsheetId) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}?fields=sheets.properties.title`;
      const meta = await baseFetch<{
        sheets?: Array<{ properties?: { title?: string } }>;
      }>(url);
      return (meta.sheets ?? [])
        .map((s) => s.properties?.title?.trim() ?? '')
        .filter(Boolean);
    },

    async createSheetTab(spreadsheetId, tabName) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}:batchUpdate`;
      await baseFetch(url, {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: tabName } } }],
        }),
      });
    },

    async readRange(spreadsheetId, rangeA1) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(rangeA1)}?valueRenderOption=UNFORMATTED_VALUE`;
      const data = await baseFetch<{ values?: Array<Array<string | number>> }>(url);
      return data.values ?? [];
    },

    async writeRange(spreadsheetId, rangeA1, values) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(rangeA1)}?valueInputOption=RAW`;
      await baseFetch(url, {
        method: 'PUT',
        body: JSON.stringify({ values }),
      });
    },

    async appendRows(spreadsheetId, rangeA1, values) {
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(
        rangeA1
      )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
      await baseFetch(url, {
        method: 'POST',
        body: JSON.stringify({ values }),
      });
    },
  };
}

function escapeTabRange(tabName: string, range: string): string {
  return `'${tabName.replace(/'/g, "''")}'!${range}`;
}

async function ensureAuditTabsReady(
  client: LoginAuditSheetsClient,
  spreadsheetId: string
): Promise<void> {
  const existingTitles = await client.listSheetTitles(spreadsheetId);
  const titleSet = new Set(existingTitles.map((t) => t.toLowerCase()));

  if (!titleSet.has(LOGIN_LOGS_TAB_NAME.toLowerCase())) {
    await client.createSheetTab(spreadsheetId, LOGIN_LOGS_TAB_NAME);
    await client.writeRange(
      spreadsheetId,
      escapeTabRange(LOGIN_LOGS_TAB_NAME, 'A1:M1'),
      [[...LOGIN_LOGS_HEADERS]]
    );
  } else {
    const firstRow = await client.readRange(
      spreadsheetId,
      escapeTabRange(LOGIN_LOGS_TAB_NAME, 'A1:M1')
    );
    const headerCells = firstRow[0] ?? [];
    if (firstRow.length === 0 || headerCells.every((c) => String(c ?? '').trim() === '')) {
      await client.writeRange(
        spreadsheetId,
        escapeTabRange(LOGIN_LOGS_TAB_NAME, 'A1:M1'),
        [[...LOGIN_LOGS_HEADERS]]
      );
    } else if (
      String(headerCells[0] ?? '').trim() === LOGIN_LOGS_HEADERS[0] &&
      String(headerCells[12] ?? '').trim() === ''
    ) {
      // Seamlessly add the Country header column (M1) on pre-existing 12-column Login_Logs tabs
      await client.writeRange(
        spreadsheetId,
        escapeTabRange(LOGIN_LOGS_TAB_NAME, 'A1:M1'),
        [[...LOGIN_LOGS_HEADERS]]
      );
    }
  }

  if (!titleSet.has(LOGIN_SUMMARY_TAB_NAME.toLowerCase())) {
    await client.createSheetTab(spreadsheetId, LOGIN_SUMMARY_TAB_NAME);
    await client.writeRange(
      spreadsheetId,
      escapeTabRange(LOGIN_SUMMARY_TAB_NAME, 'A1:H1'),
      [[...LOGIN_SUMMARY_HEADERS]]
    );
  } else {
    const firstRow = await client.readRange(
      spreadsheetId,
      escapeTabRange(LOGIN_SUMMARY_TAB_NAME, 'A1:H1')
    );
    if (firstRow.length === 0 || (firstRow[0] ?? []).every((c) => String(c ?? '').trim() === '')) {
      await client.writeRange(
        spreadsheetId,
        escapeTabRange(LOGIN_SUMMARY_TAB_NAME, 'A1:H1'),
        [[...LOGIN_SUMMARY_HEADERS]]
      );
    }
  }
}

/**
 * Core persistence routine (testable with a mock LoginAuditSheetsClient).
 * 1. Ensures Login_Logs and Login_Summary tabs exist with headers.
 * 2. Appends one chronological event row to Login_Logs.
 * 3. Upserts the user's Last_Login / Login_Count / Failed_Count row in Login_Summary.
 */
export async function persistLoginAuditEvent(
  event: LoginAuditEvent,
  client: LoginAuditSheetsClient,
  spreadsheetId: string = getUsersSpreadsheetId()
): Promise<void> {
  const normalizedEvent: LoginAuditEvent = {
    ...event,
    timestamp: event.timestamp ?? new Date(),
  };

  await ensureAuditTabsReady(client, spreadsheetId);

  // 1. Append chronological log row
  const logRow = buildLoginLogRow(normalizedEvent);
  await client.appendRows(
    spreadsheetId,
    escapeTabRange(LOGIN_LOGS_TAB_NAME, 'A:M'),
    [logRow]
  );

  // 2. Upsert per-user summary row (skip summary rollup only when email is completely unknown)
  const targetEmail = normalizeEmailForAudit(normalizedEvent.email);
  if (targetEmail === '(unknown)') {
    return;
  }

  const summaryRows = await client.readRange(
    spreadsheetId,
    escapeTabRange(LOGIN_SUMMARY_TAB_NAME, 'A:H')
  );

  let matchedRowNumber = -1;
  let existingRow: Array<string | number> | null = null;
  for (let i = 1; i < summaryRows.length; i++) {
    const row = summaryRows[i] ?? [];
    const cellEmail = String(row[0] ?? '').trim().toLowerCase();
    if (cellEmail === targetEmail.toLowerCase()) {
      matchedRowNumber = i + 1; // 1-indexed sheet row
      existingRow = row;
      break;
    }
  }

  const updatedSummaryRow = computeUpdatedSummaryRow(existingRow, normalizedEvent);
  if (matchedRowNumber > 0) {
    await client.writeRange(
      spreadsheetId,
      escapeTabRange(LOGIN_SUMMARY_TAB_NAME, `A${matchedRowNumber}:H${matchedRowNumber}`),
      [updatedSummaryRow]
    );
  } else {
    await client.appendRows(
      spreadsheetId,
      escapeTabRange(LOGIN_SUMMARY_TAB_NAME, 'A:H'),
      [updatedSummaryRow]
    );
  }
}

// Serialized queue to prevent concurrent read-modify-write races on Login_Summary counts
let auditWriteQueue: Promise<void> = Promise.resolve();

async function resolveAuditAccessToken(fallbackAccessToken?: string): Promise<string | null> {
  if (isServiceAccountConfigured()) {
    try {
      return await getServiceAccountAccessToken();
    } catch (err) {
      if (!fallbackAccessToken) {
        throw err;
      }
    }
  }
  return fallbackAccessToken?.trim() || null;
}

/**
 * Queues a best-effort, non-throwing audit write to the AI_Chatbot_Users Google Sheet.
 */
export function recordLoginAuditEvent(
  event: LoginAuditEvent,
  options?: {
    client?: LoginAuditSheetsClient;
    spreadsheetId?: string;
  }
): Promise<void> {
  const run = async () => {
    try {
      let client = options?.client;
      if (!client) {
        const token = await resolveAuditAccessToken(event.fallbackAccessToken);
        if (!token) {
          console.warn(
            '[loginAudit] Skipped login audit write: Google Service Account is not configured.'
          );
          return;
        }
        client = createGoogleSheetsAuditClient(token);
      }
      await persistLoginAuditEvent(event, client, options?.spreadsheetId ?? getUsersSpreadsheetId());
    } catch (err) {
      console.warn(
        '[loginAudit] Unable to write login audit entry to AI_Chatbot_Users (ensure the Service Account has Editor permission on AI_Chatbot_Users):',
        err instanceof Error ? err.message : err
      );
    }
  };

  const next = auditWriteQueue.then(run, run);
  auditWriteQueue = next.catch(() => {
    // keep queue alive
  });
  return next;
}

/**
 * Fire-and-forget dispatcher so authentication endpoints never wait on Sheets writes.
 */
export function dispatchLoginAuditEvent(event: LoginAuditEvent): void {
  void recordLoginAuditEvent(event);
}
