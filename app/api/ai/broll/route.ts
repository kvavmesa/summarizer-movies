import { NextRequest, NextResponse } from 'next/server';
import { Schema, SchemaType } from '@google/generative-ai';
import crypto from 'crypto';
import { generateJsonWithGeminiFailover, resolveApiKey } from '@/lib/gemini';

export async function POST(req: NextRequest) {
  try {
    const { subtitles, geminiApiKey, pexelsApiKey, videoDuration } = await req.json();
    const resolvedGeminiKey = resolveApiKey(geminiApiKey, process.env.GEMINI_API_KEY);
    const resolvedPexelsKey = resolveApiKey(pexelsApiKey, process.env.PEXELS_API_KEY);

    if (!subtitles || !resolvedGeminiKey || !resolvedPexelsKey) {
      return NextResponse.json(
        {
          success: false,
          error: !subtitles
            ? 'No subtitles provided.'
            : !resolvedGeminiKey
              ? 'Gemini API Key is required. Please set it in Settings or .env.'
              : 'Pexels API Key is required. Please set it in Settings.',
        },
        { status: 400 }
      );
    }

    // Build the transcript text with timestamps
    const transcriptText = subtitles
      .map((sub: any) => `[${sub.start.toFixed(1)}s - ${sub.end.toFixed(1)}s] ${sub.text}`)
      .join('\n');

    const prompt = `
You are an expert video editor and director. Your task is to analyze the following video transcript and suggest B-Rolls (stock footage) to overlay on the video to make it more engaging.
The total video duration is ${videoDuration}s.

Transcript:
${transcriptText}

Rules:
1. Don't add B-Rolls for every single sentence. Only add them for key visual concepts, strong emotions, or concrete nouns.
2. The duration of each B-Roll should be between 2 to 5 seconds.
3. Provide a simple, highly searchable 1-3 word English keyword for the stock footage (e.g., "business meeting", "happy dog", "city night").
4. Return exactly 3 to 6 B-Roll suggestions distributed throughout the video.

Return the response in valid JSON matching this schema:
[
  { "start": number, "end": number, "keyword": string }
]
`;

    const responseSchema: Schema = {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          start: { type: SchemaType.NUMBER },
          end: { type: SchemaType.NUMBER },
          keyword: { type: SchemaType.STRING },
        },
        required: ['start', 'end', 'keyword'],
      },
    };

    const brollPlan = await generateJsonWithGeminiFailover<Array<{ start: number; end: number; keyword: string }>>(
      resolvedGeminiKey,
      {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: responseSchema,
          temperature: 0.7,
        },
      },
      {},
      'array',
      'Gemini B-Roll'
    );

    // Now fetch stock footage for each keyword from Pexels
    const finalBRolls = [];

    for (const plan of brollPlan) {
      try {
        const pexelsRes = await fetch(
          `https://api.pexels.com/videos/search?query=${encodeURIComponent(plan.keyword)}&per_page=1&orientation=landscape`,
          {
            headers: {
              Authorization: resolvedPexelsKey,
            },
          }
        );

        if (pexelsRes.ok) {
          const pexelsData = await pexelsRes.json();
          if (pexelsData.videos && pexelsData.videos.length > 0) {
            const video = pexelsData.videos[0];
            // Find a good quality video file (e.g. 1080p or 720p)
            const videoFile =
              video.video_files.find((f: any) => f.quality === 'hd' && f.width >= 1280) || video.video_files[0];

            if (videoFile) {
              finalBRolls.push({
                id: crypto.randomUUID(),
                start: plan.start,
                end: plan.end,
                url: videoFile.link,
                keyword: plan.keyword,
                previewUrl: video.image,
              });
            }
          }
        }
      } catch (err) {
        console.error(`Failed to fetch Pexels video for ${plan.keyword}:`, err);
      }
    }

    return NextResponse.json({ success: true, brolls: finalBRolls });
  } catch (error: any) {
    console.error('B-Roll API Error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
