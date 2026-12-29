import { NextRequest, NextResponse } from 'next/server';
import { Schema, SchemaType } from '@google/generative-ai';
import OpenAI from 'openai';
import { checkCreditsAndSubscription, deductCredits } from '@/lib/auth-guard';
import { generateJsonWithGeminiFailover, resolveApiKey } from '@/lib/gemini';

const CHUNK_SIZE = 20;
const MIN_SPLIT_SIZE = 8;
const CONCURRENCY = 2;

const TRANSLATE_SYSTEM_INSTRUCTION = `You are an expert translator translating subtitles to Khmer.
CRITICAL ABSOLUTE RULES:
1. Your output MUST be a valid JSON array matching the schema, keeping every "id" exact and unmodified.
2. However, the VALUES of the 'text' fields MUST ONLY contain Khmer characters, punctuation, and numbers.
3. ZERO foreign characters are allowed in the translated text. NO Thai (ก-ฮ), NO Chinese (汉字), and NO English letters (A-Z, a-z).
4. If a word is a name (e.g., Chen Feng, Susan, Fan Jianguo) or untranslatable, you MUST TRANSLITERATE it using the Khmer alphabet (e.g., 'Susan' -> 'ស៊ូសាន', 'Chen Feng' -> 'ឆិនហ្វឹង', 'Fan Jianguo' -> 'ហ្វានចៀនគួ').`;

const TRANSLATE_RESPONSE_SCHEMA: Schema = {
  type: SchemaType.ARRAY,
  items: {
    type: SchemaType.OBJECT,
    properties: {
      id: { type: SchemaType.STRING },
      text: { type: SchemaType.STRING },
    },
    required: ['id', 'text'],
  },
};

type CompactSubInput = {
  id: string;
  dur: number;
  text: string;
};

type TranslatedPair = {
  id: string;
  text: string;
};

async function translateWithOpenAIFallback(
  openaiKey: string,
  items: CompactSubInput[],
  prompt: string
): Promise<TranslatedPair[]> {
  const client = new OpenAI({ apiKey: openaiKey });
  const completion = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    temperature: 0.3,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `${TRANSLATE_SYSTEM_INSTRUCTION}\nReturn a JSON object: {"items": [{"id": "...", "text": "..."}]} containing all ${items.length} items in exact order.`,
      },
      { role: 'user', content: prompt },
    ],
  });
  const raw = completion.choices[0]?.message?.content || '{}';
  const parsed = JSON.parse(raw);
  const arr = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(arr)) {
    throw new Error('OpenAI fallback returned invalid JSON structure.');
  }
  return arr;
}

function mapTranslatedPairs(pairs: TranslatedPair[], items: CompactSubInput[]): Map<string, string> {
  const resultMap = new Map<string, string>();
  pairs.forEach((pair, idx) => {
    if (!pair || typeof pair !== 'object') return;
    const cleanText = String(pair.text ?? '')
      // Strip accidental Thai, CJK Hanzi, Hangul, or Kana script leakage so TTS speaks pure Khmer
      .replace(/[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/g, '')
      // Normalize fullwidth CJK punctuation and doubled punctuation before TTS
      .replace(/[，、]/g, ', ')
      .replace(/[。]/g, '។')
      .replace(/[？]/g, '?')
      .replace(/[！]/g, '!')
      .replace(/,\s*([?!។])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    const targetId =
      pair.id !== undefined && pair.id !== null && String(pair.id).trim() !== ''
        ? String(pair.id)
        : items[idx]?.id;
    if (targetId && cleanText) {
      resultMap.set(targetId, cleanText);
    }
  });
  return resultMap;
}

async function translateChunk(
  apiKey: string,
  items: CompactSubInput[],
  chunkLabel: string
): Promise<Map<string, string>> {
  const prompt = `Translate the following ${items.length} subtitles into Khmer (Cambodian) language for film/movie character dubbing with EXACT LIP-SYNC TIMING.

STRICT REQUIREMENTS:
1. Target Language: Khmer ONLY. All subtitle text values MUST be in the Khmer script (អក្សរខ្មែរ).
2. NO FOREIGN CHARACTERS IN TEXT: Do not leave any Thai, Chinese, or English letters in the subtitle translation. Translate everything! For example, "我们知道错了" MUST be translated to "ពួកយើងដឹងខុសហើយ".
3. TRANSLITERATE NAMES: All character names (e.g., Chen Feng, Susan, Fan Jianguo, Gu Yufei) MUST be sounded out in Khmer script (e.g. ឆិនហ្វឹង, ស៊ូសាន, ហ្វានចៀនគួ, គូយូហ្វី). DO NOT leave them in English.
4. QUALITY: Translate naturally and fluently into conversational Khmer. Avoid literal word-for-word translations that sound robotic. Use appropriate Khmer idioms or slang where it fits the context.
5. STRICT MOUTH & LIP-SYNC DURATION MATCHING (CRITICAL):
   - Each subtitle has "dur" = speaking slot duration in seconds.
   - In spoken Khmer, a speaker speaks approximately 2.5 to 3 syllables/words per second.
   - For SHORT slots (< 2.0s): Limit your translation to 3 - 5 words max! (e.g. "មិនអាចទេ!", "ពាក់វាទៅ!", "ប្រញាប់ឡើង!"). DO NOT write long explanations when the character only opens their mouth for 1-2 seconds!
   - For MEDIUM slots (2.0s - 4.5s): Translate with 6 - 12 words so the voice finishes right as the character closes their mouth.
   - For LONG slots (> 5.0s): Translate with 15 - 25 words with natural conversational phrasing so the character does not move their mouth in silence.
6. STRUCTURE: Return a JSON array of objects containing only "id" (unchanged) and translated "text", one per input subtitle in the exact same order.

Subtitles to translate:
${JSON.stringify(items)}`;

  try {
    const translatedPairs = await generateJsonWithGeminiFailover<TranslatedPair[]>(
      apiKey,
      prompt,
      {
        systemInstruction: TRANSLATE_SYSTEM_INSTRUCTION,
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: TRANSLATE_RESPONSE_SCHEMA,
          maxOutputTokens: 8192,
        },
      },
      'array',
      `Gemini Translate ${chunkLabel}`,
      2,
      55000
    );

    if (!Array.isArray(translatedPairs)) {
      throw new Error('Gemini did not return a JSON array.');
    }

    return mapTranslatedPairs(translatedPairs, items);
  } catch (err) {
    // Bisect oversized chunks if a dense batch hits model JSON/token limits
    if (items.length > MIN_SPLIT_SIZE) {
      const mid = Math.ceil(items.length / 2);
      console.warn(`[Gemini Translate ${chunkLabel}] Splitting failed chunk (${items.length} items) into halves...`);
      const leftMap = await translateChunk(apiKey, items.slice(0, mid), `${chunkLabel}a`);
      const rightMap = await translateChunk(apiKey, items.slice(mid), `${chunkLabel}b`);
      return new Map([...leftMap, ...rightMap]);
    }
    const openaiKey = resolveApiKey(undefined, process.env.OPENAI_API_KEY);
    if (openaiKey) {
      console.warn(`[Gemini Translate ${chunkLabel}] All Gemini candidates unavailable; falling back to OpenAI gpt-4o-mini...`);
      const fallbackPairs = await translateWithOpenAIFallback(openaiKey, items, prompt);
      return mapTranslatedPairs(fallbackPairs, items);
    }
    throw err;
  }
}

export async function POST(req: NextRequest) {
  try {
    const auth = await checkCreditsAndSubscription(1);
    if (!auth.success) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
    }

    const { subtitles, geminiApiKey } = await req.json();
    const resolvedGeminiKey = resolveApiKey(geminiApiKey, process.env.GEMINI_API_KEY);

    if (!resolvedGeminiKey) {
      return NextResponse.json(
        { success: false, error: 'Gemini API Key is required. Please set it in Settings or .env.' },
        { status: 400 }
      );
    }

    if (!subtitles || !Array.isArray(subtitles)) {
      return NextResponse.json({ success: false, error: 'Invalid subtitles format' }, { status: 400 });
    }

    if (subtitles.length === 0) {
      return NextResponse.json({ success: true, subtitles: [] });
    }

    const normalizedForHash = subtitles.map((s: any) => ({
      id: s.id,
      start: s.start,
      end: s.end,
      text: s.text,
    }));

    const { generateHash, getCachedData, setCachedData } = await import('@/lib/cache');
    const inputHash = generateHash(JSON.stringify(normalizedForHash) + '_translate_v15_lipsync');
    const cachedSubtitles = await getCachedData(inputHash);

    if (cachedSubtitles) {
      return NextResponse.json({ success: true, subtitles: cachedSubtitles, cached: true });
    }

    const compactInputs: CompactSubInput[] = subtitles.map((sub: any, idx: number) => ({
      id: String(idx),
      dur: Number(Math.max(0.1, Number(sub.end || 0) - Number(sub.start || 0)).toFixed(2)),
      text: String(sub.text || ''),
    }));

    const chunks: CompactSubInput[][] = [];
    for (let i = 0; i < compactInputs.length; i += CHUNK_SIZE) {
      chunks.push(compactInputs.slice(i, i + CHUNK_SIZE));
    }

    const mergedTranslations = new Map<string, string>();
    for (let i = 0; i < chunks.length; i += CONCURRENCY) {
      const batch = chunks.slice(i, i + CONCURRENCY);
      const batchMaps = await Promise.all(
        batch.map((chunk, offset) =>
          translateChunk(resolvedGeminiKey, chunk, `chunk ${i + offset + 1}/${chunks.length}`)
        )
      );
      for (const m of batchMaps) {
        m.forEach((val, key) => mergedTranslations.set(key, val));
      }
    }

    const translatedSubtitles = subtitles.map((orig: any, idx: number) => {
      const translatedText = mergedTranslations.get(String(idx));
      return {
        ...orig,
        text: translatedText || orig.text,
      };
    });

    await setCachedData(inputHash, translatedSubtitles);

    if (auth.userId) {
      await deductCredits(auth.userId, 1);
    }

    return NextResponse.json({ success: true, subtitles: translatedSubtitles });
  } catch (error: any) {
    console.error('Translate API Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
