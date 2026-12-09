import { NextRequest, NextResponse } from 'next/server';
import { Schema, SchemaType } from '@google/generative-ai';
import { generateJsonWithGeminiFailover, resolveApiKey } from '@/lib/gemini';

const HIGHLIGHT_RESPONSE_SCHEMA: Schema = {
  type: SchemaType.OBJECT,
  properties: {
    start: { type: SchemaType.NUMBER },
    end: { type: SchemaType.NUMBER },
    reason: { type: SchemaType.STRING },
  },
  required: ['start', 'end', 'reason'],
};

export async function POST(req: NextRequest) {
  try {
    const { subtitles, geminiApiKey } = await req.json();
    const resolvedGeminiKey = resolveApiKey(geminiApiKey, process.env.GEMINI_API_KEY);

    if (!resolvedGeminiKey) {
      return NextResponse.json(
        { success: false, error: 'Gemini API Key is required. Please set it in Settings or .env.' },
        { status: 400 }
      );
    }

    if (!subtitles || !Array.isArray(subtitles) || subtitles.length === 0) {
      return NextResponse.json({ success: false, error: 'No subtitles provided' }, { status: 400 });
    }

    const systemInstruction = `You are an expert short-form video editor specializing in TikToks, Reels, and Shorts.
Your goal is to find the single most viral, engaging, and interesting continuous segment from the transcript.
CRITICAL RULES:
1. The segment MUST be continuous.
2. The segment should ideally be between 30 and 60 seconds long.
3. It must start with a strong "hook" and end on a complete thought.
4. Your output MUST be ONLY a valid JSON object with keys: start, end, reason.`;

    // Format transcript for Gemini
    const transcript = subtitles
      .map((sub: any) => `[${Number(sub.start).toFixed(1)}s - ${Number(sub.end).toFixed(1)}s] ${sub.text}`)
      .join('\n');

    const prompt = `Find the best viral clip from this transcript:\n\n${transcript}`;

    const highlightData = await generateJsonWithGeminiFailover(
      resolvedGeminiKey,
      prompt,
      {
        systemInstruction,
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: HIGHLIGHT_RESPONSE_SCHEMA,
        },
      },
      'object',
      'Gemini Highlight'
    );

    return NextResponse.json({ success: true, highlight: highlightData });
  } catch (error: any) {
    console.error('Highlight API Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
