import test from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel, type GenerateContentResponse } from '@google/genai';
import {
  FALLBACK_CHAT_MODEL,
  PRIMARY_CHAT_MODEL,
  formatGeminiError,
  generateContentWithRetryAndFallback,
  getThinkingLevelForModel,
  parseRetryDelayMs,
} from '../server/geminiClient.ts';
import {
  compactHistoryMessages,
  compactRowsForModel,
} from '../server/geminiChat.ts';

function fakeResponse(text: string): GenerateContentResponse {
  return { text } as unknown as GenerateContentResponse;
}

test('retries transient 429 on primary model and honors parsed retry delay', async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];
  let attempt = 0;

  const result = await generateContentWithRetryAndFallback({
    models: [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL],
    buildRequest: (model) => ({ model, contents: 'test' }),
    generateFn: async (params) => {
      calls.push(String(params.model));
      attempt += 1;
      if (attempt === 1) {
        const err = Object.assign(
          new Error('429 RESOURCE_EXHAUSTED. Please retry in 2.4s.'),
          { status: 429 }
        );
        throw err;
      }
      return fakeResponse('Success after retry');
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  assert.equal(result.modelUsed, PRIMARY_CHAT_MODEL);
  assert.equal(result.response.text, 'Success after retry');
  assert.deepEqual(calls, [PRIMARY_CHAT_MODEL, PRIMARY_CHAT_MODEL]);
  assert.deepEqual(sleeps, [2400]);
});

test('falls back to gemini-3.1-flash-lite when primary model remains rate-limited', async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];

  const result = await generateContentWithRetryAndFallback({
    models: [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL],
    maxRetriesPerModel: 1,
    buildRequest: (model) => ({ model, contents: 'test' }),
    generateFn: async (params) => {
      const model = String(params.model);
      calls.push(model);
      if (model === PRIMARY_CHAT_MODEL) {
        throw Object.assign(new Error('RESOURCE_EXHAUSTED: RPM limit reached'), {
          status: 429,
        });
      }
      return fakeResponse('Fallback answer');
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  assert.equal(result.modelUsed, FALLBACK_CHAT_MODEL);
  assert.equal(result.response.text, 'Fallback answer');
  assert.deepEqual(calls, [
    PRIMARY_CHAT_MODEL,
    PRIMARY_CHAT_MODEL,
    FALLBACK_CHAT_MODEL,
  ]);
  assert.deepEqual(sleeps, [1200]);
});

test('immediately switches to fallback model on permanent daily/zero quota without waiting', async () => {
  const calls: string[] = [];
  const sleeps: number[] = [];

  const result = await generateContentWithRetryAndFallback({
    models: [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL],
    buildRequest: (model) => ({ model, contents: 'test' }),
    generateFn: async (params) => {
      const model = String(params.model);
      calls.push(model);
      if (model === PRIMARY_CHAT_MODEL) {
        throw Object.assign(
          new Error('Quota exceeded for quota metric GenerateRequestsPerDay, limit: 0'),
          { status: 429 }
        );
      }
      return fakeResponse('Answered on flash-lite');
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  assert.equal(result.modelUsed, FALLBACK_CHAT_MODEL);
  assert.deepEqual(calls, [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL]);
  assert.deepEqual(sleeps, []);
});

test('does not retry non-transient 400 INVALID_ARGUMENT errors', async () => {
  let attempts = 0;

  await assert.rejects(
    () =>
      generateContentWithRetryAndFallback({
        models: [PRIMARY_CHAT_MODEL, FALLBACK_CHAT_MODEL],
        buildRequest: (model) => ({ model, contents: 'test' }),
        generateFn: async () => {
          attempts += 1;
          throw Object.assign(new Error('INVALID_ARGUMENT: bad schema'), {
            status: 400,
          });
        },
        sleep: async () => {},
      }),
    /INVALID_ARGUMENT/
  );

  assert.equal(attempts, 1);
});

test('parseRetryDelayMs clamps retry intervals cleanly', () => {
  assert.equal(
    parseRetryDelayMs(new Error('Please retry in 3.2s')),
    3200
  );
  assert.equal(
    parseRetryDelayMs(new Error('{"retryDelay":"45s"}')),
    8000
  );
  assert.equal(parseRetryDelayMs(new Error('Generic error')), null);
});

test('formatGeminiError distinguishes rate-limit, quota exhaustion, and non-429 numbers', () => {
  const rateLimit = formatGeminiError(
    Object.assign(new Error('RESOURCE_EXHAUSTED. Please retry in 5s.'), {
      status: 429,
    })
  );
  assert.equal(rateLimit.status, 429);
  assert.match(rateLimit.message, /about 5 seconds/i);
  assert.match(rateLimit.message, /Settings > Secrets/i);

  const dailyQuota = formatGeminiError(
    Object.assign(new Error('Quota exceeded: RequestsPerDay limit: 0'), {
      status: 429,
    })
  );
  assert.equal(dailyQuota.status, 429);
  assert.match(dailyQuota.message, /quota is exhausted/i);

  const unrelated = formatGeminiError(new Error('Failed processing EXP-429'));
  assert.equal(unrelated.status, 500);
});

test('getThinkingLevelForModel selects LOW for hydrogen and MINIMAL for flash-lite', () => {
  assert.equal(getThinkingLevelForModel(PRIMARY_CHAT_MODEL), ThinkingLevel.LOW);
  assert.equal(
    getThinkingLevelForModel(FALLBACK_CHAT_MODEL),
    ThinkingLevel.MINIMAL
  );
});

test('compactRowsForModel and compactHistoryMessages cap token footprint', () => {
  const rows = Array.from({ length: 60 }, (_, idx) => ({
    exp_id: `EXP-${idx}`,
    description: 'x'.repeat(240),
    amount_usd: 10 + idx,
  }));

  const compactedRows = compactRowsForModel(rows);
  assert.equal(compactedRows.length, 35);
  assert.ok(String(compactedRows[0].description).length <= 161);

  const history = Array.from({ length: 10 }, (_, idx) => ({
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    text: `msg-${idx}-${'a'.repeat(1500)}`,
  }));

  const compactedHistory = compactHistoryMessages(history);
  assert.equal(compactedHistory.length, 6);
  assert.equal(compactedHistory[0].role, 'user');
  assert.ok(compactedHistory[0].text.startsWith('msg-4-'));
  assert.ok(compactedHistory[0].text.endsWith('… [truncated]'));
});
