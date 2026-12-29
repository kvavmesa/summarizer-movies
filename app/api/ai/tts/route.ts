import { NextRequest, NextResponse } from 'next/server';
import OpenAI from 'openai';
import { writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import crypto from 'crypto';
import fs from 'fs';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import { resolveApiKey } from '@/lib/gemini';

if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

export async function GET(req: NextRequest) {
  const file = req.nextUrl.searchParams.get('file');
  if (!file) return new NextResponse('No file', { status: 400 });
  const filePath = join(process.cwd(), 'public', 'uploads', file);
  if (!fs.existsSync(filePath)) return new NextResponse('Not found', { status: 404 });

  const stream = fs.createReadStream(filePath);
  return new NextResponse(stream as any, { headers: { 'Content-Type': 'audio/mpeg' } });
}

type TtsResult = { success: true; url: string; cached?: boolean; isSilent?: boolean };
const inFlightTts = new Map<string, Promise<TtsResult>>();

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY || '',
});

async function ensureDir(dir: string) {
  try {
    await mkdir(dir, { recursive: true });
  } catch (e) {
    // Ignore error if directory exists
  }
}

async function generateSilentMp3(destPath: string, durationSec = 0.3): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg()
      .input('anullsrc=r=24000:cl=mono')
      .inputFormat('lavfi')
      .inputOptions([`-t ${durationSec}`])
      .audioCodec('libmp3lame')
      .save(destPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(err));
  });
}

export async function POST(req: NextRequest) {
  try {
    const { text, voice: reqVoice, speed, elevenLabsApiKey } = await req.json();
    const voice = reqVoice || 'Khmer - Piseth';

    if (!text) {
      return NextResponse.json({ error: 'No text provided' }, { status: 400 });
    }

    if (!process.env.OPENAI_API_KEY) {
      return NextResponse.json({ error: 'OPENAI_API_KEY is not set in environment variables.' }, { status: 500 });
    }

    // Map custom voices to OpenAI voices (alloy, echo, fable, onyx, nova, shimmer)
    // We use Nova for female (Sreymom) and Onyx for male (Piseth) as a proxy
    const openaiVoice = voice.includes('Sreymom') ? 'nova' : 'onyx';

    const { generateHash } = await import('@/lib/cache');
    const inputHash = generateHash(text + voice + speed + '_tts_v5');

    const uploadDir = join(process.cwd(), 'public', 'uploads');
    await ensureDir(uploadDir);
    const fileName = `${inputHash}-tts.mp3`;
    const filePath = join(uploadDir, fileName);

    // Check if TTS file already exists
    if (fs.existsSync(filePath)) {
      if (fs.statSync(filePath).size > 0) {
        try {
          const now = new Date();
          fs.utimesSync(filePath, now, now);
        } catch { }
        return NextResponse.json({ success: true, url: `/uploads/${fileName}`, cached: true });
      } else {
        try { fs.unlinkSync(filePath); } catch { }
      }
    }

    const existingJob = inFlightTts.get(inputHash);
    if (existingJob) {
      const sharedResult = await existingJob;
      return NextResponse.json(sharedResult);
    }

    const jobPromise: Promise<TtsResult> = (async () => {
      try {
        // Double-check after awaiting microtask
        if (fs.existsSync(filePath) && fs.statSync(filePath).size > 0) {
          return { success: true, url: `/uploads/${fileName}`, cached: true };
        }

        // Check if text has any pronounceable content (letters or numbers)
        const hasSpokenContent = /[\p{L}\p{N}]/u.test(text || '');
        if (!hasSpokenContent) {
          await generateSilentMp3(filePath, 0.3);
          return { success: true, url: `/uploads/${fileName}`, isSilent: true };
        }

        const tempId = crypto.randomUUID().slice(0, 8);
        const rawPath = filePath.replace('.mp3', `_raw_${tempId}.mp3`);

        try {
          // If it's a custom cloned voice, route to ElevenLabs
          if (voice.startsWith('elevenlabs_')) {
            const resolvedElevenLabsKey = resolveApiKey(elevenLabsApiKey, process.env.ELEVENLABS_API_KEY);
            if (!resolvedElevenLabsKey) {
              throw new Error('ElevenLabs API Key is missing. Please add it in Audio FX Settings.');
            }

            const voiceId = voice.replace('elevenlabs_', '');

            const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
              method: 'POST',
              headers: {
                'Accept': 'audio/mpeg',
                'Content-Type': 'application/json',
                'xi-api-key': resolvedElevenLabsKey
              },
              body: JSON.stringify({
                text: text,
                model_id: "eleven_multilingual_v2",
                voice_settings: {
                  stability: 0.5,
                  similarity_boost: 0.75
                }
              })
            });

            if (!response.ok) {
              const errorText = await response.text();
              console.error('ElevenLabs API Error:', errorText);
              throw new Error('Failed to generate cloned voice audio.');
            }

            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            await writeFile(rawPath, buffer);
          } else {
            // Default to node-edge-tts (Microsoft Azure) which has native Khmer voices
            try {
              const { EdgeTTS } = require('node-edge-tts');
              const edgeVoice = voice.includes('Sreymom') ? 'km-KH-SreymomNeural' : 'km-KH-PisethNeural';

              const adjustedSpeed = speed || 1.0;
              const ratePercent = Math.round((adjustedSpeed - 1) * 100);
              const rateStr = ratePercent >= 0 ? `+${ratePercent}%` : `${ratePercent}%`;

              const tts = new EdgeTTS({
                voice: edgeVoice,
                lang: 'km-KH',
                outputFormat: 'audio-24khz-96kbitrate-mono-mp3',
                rate: rateStr,
                pitch: '+0Hz',
              });

              let safeText = text.trim()
                .replace(/[~…\-]/g, ' ')
                .replace(/\.{2,}/g, '.')
                .replace(/["'“”‘’]/g, '')
                .replace(/[\n\r]+/g, ' ')
                .replace(/[\u200B-\u200D\uFEFF]/g, '')
                + ' .';

              if (!safeText) {
                throw new Error('Text is empty, cannot generate TTS.');
              }

              let generated = false;
              for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                  await tts.ttsPromise(safeText, rawPath);
                  if (fs.existsSync(rawPath) && fs.statSync(rawPath).size > 0) {
                    generated = true;
                    break;
                  }
                } catch (err: any) {
                  if (attempt < 3) {
                    const is429 = String(err?.message || '').includes('429');
                    const delay = is429 ? attempt * 1200 : 400;
                    await new Promise(r => setTimeout(r, delay));
                  }
                }
              }

              if (!generated) {
                console.warn(`Edge TTS produced 0 bytes for text: "${text}". Providing silent audio fallback.`);
                await generateSilentMp3(filePath, 0.3);
                return { success: true, url: `/uploads/${fileName}`, isSilent: true };
              }
            } catch (apiError: any) {
              console.warn('Edge TTS failed, providing silent fallback audio:', apiError);
              try {
                await generateSilentMp3(filePath, 0.3);
                return { success: true, url: `/uploads/${fileName}`, isSilent: true };
              } catch {
                throw new Error(apiError?.message || 'TTS Generation failed.');
              }
            }
          }

          // --- Post-Processing: Apply Studio Audio Filters ---
          if (fs.existsSync(rawPath) && fs.statSync(rawPath).size > 100) {
            const studioPath = filePath.replace('.mp3', `_studio_${tempId}.mp3`);
            try {
              await new Promise((resolve, reject) => {
                ffmpeg(rawPath)
                  .audioFilters([
                    'silenceremove=start_periods=1:start_duration=0:start_threshold=-50dB',
                    'areverse',
                    'silenceremove=start_periods=1:start_duration=0:start_threshold=-50dB',
                    'areverse',
                    'highpass=f=80',
                    'bass=g=3:f=110:w=0.6',
                    'treble=g=2:f=6000:w=0.5',
                    'acompressor=threshold=-18dB:ratio=3:attack=5:release=50:makeup=2',
                    'loudnorm=I=-16:TP=-1.5:LRA=11'
                  ])
                  .save(studioPath)
                  .on('end', () => resolve(true))
                  .on('error', (err) => reject(err));
              });

              if (fs.existsSync(studioPath) && fs.statSync(studioPath).size > 200) {
                if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
                fs.renameSync(studioPath, filePath);
              } else {
                try { if (fs.existsSync(studioPath)) fs.unlinkSync(studioPath); } catch { }
                if (fs.existsSync(rawPath)) fs.renameSync(rawPath, filePath);
              }
            } catch (filterErr: any) {
              console.warn('Could not apply studio filters, keeping original audio:', filterErr.message);
              try { if (fs.existsSync(studioPath)) fs.unlinkSync(studioPath); } catch { }
              if (fs.existsSync(rawPath) && !fs.existsSync(filePath)) {
                fs.renameSync(rawPath, filePath);
              }
            }
          } else if (fs.existsSync(rawPath)) {
            fs.renameSync(rawPath, filePath);
          }

          return { success: true, url: `/uploads/${fileName}` };
        } finally {
          try { if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath); } catch { }
        }
      } finally {
        inFlightTts.delete(inputHash);
      }
    })();

    inFlightTts.set(inputHash, jobPromise);
    const result = await jobPromise;
    return NextResponse.json(result);

  } catch (error: any) {
    console.error('TTS API Error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
