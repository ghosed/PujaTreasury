import crypto from 'node:crypto';

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const ALLOWED_TOKEN_HOSTS = new Set(['oauth2.googleapis.com', 'accounts.google.com']);
const SHEETS_READONLY_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';

export interface ServiceAccountCredentials {
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

interface CachedAccessToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedAccessToken | null = null;

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function validateTokenUri(rawUri: unknown): string {
  if (typeof rawUri !== 'string' || !rawUri.trim()) {
    return DEFAULT_TOKEN_URI;
  }
  try {
    const parsed = new URL(stripOuterQuotes(rawUri));
    if (parsed.protocol !== 'https:' || !ALLOWED_TOKEN_HOSTS.has(parsed.hostname.toLowerCase())) {
      return DEFAULT_TOKEN_URI;
    }
    return parsed.toString();
  } catch {
    return DEFAULT_TOKEN_URI;
  }
}

/**
 * Normalizes a PEM private key pasted into environment variables (escaped \n,
 * double-escaped \\n, wrapping quotes, or single-line space-collapsed keys).
 */
export function normalizePemPrivateKey(rawKey: string): string {
  let key = stripOuterQuotes(rawKey)
    .replace(/\\\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim();

  const pemMatch =
    /-----BEGIN ([A-Z0-9 ]+?)-----([\s\S]*?)-----END ([A-Z0-9 ]+?)-----/.exec(key);
  if (pemMatch) {
    const label = pemMatch[1].trim();
    const base64Body = pemMatch[2].replace(/\s+/g, '');
    const wrappedBody = base64Body.replace(/(.{64})/g, '$1\n').trim();
    key = `-----BEGIN ${label}-----\n${wrappedBody}\n-----END ${label}-----\n`;
  }

  return key;
}

function escapeLiteralNewlinesInsideJsonStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }
  }
  return out;
}

export function parseServiceAccountJsonString(
  rawInput: string
): ServiceAccountCredentials | null {
  const candidates: string[] = [];
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  candidates.push(trimmed);
  const unquoted = stripOuterQuotes(trimmed);
  if (unquoted !== trimmed) {
    candidates.push(unquoted);
  }
  // If escaped JSON string was pasted inside quotes (e.g. "{\"type\":...}")
  if (unquoted.includes('\\"')) {
    candidates.push(unquoted.replace(/\\"/g, '"'));
  }

  // Try direct JSON.parse, then newline-sanitized JSON.parse, then base64 decode
  for (const candidate of candidates) {
    for (const attempt of [candidate, escapeLiteralNewlinesInsideJsonStrings(candidate)]) {
      try {
        const parsed = JSON.parse(attempt) as Record<string, unknown>;
        if (
          parsed &&
          typeof parsed === 'object' &&
          typeof parsed.client_email === 'string' &&
          parsed.client_email.trim() &&
          typeof parsed.private_key === 'string' &&
          parsed.private_key.trim()
        ) {
          return {
            clientEmail: parsed.client_email.trim(),
            privateKey: normalizePemPrivateKey(parsed.private_key),
            tokenUri: validateTokenUri(parsed.token_uri),
          };
        }
      } catch {
        // try next strategy
      }
    }

    // Try base64-encoded JSON
    try {
      const decoded = Buffer.from(candidate, 'base64').toString('utf8').trim();
      if (decoded.startsWith('{')) {
        const parsed = JSON.parse(
          escapeLiteralNewlinesInsideJsonStrings(decoded)
        ) as Record<string, unknown>;
        if (
          parsed &&
          typeof parsed.client_email === 'string' &&
          parsed.client_email.trim() &&
          typeof parsed.private_key === 'string' &&
          parsed.private_key.trim()
        ) {
          return {
            clientEmail: parsed.client_email.trim(),
            privateKey: normalizePemPrivateKey(parsed.private_key),
            tokenUri: validateTokenUri(parsed.token_uri),
          };
        }
      }
    } catch {
      // try next strategy
    }
  }

  // Regex fallback for mildly malformed JSON (e.g., broken escapes in private_key)
  const emailMatch = /"client_email"\s*:\s*"([^"]+)"/.exec(unquoted);
  const keyMatch =
    /"private_key"\s*:\s*"([\s\S]*?-----END [A-Z0-9 ]+?-----(?:\\n|\s)*)"/.exec(unquoted);
  const tokenUriMatch = /"token_uri"\s*:\s*"([^"]+)"/.exec(unquoted);

  if (emailMatch?.[1] && keyMatch?.[1]) {
    return {
      clientEmail: emailMatch[1].trim(),
      privateKey: normalizePemPrivateKey(keyMatch[1]),
      tokenUri: validateTokenUri(tokenUriMatch?.[1]),
    };
  }

  return null;
}

export function getServiceAccountConfigDiagnostic(): {
  configured: boolean;
  reason?: string;
} {
  const creds = loadServiceAccountCredentials();
  if (creds) {
    return { configured: true };
  }

  const rawJsonEnv = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  const emailEnv = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const keyEnv = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();

  if (rawJsonEnv) {
    return {
      configured: false,
      reason:
        'GOOGLE_SERVICE_ACCOUNT_JSON is set, but could not be parsed as valid Service Account JSON containing client_email and private_key.',
    };
  }
  if (emailEnv && !keyEnv) {
    return {
      configured: false,
      reason:
        'GOOGLE_SERVICE_ACCOUNT_EMAIL is set, but GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is missing.',
    };
  }
  if (!emailEnv && keyEnv) {
    return {
      configured: false,
      reason:
        'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY is set, but GOOGLE_SERVICE_ACCOUNT_EMAIL is missing.',
    };
  }
  return {
    configured: false,
    reason:
      'GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) is not set.',
  };
}

export function loadServiceAccountCredentials(): ServiceAccountCredentials | null {
  const rawJsonEnv = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJsonEnv) {
    const parsed = parseServiceAccountJsonString(rawJsonEnv);
    if (parsed) {
      return parsed;
    }
  }

  const emailEnv = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
    ? stripOuterQuotes(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL)
    : '';
  const keyEnv = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim() ?? '';
  if (emailEnv && keyEnv) {
    return {
      clientEmail: emailEnv,
      privateKey: normalizePemPrivateKey(keyEnv),
      tokenUri: DEFAULT_TOKEN_URI,
    };
  }

  return null;
}

export function isServiceAccountConfigured(): boolean {
  return loadServiceAccountCredentials() !== null;
}

export function clearServiceAccountTokenCache(): void {
  cachedToken = null;
}

export async function getServiceAccountAccessToken(): Promise<string> {
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.accessToken;
  }

  const creds = loadServiceAccountCredentials();
  if (!creds) {
    const diag = getServiceAccountConfigDiagnostic();
    throw new Error(
      `Google Service Account is not configured on the server. ${diag.reason ?? 'Set GOOGLE_SERVICE_ACCOUNT_JSON in Secrets.'}`
    );
  }

  const iat = Math.floor(now / 1000);
  const exp = iat + 3600;

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: SHEETS_READONLY_SCOPE,
      aud: creds.tokenUri,
      iat,
      exp,
    })
  );

  const unsignedJwt = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedJwt);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.privateKey));
  const assertion = `${unsignedJwt}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const resp = await fetch(creds.tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    let detail = `status ${resp.status}`;
    try {
      const errBody = (await resp.json()) as { error_description?: string; error?: string };
      detail = errBody.error_description || errBody.error || detail;
    } catch {
      // ignore parse failure
    }
    throw new Error(`Failed to obtain Google Service Account access token (${detail}).`);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Google OAuth token response did not include an access token.');
  }

  const expiresInSec =
    typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
      ? data.expires_in
      : 3600;

  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: now + expiresInSec * 1000,
  };

  return data.access_token;
}
