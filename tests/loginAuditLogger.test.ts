import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccessControlEntry } from '../src/types/auth.ts';
import {
  AuthHttpError,
  clearOtpTestState,
  requestViewerOtp,
  verifyGoogleAccessTokenAndIssueAdminSession,
  verifyViewerOtp,
} from '../server/authService.ts';
import {
  LOGIN_LOGS_HEADERS,
  LOGIN_LOGS_TAB_NAME,
  LOGIN_SUMMARY_HEADERS,
  LOGIN_SUMMARY_TAB_NAME,
  type LoginAuditEvent,
  type LoginAuditSheetsClient,
  formatCentralTimestamp,
  persistLoginAuditEvent,
  resolveCountryFromHeadersAndIp,
  sanitizeSheetText,
  summarizeUserAgent,
} from '../server/loginAuditLogger.ts';

function createInMemoryAuditSheetsClient(initialTabs: Record<string, Array<Array<string | number>>> = {}) {
  const tabs = new Map<string, Array<Array<string | number>>>();
  for (const [name, rows] of Object.entries(initialTabs)) {
    tabs.set(
      name,
      rows.map((r) => [...r])
    );
  }

  const parseTabAndRow = (rangeA1: string): { tab: string; rowIndex?: number } => {
    const bangIdx = rangeA1.indexOf('!');
    const rawTab = bangIdx >= 0 ? rangeA1.slice(0, bangIdx) : rangeA1;
    const tab = rawTab.replace(/^'|'$/g, '').replace(/''/g, "'");
    const cellPart = bangIdx >= 0 ? rangeA1.slice(bangIdx + 1) : '';
    const match = /^[A-Z]+(\d+):[A-Z]+(\d+)$/i.exec(cellPart);
    return { tab, rowIndex: match ? Number.parseInt(match[1], 10) - 1 : undefined };
  };

  const client: LoginAuditSheetsClient = {
    async listSheetTitles() {
      return Array.from(tabs.keys());
    },
    async createSheetTab(_spreadsheetId, tabName) {
      if (!tabs.has(tabName)) {
        tabs.set(tabName, []);
      }
    },
    async readRange(_spreadsheetId, rangeA1) {
      const { tab, rowIndex } = parseTabAndRow(rangeA1);
      const rows = tabs.get(tab) ?? [];
      if (rowIndex !== undefined) {
        return rows[rowIndex] ? [[...rows[rowIndex]]] : [];
      }
      return rows.map((r) => [...r]);
    },
    async writeRange(_spreadsheetId, rangeA1, values) {
      const { tab, rowIndex } = parseTabAndRow(rangeA1);
      const rows = tabs.get(tab) ?? [];
      const start = rowIndex ?? 0;
      for (let i = 0; i < values.length; i++) {
        rows[start + i] = [...values[i]];
      }
      tabs.set(tab, rows);
    },
    async appendRows(_spreadsheetId, rangeA1, values) {
      const { tab } = parseTabAndRow(rangeA1);
      const rows = tabs.get(tab) ?? [];
      for (const row of values) {
        rows.push([...row]);
      }
      tabs.set(tab, rows);
    },
  };

  return { client, tabs };
}

test('formatCentralTimestamp formats winter dates as CST and summer dates as CDT', () => {
  const winterUtc = new Date('2026-12-12T13:22:35.000Z');
  assert.equal(formatCentralTimestamp(winterUtc), '2026-12-12 07:22:35 AM CST');

  const summerUtc = new Date('2026-07-15T18:05:09.000Z');
  assert.equal(formatCentralTimestamp(summerUtc), '2026-07-15 01:05:09 PM CDT');
});

test('summarizeUserAgent extracts concise Browser on OS labels', () => {
  assert.equal(
    summarizeUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    ),
    'Chrome on Windows'
  );
  assert.equal(
    summarizeUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
    ),
    'Safari on iPhone'
  );
  assert.equal(
    summarizeUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0'
    ),
    'Edge on macOS'
  );
  assert.equal(
    summarizeUserAgent(
      'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0'
    ),
    'Firefox on Linux'
  );
  assert.equal(summarizeUserAgent(''), 'Unknown');
  assert.equal(summarizeUserAgent(undefined), 'Unknown');
});

test('sanitizeSheetText strips control characters, caps length, and neutralizes spreadsheet formulas', () => {
  assert.equal(sanitizeSheetText('=IMPORTXML("http://evil","//a")'), '\'=IMPORTXML("http://evil","//a")');
  assert.equal(sanitizeSheetText('+SUM(A1:A5)'), "'+SUM(A1:A5)");
  assert.equal(sanitizeSheetText('-1+1'), "'-1+1");
  assert.equal(sanitizeSheetText('@cmd'), "'@cmd");
  assert.equal(sanitizeSheetText('  Line1\r\n\tLine2  '), 'Line1 Line2');
  assert.equal(sanitizeSheetText('abcdefghij', 5), 'abcde');
});

test('persistLoginAuditEvent auto-creates tabs, appends Login_Logs, and updates Login_Summary counters', async () => {
  const { client, tabs } = createInMemoryAuditSheetsClient({
    Sheet1: [['Email', 'Role', 'Authentication Mode']],
  });

  const t1 = new Date('2026-12-12T15:00:00.000Z'); // 09:00:00 AM CST
  const t2 = new Date('2026-12-12T16:30:00.000Z'); // 10:30:00 AM CST
  const t3 = new Date('2026-07-15T18:05:09.000Z'); // 01:05:09 PM CDT
  const t4 = new Date('2026-07-15T18:10:00.000Z'); // 01:10:00 PM CDT

  // 1. First Admin login success
  await persistLoginAuditEvent(
    {
      timestamp: t1,
      email: 'Admin@Example.com',
      name: 'Admin User',
      role: 'Admin',
      authMode: 'Google sign-in',
      outcome: 'Success',
      event: 'Login Success',
      ip: '203.0.113.10',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36',
      sessionIdPrefix: 'abcdef12-3456-7890',
    },
    client,
    'test-sheet-id'
  );

  const logsAfter1 = tabs.get(LOGIN_LOGS_TAB_NAME) ?? [];
  const summaryAfter1 = tabs.get(LOGIN_SUMMARY_TAB_NAME) ?? [];
  assert.deepEqual(logsAfter1[0], [...LOGIN_LOGS_HEADERS]);
  assert.deepEqual(summaryAfter1[0], [...LOGIN_SUMMARY_HEADERS]);
  assert.equal(logsAfter1.length, 2);
  assert.equal(logsAfter1[1][0], '2026-12-12 09:00:00 AM CST');
  assert.equal(logsAfter1[1][2], 'admin@example.com');
  assert.equal(logsAfter1[1][6], 'Success');
  assert.equal(logsAfter1[1][10], 'Chrome on Windows');
  assert.equal(logsAfter1[1][11], 'abcdef12');
  assert.equal(logsAfter1[1][12], 'Unknown'); // 203.0.113.10 is RFC 5737 TEST-NET-3 documentation IP

  assert.equal(summaryAfter1.length, 2);
  assert.deepEqual(summaryAfter1[1], [
    'admin@example.com',
    'Admin User',
    'Admin',
    'Google sign-in',
    '2026-12-12 09:00:00 AM CST',
    1,
    '',
    0,
  ]);

  // 2. Second Admin login success increments Login_Count and updates Last_Login (CT) in-place
  await persistLoginAuditEvent(
    {
      timestamp: t2,
      email: 'admin@example.com',
      name: 'Admin User',
      role: 'Admin',
      authMode: 'Google sign-in',
      outcome: 'Success',
      event: 'Login Success',
      ip: '203.0.113.10',
      sessionIdPrefix: '99887766',
    },
    client,
    'test-sheet-id'
  );

  const summaryAfter2 = tabs.get(LOGIN_SUMMARY_TAB_NAME) ?? [];
  assert.equal(summaryAfter2.length, 2);
  assert.equal(summaryAfter2[1][4], '2026-12-12 10:30:00 AM CST');
  assert.equal(summaryAfter2[1][5], 2);
  assert.equal(summaryAfter2[1][7], 0);

  // 3. Viewer failed OTP attempt creates summary row with Failed_Count = 1, Login_Count = 0
  await persistLoginAuditEvent(
    {
      timestamp: t3,
      email: 'viewer@example.com',
      name: 'Viewer One',
      role: 'Viewer',
      authMode: 'OTP',
      outcome: 'Failed',
      event: 'OTP Failed',
      reason: 'Incorrect verification code (attempt 1 of 5)',
      ip: '198.51.100.5',
    },
    client,
    'test-sheet-id'
  );

  // 4. Viewer subsequent success increments Login_Count = 1 while preserving Failed_Count = 1
  await persistLoginAuditEvent(
    {
      timestamp: t4,
      email: 'viewer@example.com',
      name: 'Viewer One',
      role: 'Viewer',
      authMode: 'OTP',
      outcome: 'Success',
      event: 'Login Success',
      ip: '198.51.100.5',
      sessionIdPrefix: '11223344',
    },
    client,
    'test-sheet-id'
  );

  // 5. Subsequent failure for already-verified Admin preserves Role = 'Admin' and Last_Login (CT)
  await persistLoginAuditEvent(
    {
      timestamp: t4,
      email: 'admin@example.com',
      role: 'Unauthorized',
      authMode: 'OTP',
      outcome: 'Failed',
      event: 'OTP Denied',
      reason: 'Email not registered or inactive for Viewer (OTP) access',
      ip: '203.0.113.10',
    },
    client,
    'test-sheet-id'
  );

  const finalLogs = tabs.get(LOGIN_LOGS_TAB_NAME) ?? [];
  const finalSummary = tabs.get(LOGIN_SUMMARY_TAB_NAME) ?? [];
  assert.equal(finalLogs.length, 6); // header + 5 events
  assert.equal(finalSummary.length, 3); // header + admin + viewer

  assert.deepEqual(finalSummary[1], [
    'admin@example.com',
    'Admin User',
    'Admin',
    'Google sign-in',
    '2026-12-12 10:30:00 AM CST',
    2,
    '2026-07-15 01:10:00 PM CDT',
    1,
  ]);
  assert.deepEqual(finalSummary[2], [
    'viewer@example.com',
    'Viewer One',
    'Viewer',
    'OTP',
    '2026-07-15 01:10:00 PM CDT',
    1,
    '2026-07-15 01:05:09 PM CDT',
    1,
  ]);
});

test('Admin Google sign-in and Viewer OTP flows emit audit events without leaking secrets or blocking login', async () => {
  clearOtpTestState();
  const mockUsers: AccessControlEntry[] = [
    {
      email: 'admin@org.org',
      name: 'Org Admin',
      role: 'Admin',
      authMode: 'Google sign-in',
      isActive: true,
      sheetRowNumber: 2,
    },
    {
      email: 'viewer@org.org',
      name: 'Org Viewer',
      role: 'Viewer',
      authMode: 'OTP',
      isActive: true,
      sheetRowNumber: 3,
    },
  ];

  const findUserFn = async (
    emailRaw: string,
    role: 'Admin' | 'Viewer',
    authMode: 'Google sign-in' | 'OTP'
  ) =>
    mockUsers.find(
      (u) =>
        u.email === emailRaw.trim().toLowerCase() &&
        u.isActive &&
        u.role === role &&
        u.authMode === authMode
    ) ?? null;

  const events: LoginAuditEvent[] = [];
  const logAuditFn = (ev: LoginAuditEvent) => {
    events.push(ev);
  };

  // Admin: invalid Google token -> Invalid Token
  await assert.rejects(
    () =>
      verifyGoogleAccessTokenAndIssueAdminSession(
        'ya29.super-secret-oauth-token',
        { ip: '203.0.113.1', userAgent: 'Chrome/126.0 Windows NT 10.0' },
        {
          findUserFn,
          fetchUserInfoFn: async () => ({ ok: false }),
          logAuditFn,
        }
      ),
    (err: unknown) => err instanceof AuthHttpError && err.status === 401
  );
  assert.equal(events.at(-1)?.event, 'Invalid Token');
  assert.equal(events.at(-1)?.outcome, 'Failed');
  assert.ok(!JSON.stringify(events.at(-1)).includes('ya29.super-secret-oauth-token'));

  // Admin: unauthorized Google email -> Login Denied
  await assert.rejects(
    () =>
      verifyGoogleAccessTokenAndIssueAdminSession(
        'ya29.unauth-token',
        { ip: '203.0.113.2' },
        {
          findUserFn,
          fetchUserInfoFn: async () => ({
            ok: true,
            profile: { email: 'intruder@example.com', email_verified: true, name: 'Intruder' },
          }),
          logAuditFn,
        }
      ),
    (err: unknown) => err instanceof AuthHttpError && err.status === 403
  );
  assert.equal(events.at(-1)?.event, 'Login Denied');
  assert.equal(events.at(-1)?.role, 'Unauthorized');
  assert.equal(events.at(-1)?.email, 'intruder@example.com');

  // Admin: authorized Google email -> Login Success with 8-char session prefix
  const adminSession = await verifyGoogleAccessTokenAndIssueAdminSession(
    'ya29.valid-admin-token',
    { ip: '203.0.113.3' },
    {
      findUserFn,
      fetchUserInfoFn: async () => ({
        ok: true,
        profile: { email: 'admin@org.org', email_verified: true, name: 'Org Admin' },
      }),
      logAuditFn,
    }
  );
  assert.equal(adminSession.user.role, 'Admin');
  assert.equal(events.at(-1)?.event, 'Login Success');
  assert.equal(events.at(-1)?.outcome, 'Success');
  assert.equal(events.at(-1)?.sessionIdPrefix?.length, 8);

  // Viewer: unauthorized email OTP request preserves generic anti-enumeration message & logs OTP Denied
  const sentCodes: string[] = [];
  const deniedOtpRes = await requestViewerOtp('unknown@example.com', '198.51.100.1', {
    findUserFn,
    sendEmailFn: async (_to, code) => {
      sentCodes.push(code);
    },
    logAuditFn,
  });
  assert.match(deniedOtpRes.message, /If this email is registered/i);
  assert.equal(sentCodes.length, 0);
  assert.equal(events.at(-1)?.event, 'OTP Denied');
  assert.equal(events.at(-1)?.role, 'Unauthorized');

  // Viewer: authorized OTP request -> wrong code logs OTP Failed without leaking attempted OTP code
  await requestViewerOtp('viewer@org.org', '198.51.100.2', {
    findUserFn,
    sendEmailFn: async (_to, code) => {
      sentCodes.push(code);
    },
    logAuditFn,
  });
  assert.equal(sentCodes.length, 1);
  const wrongCode = sentCodes[0] === '123456' ? '654321' : '123456';
  await assert.rejects(
    () =>
      verifyViewerOtp('viewer@org.org', wrongCode, {
        findUserFn,
        ip: '198.51.100.2',
        logAuditFn,
      }),
    (err: unknown) => err instanceof AuthHttpError && err.status === 401
  );
  assert.equal(events.at(-1)?.event, 'OTP Failed');
  assert.ok(!JSON.stringify(events.at(-1)).includes(wrongCode));
  assert.ok(!JSON.stringify(events.at(-1)).includes(sentCodes[0]));

  // Viewer: correct OTP succeeds even if audit callback throws/rejects (non-blocking resilience)
  const viewerSession = await verifyViewerOtp('viewer@org.org', sentCodes[0], {
    findUserFn,
    ip: '198.51.100.2',
    country: 'United States (US)',
    logAuditFn: async () => {
      throw new Error('Simulated Google Sheets outage');
    },
  });
  assert.equal(viewerSession.user.email, 'viewer@org.org');
  assert.equal(viewerSession.user.role, 'Viewer');
});

test('resolveCountryFromHeadersAndIp prioritizes proxy geo headers and falls back to offline GeoIP lookup', () => {
  // Trusted proxy headers take precedence
  assert.equal(
    resolveCountryFromHeadersAndIp({ 'x-appengine-country': 'US' }, '127.0.0.1'),
    'United States (US)'
  );
  assert.equal(
    resolveCountryFromHeadersAndIp({ 'cf-ipcountry': 'in' }, '10.0.0.1'),
    'India (IN)'
  );
  assert.equal(
    resolveCountryFromHeadersAndIp({ 'x-country-code': 'T1' }, '8.8.8.8'),
    'Tor (T1)'
  );

  // Unknown proxy placeholder (ZZ) falls back to offline IP database
  assert.equal(
    resolveCountryFromHeadersAndIp({ 'x-appengine-country': 'ZZ' }, '8.8.8.8'),
    'United States (US)'
  );

  // Public IPv4 without headers resolves via offline geoip-country database
  assert.equal(resolveCountryFromHeadersAndIp({}, '8.8.8.8'), 'United States (US)');

  // Private / loopback IPs resolve to Local
  assert.equal(resolveCountryFromHeadersAndIp({}, '127.0.0.1'), 'Local');
  assert.equal(resolveCountryFromHeadersAndIp({}, '::1'), 'Local');
  assert.equal(resolveCountryFromHeadersAndIp({}, '192.168.1.25'), 'Local');
  assert.equal(resolveCountryFromHeadersAndIp({}, '10.12.34.56'), 'Local');

  // Empty or unknown IP resolves to Unknown
  assert.equal(resolveCountryFromHeadersAndIp({}, 'unknown'), 'Unknown');
  assert.equal(resolveCountryFromHeadersAndIp({}, ''), 'Unknown');
});

test('persistLoginAuditEvent upgrades pre-existing 12-column Login_Logs header to include Country in column M', async () => {
  const legacyHeaders = LOGIN_LOGS_HEADERS.slice(0, 12);
  const { client, tabs } = createInMemoryAuditSheetsClient({
    [LOGIN_LOGS_TAB_NAME]: [
      [...legacyHeaders],
      [
        '2026-12-12 08:00:00 AM CST',
        '2026-12-12T14:00:00.000Z',
        'prior@org.org',
        'Prior User',
        'Admin',
        'Google sign-in',
        'Success',
        'Login Success',
        '',
        '8.8.8.8',
        'Chrome on macOS',
        '12345678',
      ],
    ],
  });

  await persistLoginAuditEvent(
    {
      timestamp: new Date('2026-12-12T15:00:00.000Z'),
      email: 'new@org.org',
      name: 'New User',
      role: 'Viewer',
      authMode: 'OTP',
      outcome: 'Success',
      event: 'Login Success',
      ip: '8.8.8.8',
      sessionIdPrefix: '87654321',
    },
    client,
    'test-sheet-id'
  );

  const logs = tabs.get(LOGIN_LOGS_TAB_NAME) ?? [];
  assert.deepEqual(logs[0], [...LOGIN_LOGS_HEADERS]);
  assert.equal(logs.length, 3);
  assert.equal(logs[1][2], 'prior@org.org'); // existing row preserved intact
  assert.equal(logs[2][12], 'United States (US)'); // offline GeoIP lookup populated Country
});
