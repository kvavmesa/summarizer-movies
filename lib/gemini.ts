import {
  GoogleGenerativeAI,
  GenerateContentResult,
  ModelParams,
  GenerateContentRequest,
} from '@google/generative-ai';

// Ordered by observed speed + reliability for structured JSON output without thinking-stall timeouts
export const GEMINI_CANDIDATE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.6-flash',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-flash-latest',
] as const;

/**
 * Resolve an API key by preferring a non-empty request-supplied key and falling back
 * to a server environment variable. Strips whitespace and accidental wrapping quotes.
 */
export function resolveApiKey(clientKey?: unknown, envKey?: string): string {
  const clean = (val: unknown) =>
    typeof val === 'string' ? val.trim().replace(/^["']|["']$/g, '') : '';

  return clean(clientKey) || clean(envKey);
}

/**
 * Returns true if a Gemini API error is transient, timeout-related, or model-specific
 * and should trigger failover to the next candidate model.
 */
export function isRetryableGeminiError(err: any): boolean {
  const status = Number(err?.status) || 0;
  const msg = String(err?.message || '').toLowerCase();

  if ([503, 429, 404, 500, 502, 504, 408].includes(status)) return true;

  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('404') ||
    msg.includes('high demand') ||
    msg.includes('spikes in demand') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('service unavailable') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('fetch failed') ||
    msg.includes('no longer available') ||
    msg.includes('resource exhausted') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('aborted') ||
    msg.includes('invalid json')
  );
}

/**
 * Parse a JSON array or object returned by Gemini, stripping markdown fences and trailing commas.
 */
export function parseGeminiJson<T = any>(rawText: string, expectedType: 'array' | 'object' = 'array'): T {
  let text = rawText.trim();

  if (text.startsWith('```json')) {
    text = text.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
  } else if (text.startsWith('```')) {
    text = text.replace(/^```\s*/, '').replace(/\s*```$/, '');
  }

  const openChar = expectedType === 'array' ? '[' : '{';
  const closeChar = expectedType === 'array' ? ']' : '}';
  const firstIdx = text.indexOf(openChar);
  const lastIdx = text.lastIndexOf(closeChar);

  if (firstIdx !== -1 && lastIdx !== -1 && lastIdx > firstIdx) {
    text = text.substring(firstIdx, lastIdx + 1);
  }

  try {
    return JSON.parse(text) as T;
  } catch {
    // Attempt light repair for trailing commas before closing brackets/braces
    const repaired = text.replace(/,\s*([\]}])/g, '$1');
    return JSON.parse(repaired) as T;
  }
}

/**
 * Call Gemini `generateContent` across candidate models with multi-round failover and per-request timeout.
 */
export async function generateWithGeminiFailover(
  apiKey: string,
  request: string | GenerateContentRequest,
  modelOptions: Omit<ModelParams, 'model'> = {},
  logTag: string = 'Gemini',
  rounds: number = 2,
  timeoutMs: number = 30000
): Promise<GenerateContentResult> {
  const genAI = new GoogleGenerativeAI(apiKey);
  let lastError: any = null;

  for (let round = 1; round <= rounds; round++) {
    for (const modelName of GEMINI_CANDIDATE_MODELS) {
      try {
        const model = genAI.getGenerativeModel({
          ...modelOptions,
          model: modelName,
        });
        const result = await model.generateContent(request, { timeout: timeoutMs });
        if (result) return result;
      } catch (e: any) {
        lastError = e;
        console.warn(`[${logTag}] Model ${modelName} encountered error (Round ${round}): ${e?.message || e}`);

        if (isRetryableGeminiError(e)) {
          const delayMs = round === 1 ? 1000 : 2200;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        // Non-retryable error (e.g. invalid API key 400/401/403)
        throw e;
      }
    }
  }

  throw new Error(
    `ប្រព័ន្ធ AI កំពុងមានចរាចរណ៍មមាញឹក (503/429)។ បានព្យាយាមគ្រប់ Models (${GEMINI_CANDIDATE_MODELS.join(', ')})។ សូមរង់ចាំបន្តិចហើយចុចសាកល្បងម្តងទៀត (${lastError?.message || 'Service Unavailable'})`
  );
}

/**
 * Call Gemini and parse JSON across candidate models; if one model returns invalid/truncated JSON,
 * automatically fails over to the next candidate model.
 */
export async function generateJsonWithGeminiFailover<T = any>(
  apiKey: string,
  request: string | GenerateContentRequest,
  modelOptions: Omit<ModelParams, 'model'> = {},
  expectedType: 'array' | 'object' = 'array',
  logTag: string = 'Gemini',
  rounds: number = 2,
  timeoutMs: number = 30000
): Promise<T> {
  const genAI = new GoogleGenerativeAI(apiKey);
  let lastError: any = null;

  for (let round = 1; round <= rounds; round++) {
    for (const modelName of GEMINI_CANDIDATE_MODELS) {
      try {
        const model = genAI.getGenerativeModel({
          ...modelOptions,
          model: modelName,
        });
        const result = await model.generateContent(request, { timeout: timeoutMs });
        const rawText = result.response.text();
        return parseGeminiJson<T>(rawText, expectedType);
      } catch (e: any) {
        lastError = e;
        const isParseErr = e instanceof SyntaxError;
        console.warn(
          `[${logTag}] Model ${modelName} ${isParseErr ? 'returned invalid JSON' : 'failed'} (Round ${round}): ${e?.message || e}`
        );

        if (isParseErr || isRetryableGeminiError(e)) {
          const delayMs = round === 1 ? 1000 : 2200;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        throw e;
      }
    }
  }

  throw new Error(
    `បរាជ័យក្នុងការបកប្រែ JSON ពី AI (${lastError?.message || 'Invalid JSON / Service Busy'})។ សូមព្យាយាមម្តងទៀត។`
  );
}
