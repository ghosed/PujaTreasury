import {
  type GenerateContentParameters,
  type GenerateContentResponse,
  GoogleGenAI,
  ThinkingLevel,
} from '@google/genai';

export const PRIMARY_CHAT_MODEL = 'gemini-4-hydrogen';
export const FALLBACK_CHAT_MODEL = 'gemini-3.1-flash-lite';

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Check Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message?: unknown }).message ?? '');
  }
  return String(err ?? '');
}

export function extractErrorStatus(err: unknown): number | null {
  if (err && typeof err === 'object') {
    const maybeStatus =
      (err as { status?: unknown }).status ??
      (err as { statusCode?: unknown }).statusCode ??
      (err as { code?: unknown }).code;
    if (typeof maybeStatus === 'number' && Number.isFinite(maybeStatus)) {
      return maybeStatus;
    }
  }
  const msg = extractErrorMessage(err);
  if (
    /RESOURCE_EXHAUSTED/i.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*429\b|\b429\s+(?:Too Many Requests|RESOURCE_EXHAUSTED)/i.test(msg)
  ) {
    return 429;
  }
  if (
    /PERMISSION_DENIED/i.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*403\b|\b403\s+Forbidden/i.test(msg)
  ) {
    return 403;
  }
  if (
    /NOT_FOUND/i.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*404\b|\b404\s+Not Found/i.test(msg)
  ) {
    return 404;
  }
  if (
    /INVALID_ARGUMENT/i.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*400\b|\b400\s+Bad Request/i.test(msg)
  ) {
    return 400;
  }
  if (
    /UNAVAILABLE/i.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*503\b|\b503\s+Service Unavailable/i.test(msg)
  ) {
    return 503;
  }
  if (
    /\bINTERNAL\b/.test(msg) ||
    /(?:status|code|http)\s*[:=]?\s*500\b|\b500\s+Internal/i.test(msg)
  ) {
    return 500;
  }
  return null;
}

export function isRateLimitOrQuotaError(err: unknown): boolean {
  const status = extractErrorStatus(err);
  if (status === 429) return true;
  const msg = extractErrorMessage(err);
  return (
    /RESOURCE_EXHAUSTED/i.test(msg) ||
    /rate\s*limit/i.test(msg) ||
    /quota\s*exceeded/i.test(msg) ||
    /too\s*many\s*requests/i.test(msg)
  );
}

export function isPermanentQuotaZeroError(err: unknown): boolean {
  const msg = extractErrorMessage(err);
  return (
    /limit:\s*0\b/i.test(msg) ||
    /PerDay/i.test(msg) ||
    /daily\s+limit/i.test(msg) ||
    /requests_per_day/i.test(msg)
  );
}

export function isTransientGeminiError(err: unknown): boolean {
  if (isRateLimitOrQuotaError(err)) return true;
  const status = extractErrorStatus(err);
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = extractErrorMessage(err);
  return /UNAVAILABLE|INTERNAL|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(msg);
}

export function shouldFallbackModelOnError(err: unknown): boolean {
  if (isRateLimitOrQuotaError(err)) return true;
  const status = extractErrorStatus(err);
  return status === 503 || status === 404;
}

export function parseRetryDelayMs(err: unknown): number | null {
  const msg = extractErrorMessage(err);
  const retryInMatch = /retry\s+in\s+(\d+(?:\.\d+)?)\s*(ms|s)/i.exec(msg);
  if (retryInMatch) {
    const val = Number.parseFloat(retryInMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      const ms = retryInMatch[2].toLowerCase() === 'ms' ? val : val * 1000;
      return Math.min(Math.max(Math.round(ms), 800), 8000);
    }
  }
  const jsonDelayMatch = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(msg);
  if (jsonDelayMatch) {
    const secs = Number.parseFloat(jsonDelayMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(Math.max(Math.round(secs * 1000), 800), 8000);
    }
  }
  return null;
}

export function getThinkingLevelForModel(model: string): ThinkingLevel {
  if (model === FALLBACK_CHAT_MODEL || model.includes('flash-lite')) {
    return ThinkingLevel.MINIMAL;
  }
  return ThinkingLevel.LOW;
}

export interface GenerateWithFallbackOptions {
  generateFn: (params: GenerateContentParameters) => Promise<GenerateContentResponse>;
  models?: string[];
  buildRequest: (model: string) => GenerateContentParameters;
  maxRetriesPerModel?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface GenerateWithFallbackResult {
  response: GenerateContentResponse;
  modelUsed: string;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function generateContentWithRetryAndFallback(
  options: GenerateWithFallbackOptions
): Promise<GenerateWithFallbackResult> {
  const models =
    options.models && options.models.length > 0
      ? options.models
      : [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL];
  const maxRetriesPerModel = options.maxRetriesPerModel ?? 2;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown;

  for (let modelIdx = 0; modelIdx < models.length; modelIdx++) {
    const model = models[modelIdx];
    const hasNextModel = modelIdx < models.length - 1;

    for (let attempt = 0; attempt <= maxRetriesPerModel; attempt++) {
      try {
        const response = await options.generateFn(options.buildRequest(model));
        return { response, modelUsed: model };
      } catch (err) {
        lastError = err;

        // If this model has a hard daily/zero quota limit and we have a fallback model, switch immediately.
        if (hasNextModel && isPermanentQuotaZeroError(err)) {
          break;
        }

        const canRetrySameModel =
          isTransientGeminiError(err) && attempt < maxRetriesPerModel;

        if (canRetrySameModel) {
          const serverHintMs = parseRetryDelayMs(err);
          const baseBackoffMs = 1200 * (attempt + 1);
          const delayMs = serverHintMs ?? baseBackoffMs;
          await sleep(delayMs);
          continue;
        }

        if (hasNextModel && shouldFallbackModelOnError(err)) {
          break;
        }

        throw err;
      }
    }
  }

  throw lastError;
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = extractErrorMessage(err);
  const status = extractErrorStatus(err);

  if (status === 403 || /PERMISSION_DENIED/i.test(rawMessage)) {
    return {
      status: 403,
      message:
        'Gemini API permission denied. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (
    /API_KEY_INVALID/i.test(rawMessage) ||
    /api key not valid/i.test(rawMessage) ||
    /GEMINI_API_KEY is not configured/i.test(rawMessage)
  ) {
    return {
      status: 400,
      message: 'Gemini API key is missing or invalid. Check Settings > Secrets.',
    };
  }
  if (isRateLimitOrQuotaError(err)) {
    const retryMs = parseRetryDelayMs(err);
    const retrySecs = retryMs ? Math.max(1, Math.ceil(retryMs / 1000)) : null;

    if (isPermanentQuotaZeroError(err)) {
      return {
        status: 429,
        message:
          'Gemini API free-tier quota is exhausted for now. Please try again later or select a billing-enabled API key in Settings > Secrets to increase your quota.',
      };
    }

    const waitHint = retrySecs ? `about ${retrySecs} seconds` : 'a moment';
    return {
      status: 429,
      message: `Gemini API rate limit reached even after automatic retry and model fallback. Please wait ${waitHint} and try again, or select a billing-enabled API key in Settings > Secrets for higher limits.`,
    };
  }
  if (status === 400 || /INVALID_ARGUMENT/i.test(rawMessage)) {
    return {
      status: 400,
      message: `Gemini API rejected the request: ${rawMessage}`,
    };
  }
  if (status === 404 || /NOT_FOUND/i.test(rawMessage)) {
    return {
      status: 404,
      message:
        'Configured Gemini model was not found. Please check server model configuration.',
    };
  }
  if (status === 503 || /UNAVAILABLE/i.test(rawMessage)) {
    return {
      status: 503,
      message:
        'Gemini API is temporarily busy or unavailable. Please wait a moment and try again.',
    };
  }
  return {
    status: 500,
    message: rawMessage || 'Unexpected error communicating with Gemini.',
  };
}
