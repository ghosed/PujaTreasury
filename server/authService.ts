import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type {
  AuthConfigStatus,
  AuthSessionResponse,
  AuthSessionUser,
  UserRole,
} from '../src/types/auth.ts';
import {
  findAuthorizedUser,
  getUsersSpreadsheetId,
  isValidEmailFormat,
} from './accessControl.ts';
import {
  getServiceAccountConfigDiagnostic,
  isServiceAccountConfigured,
} from './googleServiceAccount.ts';
import { isOtpMailerConfigured, sendOtpEmail } from './otpMailer.ts';
import {
  dispatchLoginAuditEvent,
  type LoginAuditEvent,
  type LoginRequestMeta,
} from './loginAuditLogger.ts';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const OTP_RESEND_COOLDOWN_MS = 30 * 1000; // 30 seconds
const OTP_MAX_VERIFY_ATTEMPTS = 5;
const OTP_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const OTP_MAX_REQUESTS_PER_EMAIL = 5;
const OTP_MAX_REQUESTS_PER_IP = 15;

// Ephemeral fallback key when SESSION_SECRET is not configured in process.env
const FALLBACK_SIGNING_SECRET = crypto.randomBytes(32);

function getSigningSecret(): Buffer {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  return FALLBACK_SIGNING_SECRET;
}

interface SignedSessionPayload {
  sid: string;
  email: string;
  name: string;
  role: UserRole;
  authMode: 'Google sign-in' | 'OTP';
  iat: number;
  exp: number;
}

interface PendingOtpRecord {
  email: string;
  name: string;
  codeHash: Buffer;
  requestedAt: number;
  expiresAt: number;
  attempts: number;
}

const pendingOtps = new Map<string, PendingOtpRecord>();
const emailRequestHistory = new Map<string, number[]>();
const ipRequestHistory = new Map<string, number[]>();
const revokedSessionIds = new Map<string, number>(); // sid -> expMs

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecodeToBuffer(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function computeHmac(data: string): Buffer {
  return crypto.createHmac('sha256', getSigningSecret()).update(data).digest();
}

function hashOtp(email: string, code: string): Buffer {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`otp:${email.toLowerCase()}:${code}`)
    .digest();
}

function pruneStaleState(now: number): void {
  for (const [email, rec] of pendingOtps.entries()) {
    if (rec.expiresAt <= now) {
      pendingOtps.delete(email);
    }
  }
  for (const [sid, exp] of revokedSessionIds.entries()) {
    if (exp <= now) {
      revokedSessionIds.delete(sid);
    }
  }
}

function recordAndCheckRateLimit(
  bucket: Map<string, number[]>,
  key: string,
  maxRequests: number,
  now: number
): boolean {
  const timestamps = (bucket.get(key) ?? []).filter((t) => now - t < OTP_RATE_WINDOW_MS);
  if (timestamps.length >= maxRequests) {
    bucket.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  bucket.set(key, timestamps);
  return true;
}

export function issueSessionToken(user: AuthSessionUser): AuthSessionResponse {
  const now = Date.now();
  const exp = now + SESSION_TTL_MS;
  const payload: SignedSessionPayload = {
    sid: crypto.randomUUID(),
    email: user.email.trim().toLowerCase(),
    name: user.name.trim() || user.email.trim().toLowerCase(),
    role: user.role,
    authMode: user.authMode,
    iat: now,
    exp,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(computeHmac(encodedPayload));
  return {
    sessionToken: `${encodedPayload}.${sig}`,
    user: {
      email: payload.email,
      name: payload.name,
      role: payload.role,
      authMode: payload.authMode,
    },
    expiresAt: new Date(exp).toISOString(),
  };
}

export function verifySessionToken(token: string): SignedSessionPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSigBuf = computeHmac(encodedPayload);
  let providedSigBuf: Buffer;
  try {
    providedSigBuf = base64UrlDecodeToBuffer(providedSig);
  } catch {
    return null;
  }

  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !crypto.timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    return null;
  }

  let parsed: SignedSessionPayload;
  try {
    parsed = JSON.parse(
      base64UrlDecodeToBuffer(encodedPayload).toString('utf8')
    ) as SignedSessionPayload;
  } catch {
    return null;
  }

  const now = Date.now();
  if (
    !parsed ||
    typeof parsed.sid !== 'string' ||
    typeof parsed.email !== 'string' ||
    (parsed.role !== 'Admin' && parsed.role !== 'Viewer') ||
    (parsed.authMode !== 'Google sign-in' && parsed.authMode !== 'OTP') ||
    typeof parsed.exp !== 'number' ||
    parsed.exp <= now
  ) {
    return null;
  }

  if (revokedSessionIds.has(parsed.sid)) {
    return null;
  }

  return parsed;
}

export function revokeSessionToken(token: string): void {
  const verified = verifySessionToken(token);
  if (verified) {
    revokedSessionIds.set(verified.sid, verified.exp);
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export function getAuthConfigStatus(): AuthConfigStatus {
  const saDiag = getServiceAccountConfigDiagnostic();
  const otpMailerConfigured = isOtpMailerConfigured();
  return {
    otpEnabled: saDiag.configured && otpMailerConfigured,
    serviceAccountConfigured: saDiag.configured,
    ...(saDiag.reason ? { serviceAccountReason: saDiag.reason } : {}),
    otpMailerConfigured,
    usersSpreadsheetId: getUsersSpreadsheetId(),
  };
}

export class AuthHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AuthHttpError';
    this.status = status;
  }
}

function safeEmitLoginAudit(
  event: LoginAuditEvent,
  logAuditFn?: (event: LoginAuditEvent) => void | Promise<void>,
  useDefaultDispatcher = true
): void {
  const fn = logAuditFn ?? (useDefaultDispatcher ? dispatchLoginAuditEvent : undefined);
  if (!fn) return;
  try {
    void Promise.resolve(fn(event)).catch((err: unknown) => {
      console.warn('[loginAudit] Audit callback failed:', err instanceof Error ? err.message : err);
    });
  } catch (err) {
    console.warn('[loginAudit] Audit callback threw:', err instanceof Error ? err.message : err);
  }
}

export async function verifyGoogleAccessTokenAndIssueAdminSession(
  googleAccessToken: string,
  meta?: LoginRequestMeta,
  options?: {
    findUserFn?: typeof findAuthorizedUser;
    fetchUserInfoFn?: (token: string) => Promise<{
      ok: boolean;
      profile?: { email?: string; email_verified?: boolean; name?: string };
    }>;
    logAuditFn?: (event: LoginAuditEvent) => void | Promise<void>;
  }
): Promise<AuthSessionResponse> {
  const token = googleAccessToken.trim();
  const useDefaultInfra = !options?.findUserFn && !options?.fetchUserInfoFn;
  if (!token) {
    safeEmitLoginAudit(
      {
        email: '(unknown)',
        role: 'Admin',
        authMode: 'Google sign-in',
        outcome: 'Failed',
        event: 'Invalid Token',
        reason: 'Missing Google access token',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        country: meta?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError('Google access token is required.', 400);
  }

  let profile: { email?: string; email_verified?: boolean; name?: string } | undefined;
  let userInfoOk = false;

  if (options?.fetchUserInfoFn) {
    const res = await options.fetchUserInfoFn(token);
    userInfoOk = res.ok;
    profile = res.profile;
  } else {
    const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
    });
    userInfoOk = userInfoRes.ok;
    if (userInfoOk) {
      profile = (await userInfoRes.json()) as {
        email?: string;
        email_verified?: boolean;
        name?: string;
      };
    }
  }

  if (!userInfoOk || !profile) {
    safeEmitLoginAudit(
      {
        email: '(unknown)',
        role: 'Admin',
        authMode: 'Google sign-in',
        outcome: 'Failed',
        event: 'Invalid Token',
        reason: 'Unable to verify Google OAuth session token',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        country: meta?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      'Unable to verify your Google sign-in session. Please sign in with Google again.',
      401
    );
  }

  const verifiedEmail = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const profileName = profile.name?.trim() || '';
  if (!verifiedEmail || !isValidEmailFormat(verifiedEmail) || profile.email_verified === false) {
    safeEmitLoginAudit(
      {
        email: verifiedEmail || '(unknown)',
        name: profileName,
        role: 'Unauthorized',
        authMode: 'Google sign-in',
        outcome: 'Failed',
        event: 'Login Denied',
        reason: 'Google account does not have a verified email address',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        country: meta?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError('Your Google account does not have a verified email address.', 403);
  }

  const lookupFn = options?.findUserFn ?? findAuthorizedUser;
  let authorizedUser;
  try {
    authorizedUser = await lookupFn(verifiedEmail, 'Admin', 'Google sign-in', token);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unable to read AI_Chatbot_Users sheet.';
    throw new AuthHttpError(detail, 502);
  }

  if (!authorizedUser) {
    safeEmitLoginAudit(
      {
        email: verifiedEmail,
        name: profileName,
        role: 'Unauthorized',
        authMode: 'Google sign-in',
        outcome: 'Failed',
        event: 'Login Denied',
        reason: 'Account not authorized or inactive for Admin (Google sign-in) access',
        ip: meta?.ip,
        userAgent: meta?.userAgent,
        country: meta?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      `Account "${verifiedEmail}" is not authorized for Admin (Google sign-in) access in AI_Chatbot_Users. If you have Viewer (OTP) access, sign in using Email OTP instead.`,
      403
    );
  }

  const session = issueSessionToken({
    email: authorizedUser.email,
    name: profileName || authorizedUser.name,
    role: 'Admin',
    authMode: 'Google sign-in',
  });
  const verifiedPayload = verifySessionToken(session.sessionToken);

  safeEmitLoginAudit(
    {
      email: authorizedUser.email,
      name: session.user.name,
      role: 'Admin',
      authMode: 'Google sign-in',
      outcome: 'Success',
      event: 'Login Success',
      ip: meta?.ip,
      userAgent: meta?.userAgent,
      country: meta?.country,
      sessionIdPrefix: verifiedPayload?.sid.slice(0, 8),
      fallbackAccessToken: token,
    },
    options?.logAuditFn,
    useDefaultInfra
  );

  return session;
}

export interface OtpRequestResult {
  message: string;
  expiresInSeconds: number;
}

export async function requestViewerOtp(
  rawEmail: string,
  clientIp: string,
  options?: {
    sendEmailFn?: (toEmail: string, code: string, name?: string) => Promise<void>;
    findUserFn?: typeof findAuthorizedUser;
    userAgent?: string;
    country?: string;
    logAuditFn?: (event: LoginAuditEvent) => void | Promise<void>;
  }
): Promise<OtpRequestResult> {
  const email = rawEmail.trim().toLowerCase();
  if (!isValidEmailFormat(email)) {
    throw new AuthHttpError('Please enter a valid email address.', 400);
  }

  const useDefaultInfra = !options?.sendEmailFn && !options?.findUserFn;
  if (useDefaultInfra) {
    if (!isServiceAccountConfigured()) {
      throw new AuthHttpError(
        'OTP sign-in is not yet configured: set GOOGLE_SERVICE_ACCOUNT_JSON in server Secrets and share AI_Chatbot_Users, Expense_Ledger, and Bank_Ledger with the service account email as Viewer.',
        503
      );
    }
    if (!isOtpMailerConfigured()) {
      throw new AuthHttpError(
        'OTP email delivery is not yet configured: set either RESEND_API_KEY + OTP_FROM_EMAIL or SMTP_HOST, SMTP_USER, and SMTP_PASS in server Secrets.',
        503
      );
    }
  }

  const now = Date.now();
  pruneStaleState(now);

  const existing = pendingOtps.get(email);
  if (existing && now - existing.requestedAt < OTP_RESEND_COOLDOWN_MS) {
    const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - existing.requestedAt)) / 1000);
    safeEmitLoginAudit(
      {
        email,
        name: existing.name,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'Rate Limited',
        reason: 'OTP resend cooldown active',
        ip: clientIp,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      `Please wait ${waitSec} seconds before requesting another verification code.`,
      429
    );
  }

  if (
    !recordAndCheckRateLimit(ipRequestHistory, clientIp || 'unknown', OTP_MAX_REQUESTS_PER_IP, now) ||
    !recordAndCheckRateLimit(emailRequestHistory, email, OTP_MAX_REQUESTS_PER_EMAIL, now)
  ) {
    safeEmitLoginAudit(
      {
        email,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'Rate Limited',
        reason: 'Too many OTP requests within 15-minute window',
        ip: clientIp,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      'Too many verification code requests. Please wait 15 minutes before trying again.',
      429
    );
  }

  const lookupFn = options?.findUserFn ?? findAuthorizedUser;
  let authorizedViewer;
  try {
    authorizedViewer = await lookupFn(email, 'Viewer', 'OTP');
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Unable to check AI_Chatbot_Users sheet.';
    throw new AuthHttpError(detail, 502);
  }

  // Anti-enumeration: return generic success message even if not listed, while logging silently
  if (!authorizedViewer) {
    safeEmitLoginAudit(
      {
        email,
        role: 'Unauthorized',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'OTP Denied',
        reason: 'Email not registered or inactive for Viewer (OTP) access',
        ip: clientIp,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    return {
      message:
        'If this email is registered for Viewer (OTP) access in AI_Chatbot_Users, a 6-digit verification code has been sent.',
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    };
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = hashOtp(email, code);

  const mailFn = options?.sendEmailFn ?? sendOtpEmail;
  await mailFn(authorizedViewer.email, code, authorizedViewer.name);

  pendingOtps.set(email, {
    email: authorizedViewer.email,
    name: authorizedViewer.name,
    codeHash,
    requestedAt: now,
    expiresAt: now + OTP_TTL_MS,
    attempts: 0,
  });

  return {
    message:
      'If this email is registered for Viewer (OTP) access in AI_Chatbot_Users, a 6-digit verification code has been sent.',
    expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
  };
}

export async function verifyViewerOtp(
  rawEmail: string,
  rawCode: string,
  options?: {
    findUserFn?: typeof findAuthorizedUser;
    ip?: string;
    userAgent?: string;
    country?: string;
    logAuditFn?: (event: LoginAuditEvent) => void | Promise<void>;
  }
): Promise<AuthSessionResponse> {
  const email = rawEmail.trim().toLowerCase();
  const code = rawCode.replace(/\s+/g, '');
  const useDefaultInfra = !options?.findUserFn;

  if (!isValidEmailFormat(email)) {
    throw new AuthHttpError('Please enter a valid email address.', 400);
  }
  if (!/^\d{6}$/.test(code)) {
    safeEmitLoginAudit(
      {
        email,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'OTP Failed',
        reason: 'Malformed verification code',
        ip: options?.ip,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError('Please enter the 6-digit verification code.', 400);
  }

  const now = Date.now();
  pruneStaleState(now);

  const record = pendingOtps.get(email);
  if (!record || record.expiresAt <= now) {
    pendingOtps.delete(email);
    safeEmitLoginAudit(
      {
        email,
        name: record?.name,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'OTP Failed',
        reason: 'Invalid or expired verification code',
        ip: options?.ip,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError('Invalid or expired verification code. Please request a new code.', 401);
  }

  if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
    pendingOtps.delete(email);
    safeEmitLoginAudit(
      {
        email,
        name: record.name,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'Rate Limited',
        reason: 'Maximum OTP verification attempts exceeded',
        ip: options?.ip,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      'Too many invalid attempts for this code. Please request a new verification code.',
      429
    );
  }

  const providedHash = hashOtp(email, code);
  const matched =
    providedHash.length === record.codeHash.length &&
    crypto.timingSafeEqual(providedHash, record.codeHash);

  if (!matched) {
    record.attempts += 1;
    if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      pendingOtps.delete(email);
      safeEmitLoginAudit(
        {
          email,
          name: record.name,
          role: 'Viewer',
          authMode: 'OTP',
          outcome: 'Failed',
          event: 'Rate Limited',
          reason: 'Too many invalid OTP attempts',
          ip: options?.ip,
          userAgent: options?.userAgent,
          country: options?.country,
        },
        options?.logAuditFn,
        useDefaultInfra
      );
      throw new AuthHttpError(
        'Too many invalid attempts for this code. Please request a new verification code.',
        429
      );
    }
    safeEmitLoginAudit(
      {
        email,
        name: record.name,
        role: 'Viewer',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'OTP Failed',
        reason: `Incorrect verification code (attempt ${record.attempts} of ${OTP_MAX_VERIFY_ATTEMPTS})`,
        ip: options?.ip,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError('Invalid or expired verification code.', 401);
  }

  // Single-use OTP: delete immediately upon match
  pendingOtps.delete(email);

  // Re-verify active Viewer role in AI_Chatbot_Users before issuing session
  const lookupFn = options?.findUserFn ?? findAuthorizedUser;
  const authorizedViewer = await lookupFn(email, 'Viewer', 'OTP');
  if (!authorizedViewer) {
    safeEmitLoginAudit(
      {
        email,
        name: record.name,
        role: 'Unauthorized',
        authMode: 'OTP',
        outcome: 'Failed',
        event: 'Login Denied',
        reason: 'Viewer OTP access is no longer active in AI_Chatbot_Users',
        ip: options?.ip,
        userAgent: options?.userAgent,
        country: options?.country,
      },
      options?.logAuditFn,
      useDefaultInfra
    );
    throw new AuthHttpError(
      'Viewer OTP access for this email is no longer active in AI_Chatbot_Users.',
      403
    );
  }

  const session = issueSessionToken({
    email: authorizedViewer.email,
    name: authorizedViewer.name,
    role: 'Viewer',
    authMode: 'OTP',
  });
  const verifiedPayload = verifySessionToken(session.sessionToken);

  safeEmitLoginAudit(
    {
      email: authorizedViewer.email,
      name: authorizedViewer.name,
      role: 'Viewer',
      authMode: 'OTP',
      outcome: 'Success',
      event: 'Login Success',
      ip: options?.ip,
      userAgent: options?.userAgent,
      country: options?.country,
      sessionIdPrefix: verifiedPayload?.sid.slice(0, 8),
    },
    options?.logAuditFn,
    useDefaultInfra
  );

  return session;
}

export function clearOtpTestState(): void {
  pendingOtps.clear();
  emailRequestHistory.clear();
  ipRequestHistory.clear();
  revokedSessionIds.clear();
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthSessionUser;
  authToken?: string;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const verified = verifySessionToken(token);
  if (!verified) {
    res.status(401).json({ error: 'Your session has expired or is invalid. Please sign in again.' });
    return;
  }

  const authedReq = req as AuthenticatedRequest;
  authedReq.authUser = {
    email: verified.email,
    name: verified.name,
    role: verified.role,
    authMode: verified.authMode,
  };
  authedReq.authToken = token;
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    const authedReq = req as AuthenticatedRequest;
    if (authedReq.authUser?.role !== 'Admin') {
      res.status(403).json({
        error: 'Admin access is required for this action. Viewer accounts are restricted to the AI Chatbot.',
      });
      return;
    }
    next();
  });
}
