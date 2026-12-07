import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import {
  DEFAULT_USERS_SPREADSHEET_ID,
  parseAccessControlRows,
} from '../server/accessControl.ts';
import {
  normalizePemPrivateKey,
  parseServiceAccountJsonString,
} from '../server/googleServiceAccount.ts';
import {
  AuthHttpError,
  clearOtpTestState,
  issueSessionToken,
  requestViewerOtp,
  requireAdmin,
  requireAuth,
  revokeSessionToken,
  verifySessionToken,
  verifyViewerOtp,
} from '../server/authService.ts';
import type { AccessControlEntry } from '../src/types/auth.ts';

test('parseServiceAccountJsonString handles literal newlines, outer quotes, base64, and single-line PEM keys', () => {
  const multilineJsonWithRawKeyNewlines = `{
  "type": "service_account",
  "client_email": "reader@demo-project.iam.gserviceaccount.com",
  "private_key": "-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCtestkeybody1234567890
-----END PRIVATE KEY-----
"
}`;

  const parsed1 = parseServiceAccountJsonString(multilineJsonWithRawKeyNewlines);
  assert.ok(parsed1);
  assert.equal(parsed1.clientEmail, 'reader@demo-project.iam.gserviceaccount.com');
  assert.ok(parsed1.privateKey.startsWith('-----BEGIN PRIVATE KEY-----\n'));
  assert.ok(parsed1.privateKey.endsWith('-----END PRIVATE KEY-----\n'));

  const wrappedQuoted = `'{"client_email":"reader2@demo.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY----- ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -----END PRIVATE KEY-----"}'`;
  const parsed2 = parseServiceAccountJsonString(wrappedQuoted);
  assert.ok(parsed2);
  assert.equal(parsed2.clientEmail, 'reader2@demo.iam.gserviceaccount.com');
  assert.equal(
    parsed2.privateKey,
    '-----BEGIN PRIVATE KEY-----\nABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n-----END PRIVATE KEY-----\n'
  );

  const normalizedKey = normalizePemPrivateKey(
    '"-----BEGIN PRIVATE KEY-----\\\\nAAAABBBBCCCC\\\\n-----END PRIVATE KEY-----\\\\n"'
  );
  assert.equal(
    normalizedKey,
    '-----BEGIN PRIVATE KEY-----\nAAAABBBBCCCC\n-----END PRIVATE KEY-----\n'
  );
});

test('parseAccessControlRows parses Admin (Google sign-in), Viewer (OTP), status flags, and alternate headers', () => {
  assert.equal(DEFAULT_USERS_SPREADSHEET_ID, '1zGosTfypLYDwTHgA3PF1HpThuDcYhb3taANrz2GFrpo');

  const rows = [
    ['Email', 'Role', 'Authentication Mode', 'Name', 'Status'],
    ['GhoseDhdbs@gmail.com', 'Admin', 'Google sign-in', 'Admin User', 'Active'],
    ['viewer1@example.com', 'Viewer', 'OTP', 'Viewer One', ''],
    ['revoked@example.com', 'Viewer', 'OTP', 'Revoked User', 'Inactive'],
    ['invalid-not-email', 'Viewer', 'OTP', 'Bad Row', 'Active'],
  ];

  const entries = parseAccessControlRows(rows);
  assert.equal(entries.length, 3);

  const admin = entries.find((e) => e.email === 'ghosedhdbs@gmail.com');
  assert.ok(admin);
  assert.equal(admin.role, 'Admin');
  assert.equal(admin.authMode, 'Google sign-in');
  assert.equal(admin.isActive, true);

  const viewer = entries.find((e) => e.email === 'viewer1@example.com');
  assert.ok(viewer);
  assert.equal(viewer.role, 'Viewer');
  assert.equal(viewer.authMode, 'OTP');
  assert.equal(viewer.isActive, true);

  const revoked = entries.find((e) => e.email === 'revoked@example.com');
  assert.ok(revoked);
  assert.equal(revoked.isActive, false);
});

test('parseAccessControlRows supports headerless [Email, Role, Auth Mode] layouts', () => {
  const entries = parseAccessControlRows([
    ['admin@org.org', 'Admin', 'Google sign-in'],
    ['member@org.org', 'Viewer', 'OTP'],
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].role, 'Admin');
  assert.equal(entries[0].authMode, 'Google sign-in');
  assert.equal(entries[1].role, 'Viewer');
  assert.equal(entries[1].authMode, 'OTP');
});

test('session tokens verify cleanly, reject tampering, and honor revocation', () => {
  clearOtpTestState();
  const issued = issueSessionToken({
    email: 'viewer@example.com',
    name: 'Viewer',
    role: 'Viewer',
    authMode: 'OTP',
  });

  const verified = verifySessionToken(issued.sessionToken);
  assert.ok(verified);
  assert.equal(verified.email, 'viewer@example.com');
  assert.equal(verified.role, 'Viewer');
  assert.equal(verified.authMode, 'OTP');

  // Tampering with signature must fail
  const tampered = `${issued.sessionToken.slice(0, -4)}AAAA`;
  assert.equal(verifySessionToken(tampered), null);

  // Revocation must immediately invalidate token
  revokeSessionToken(issued.sessionToken);
  assert.equal(verifySessionToken(issued.sessionToken), null);
});

test('OTP lifecycle issues single-use 6-digit code for active Viewer, blocks reuse, and prevents enumeration', async () => {
  clearOtpTestState();
  const mockUsers: AccessControlEntry[] = [
    {
      email: 'ghosedhdbs@gmail.com',
      name: 'Admin',
      role: 'Admin',
      authMode: 'Google sign-in',
      isActive: true,
      sheetRowNumber: 2,
    },
    {
      email: 'viewer@example.com',
      name: 'Viewer One',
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

  const sentEmails: Array<{ to: string; code: string }> = [];
  const sendEmailFn = async (to: string, code: string) => {
    sentEmails.push({ to, code });
  };

  // Unauthorized or Admin-Google-only user gets generic response and NO email is sent
  const unknownRes = await requestViewerOtp('ghosedhdbs@gmail.com', '127.0.0.1', {
    findUserFn,
    sendEmailFn,
  });
  assert.match(unknownRes.message, /If this email is registered/i);
  assert.equal(sentEmails.length, 0);

  // Authorized Viewer receives a 6-digit OTP
  await requestViewerOtp('Viewer@Example.com', '127.0.0.1', {
    findUserFn,
    sendEmailFn,
  });
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'viewer@example.com');
  assert.match(sentEmails[0].code, /^\d{6}$/);

  // Immediate resend hits cooldown
  await assert.rejects(
    () =>
      requestViewerOtp('viewer@example.com', '127.0.0.1', {
        findUserFn,
        sendEmailFn,
      }),
    (err: unknown) => err instanceof AuthHttpError && err.status === 429
  );

  // Wrong code is rejected
  const wrongCode = sentEmails[0].code === '000000' ? '999999' : '000000';
  await assert.rejects(
    () => verifyViewerOtp('viewer@example.com', wrongCode, { findUserFn }),
    (err: unknown) => err instanceof AuthHttpError && err.status === 401
  );

  // Correct code issues Viewer OTP session
  const session = await verifyViewerOtp('viewer@example.com', sentEmails[0].code, {
    findUserFn,
  });
  assert.equal(session.user.email, 'viewer@example.com');
  assert.equal(session.user.role, 'Viewer');
  assert.equal(session.user.authMode, 'OTP');
  assert.ok(verifySessionToken(session.sessionToken));

  // Reusing the same OTP fails (single-use)
  await assert.rejects(
    () => verifyViewerOtp('viewer@example.com', sentEmails[0].code, { findUserFn }),
    (err: unknown) => err instanceof AuthHttpError && err.status === 401
  );
});

test('requireAuth and requireAdmin enforce Viewer vs Admin RBAC boundaries', () => {
  clearOtpTestState();
  const viewerSession = issueSessionToken({
    email: 'viewer@example.com',
    name: 'Viewer',
    role: 'Viewer',
    authMode: 'OTP',
  });
  const adminSession = issueSessionToken({
    email: 'ghosedhdbs@gmail.com',
    name: 'Admin',
    role: 'Admin',
    authMode: 'Google sign-in',
  });

  const runMiddleware = (
    mw: (req: Request, res: Response, next: () => void) => void,
    authHeader?: string
  ) => {
    let statusCode = 200;
    let body: unknown = null;
    let nextCalled = false;
    const req = {
      headers: authHeader ? { authorization: authHeader } : {},
    } as Request;
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        body = payload;
        return this;
      },
    } as unknown as Response;

    mw(req, res, () => {
      nextCalled = true;
    });
    return { statusCode, body, nextCalled };
  };

  // Unauthenticated blocked on requireAuth
  assert.equal(runMiddleware(requireAuth).statusCode, 401);

  // Viewer allowed on requireAuth, blocked with 403 on requireAdmin
  assert.equal(
    runMiddleware(requireAuth, `Bearer ${viewerSession.sessionToken}`).nextCalled,
    true
  );
  const viewerOnAdmin = runMiddleware(
    requireAdmin,
    `Bearer ${viewerSession.sessionToken}`
  );
  assert.equal(viewerOnAdmin.nextCalled, false);
  assert.equal(viewerOnAdmin.statusCode, 403);

  // Admin allowed on both requireAuth and requireAdmin
  assert.equal(
    runMiddleware(requireAuth, `Bearer ${adminSession.sessionToken}`).nextCalled,
    true
  );
  assert.equal(
    runMiddleware(requireAdmin, `Bearer ${adminSession.sessionToken}`).nextCalled,
    true
  );
});
