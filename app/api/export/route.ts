import { NextRequest, NextResponse } from 'next/server';
import { writeFile, mkdir } from 'fs/promises';
import { join, resolve, sep } from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import crypto from 'crypto';
import { cleanupOldFiles } from '@/lib/cleanup';

// Set FFmpeg path
if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

function formatSrtTime(seconds: number): string {
  const date = new Date(seconds * 1000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  const ms = String(date.getUTCMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss},${ms}`;
}

function generateSrt(subtitles: any[]): string {
  const sortedSubs = [...subtitles].sort((a, b) => a.start - b.start);

  return sortedSubs
    .map((sub, index) => {
      let startSec = Math.max(0, sub.start);
      let endSec = Math.max(0, sub.end);

      // Ensure end is strictly after start
      if (endSec <= startSec) {
        endSec = startSec + 0.1; // minimum duration
      }

      const start = formatSrtTime(startSec);
      const end = formatSrtTime(endSec);

      return `${index + 1}\n${start} --> ${end}\n${sub.text}\n`;
    })
    .join('\n');
}
function formatAssTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const cs = Math.floor((seconds % 1) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function generateAss(subtitles: any[], style: any, targetW: number, targetH: number): string {
  const pColor = parseColorToASS(style?.textColor || '#ffffff');
  const isTransparent = style?.backgroundColor === 'transparent';
  const bColor = isTransparent ? '&H00000000' : parseColorToASS(style?.backgroundColor || '#000000b3');
  const size = style?.fontSize || 24;

  // SecondaryColour: Translucent white &H99FFFFFF for upcoming words
  const secColor = '&H99FFFFFF';

  const borderStyle = isTransparent ? '1' : '3';
  const outline = isTransparent ? '2' : '0';
  const shadow = isTransparent ? '1' : '0';

  let ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${targetW}
PlayResY: ${targetH}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Battambang,${size},${pColor},${secColor},${bColor},${bColor},0,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},2,10,10,20,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const sortedSubs = [...subtitles].sort((a, b) => a.start - b.start);

  for (const sub of sortedSubs) {
    let startSec = Math.max(0, sub.start);
    let endSec = Math.max(0, sub.end);
    if (endSec <= startSec) endSec = startSec + 0.1;

    const start = formatAssTime(startSec);
    const end = formatAssTime(endSec);

    const words = sub.text.split(' ');
    const durationCs = Math.floor((endSec - startSec) * 100);
    const timePerWordCs = Math.floor(durationCs / Math.max(words.length, 1));

    const karaokeText = words.map((w: string) => `{\\K${timePerWordCs}}${w}`).join(' ');

    ass += `Dialogue: 0,${start},${end},Default,,0,0,0,,${karaokeText}\n`;
  }

  return ass;
}
function parseColorToASS(colorStr: string): string {
  if (colorStr === 'transparent') return '&HFF000000'; // Fully transparent
  if (!colorStr || !colorStr.startsWith('#')) return '&H00FFFFFF';

  const r = colorStr.slice(1, 3);
  const g = colorStr.slice(3, 5);
  const b = colorStr.slice(5, 7);
  let aHex = '00'; // ASS opaque

  if (colorStr.length === 9) {
    // HTML alpha: 00 is transparent, FF is opaque.
    // ASS alpha: 00 is opaque, FF is transparent.
    const htmlAlpha = parseInt(colorStr.slice(7, 9), 16);
    const assAlpha = 255 - htmlAlpha;
    aHex = assAlpha.toString(16).padStart(2, '0').toUpperCase();
  }

  return `&H${aHex}${b.toUpperCase()}${g.toUpperCase()}${r.toUpperCase()}`;
}

// ── PCM mixing helpers ───────────────────────────────────────────────────────

const SR = 48000; // sample rate Hz
const CH = 2;     // stereo
const BPS = 2;     // bytes per s16le sample

/**
 * Decode an audio file to raw s16le PCM by writing to a temp file.
 * Using a temp file (rather than piping stdout) avoids Windows
 * stdout-buffering issues that cause incomplete / truncated audio data.
 */
function capClipToMaxDuration(pcm: Buffer, maxDurationSec: number): Buffer {
  if (pcm.length === 0 || maxDurationSec <= 0) {
    return maxDurationSec <= 0 ? Buffer.alloc(0) : pcm;
  }

  const maxFrames = Math.floor(maxDurationSec * SR);
  const currentFrames = Math.floor(pcm.length / (CH * BPS));
  if (currentFrames <= maxFrames) {
    return pcm;
  }

  const outBytes = maxFrames * CH * BPS;
  const trimmed = Buffer.from(pcm.subarray(0, outBytes));
  const samples = new Int16Array(trimmed.buffer, trimmed.byteOffset, maxFrames * CH);

  // Smooth 25ms fade-out at handoff to next subtitle so there is zero click or double-voice overlap
  const fadeFrames = Math.min(maxFrames, Math.floor(0.025 * SR));
  const fadeStartFrame = maxFrames - fadeFrames;
  for (let f = 0; f < fadeFrames; f++) {
    const gain = 1 - f / fadeFrames;
    const idx = (fadeStartFrame + f) * CH;
    samples[idx] = Math.round(samples[idx] * gain);
    samples[idx + 1] = Math.round(samples[idx + 1] * gain);
  }

  return trimmed;
}

function trimPcmSilence(pcm: Buffer): Buffer {
  const totalSamples = Math.floor(pcm.length / BPS);
  const totalFrames = Math.floor(totalSamples / CH);
  if (totalFrames === 0) return pcm;

  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, totalSamples);
  const threshold = 150;
  let firstFrame = -1;
  let lastFrame = -1;

  for (let f = 0; f < totalFrames; f++) {
    const l = Math.abs(samples[f * CH]);
    const r = Math.abs(samples[f * CH + 1]);
    if (l > threshold || r > threshold) {
      if (firstFrame === -1) firstFrame = f;
      lastFrame = f;
    }
  }

  // All digital silence (e.g. punctuation-only 0.3s silent MP3) -> keep intact
  if (firstFrame === -1) return pcm;

  // Keep a 10ms cushion at both ends so initial/final consonants are never clipped
  const padFrames = Math.floor(0.01 * SR);
  const startFrame = Math.max(0, firstFrame - padFrames);
  const endFrame = Math.min(totalFrames, lastFrame + 1 + padFrames);

  const byteStart = startFrame * CH * BPS;
  const byteEnd = endFrame * CH * BPS;
  return pcm.subarray(byteStart, byteEnd);
}

async function decodeToPCM(
  audioPath: string,
  tempOutPath: string,
  atempo: number = 1.0,
  trimSilence: boolean = true
): Promise<{ pcm: Buffer; found: boolean }> {
  if (!ffmpegStatic) throw new Error('ffmpeg-static not found');

  try {
    const fileStat = await fs.promises.stat(audioPath);
    if (fileStat.size === 0) {
      console.warn(`Audio file is 0 bytes, returning empty buffer for: ${audioPath}`);
      return { pcm: Buffer.alloc(0), found: false };
    }
  } catch {
    console.warn(`Audio file not found, returning empty buffer for: ${audioPath}`);
    return { pcm: Buffer.alloc(0), found: false };
  }

  try {
    const stderrLog = await new Promise<string>((resolve, reject) => {
      const args = [
        '-y', '-i', audioPath,
        '-vn',                    // no video
      ];

      if (Math.abs(atempo - 1.0) > 0.02) {
        const safeTempo = Math.max(0.50, Math.min(2.00, atempo));
        args.push('-af', `atempo=${safeTempo.toFixed(3)}`);
      }

      args.push(
        '-acodec', 'pcm_s16le',
        '-ar', String(SR),
        '-ac', String(CH),
        '-f', 's16le',
        tempOutPath
      );

      const proc = spawn(ffmpegStatic!, args);
      let stderrOutput = '';
      proc.stderr.on('data', (d) => { stderrOutput += d.toString(); }); // capture FFmpeg logs
      proc.on('close', (code) => {
        if (code === 0) resolve(stderrOutput);
        else reject(new Error(`FFmpeg decode exited ${code}: ${audioPath}\nDetails: ${stderrOutput}`));
      });
      proc.on('error', reject);
    });

    const rawBuffer = await fs.promises.readFile(tempOutPath);
    fs.promises.unlink(tempOutPath).catch(() => { });
    if (rawBuffer.length === 0) return { pcm: rawBuffer, found: true };

    // Align to stereo 16-bit sample boundaries without cutting off speech endings
    const alignedLength = rawBuffer.length - (rawBuffer.length % (CH * BPS));
    const alignedBuf = Buffer.from(rawBuffer.buffer, rawBuffer.byteOffset, alignedLength);

    // FFmpeg -ac 2 attenuates 1ch mono TTS by -3.01dB (1/sqrt(2)); restore 0dB parity with Studio browser <audio>
    if (/Audio:[^\r\n]*\bmono\b/i.test(stderrLog)) {
      const samples = new Int16Array(alignedBuf.buffer, alignedBuf.byteOffset, alignedLength / BPS);
      for (let i = 0; i < samples.length; i++) {
        const scaled = Math.round(samples[i] * Math.SQRT2);
        samples[i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
      }
    }

    return {
      pcm: trimSilence ? trimPcmSilence(alignedBuf) : alignedBuf,
      found: true,
    };
  } catch (err: any) {
    console.warn(`Skipping unreadable TTS audio ${audioPath}:`, err?.message || err);
    return { pcm: Buffer.alloc(0), found: false };
  }
}

/** Build a minimal 44-byte WAV header for s16le stereo 48 kHz PCM. */
function buildWavHeader(numFrames: number): Buffer {
  const dataSize = numFrames * CH * BPS;
  const h = Buffer.alloc(44, 0);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataSize, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);             // PCM
  h.writeUInt16LE(CH, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * CH * BPS, 28);
  h.writeUInt16LE(CH * BPS, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataSize, 40);
  return h;
}

/**
 * Mix positioned PCM clips into one WAV buffer.
 *
 * Each clip's Int16 samples are accumulated (as Float32 to prevent overflow)
 * into a shared output array starting at the clip's sample offset, then
 * clamped back to [-32768, 32767] and wrapped in a WAV header.
 *
 * Clips are NOT trimmed — they play to their natural end.  If two clips
 * overlap, their samples are simply summed (louder, but never choppy).
 */
function mixClipsToWav(clips: Array<{ pcm: Buffer; startSec: number }>): {
  buffer: Buffer;
  hasAudibleAudio: boolean;
} {
  if (clips.length === 0) {
    // Return 1 second of silence so the encoder doesn't complain
    const frames = SR;
    return {
      buffer: Buffer.concat([buildWavHeader(frames), Buffer.alloc(frames * CH * BPS, 0)]),
      hasAudibleAudio: false,
    };
  }

  // Find the total output length (in Int16 units = frames × channels)
  let totalInt16 = 0;
  for (const clip of clips) {
    const startInt16 = Math.max(0, Math.floor(clip.startSec * SR) * CH);
    const clipInt16 = Math.floor(clip.pcm.length / BPS);
    totalInt16 = Math.max(totalInt16, startInt16 + clipInt16);
  }

  if (totalInt16 === 0) {
    const frames = SR;
    return {
      buffer: Buffer.concat([buildWavHeader(frames), Buffer.alloc(frames * CH * BPS, 0)]),
      hasAudibleAudio: false,
    };
  }

  // Accumulate in Float32 to avoid intermediate clipping
  const acc = new Float32Array(totalInt16);

  for (const clip of clips) {
    const startInt16 = Math.max(0, Math.floor(clip.startSec * SR) * CH);
    const tmp = new Int16Array(clip.pcm.buffer, clip.pcm.byteOffset, Math.floor(clip.pcm.length / BPS));

    for (let i = 0; i < tmp.length; i++) {
      const idx = startInt16 + i;
      if (idx >= 0 && idx < acc.length) {
        acc[idx] += tmp[i];
      }
    }
  }

  // Clamp to Int16 range and detect whether any audible (non-zero) audio is present
  const out16 = new Int16Array(totalInt16);
  let hasAudibleAudio = false;
  for (let i = 0; i < acc.length; i++) {
    let val = acc[i];
    if (val > 32767) val = 32767;
    else if (val < -32768) val = -32768;
    const rounded = val | 0;
    out16[i] = rounded;
    if (rounded !== 0) hasAudibleAudio = true;
  }

  const numFrames = Math.floor(totalInt16 / CH);
  const header = buildWavHeader(numFrames);

  // Fast creation of Buffer from TypedArray's underlying ArrayBuffer
  const pcmBuf = Buffer.from(out16.buffer, out16.byteOffset, out16.byteLength);

  return {
    buffer: Buffer.concat([header, pcmBuf]),
    hasAudibleAudio,
  };
}


export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const videoFile = formData.get('video') as File | null;
    const videoUrlParam = (formData.get('videoUrl') as string) || '';
    const subtitlesJson = formData.get('subtitles') as string;
    const subtitleStyleJson = formData.get('subtitleStyle') as string;
    const burnSubtitlesStr = formData.get('burnSubtitles') as string;
    const burnSubtitles = burnSubtitlesStr === 'false' ? false : true;

    if (!videoFile && !videoUrlParam) {
      return NextResponse.json({ error: 'No video file provided' }, { status: 400 });
    }

    const trimStartStr = formData.get('trimStart') as string;
    const trimEndStr = formData.get('trimEnd') as string;
    const trimStart = trimStartStr ? parseFloat(trimStartStr) : 0;
    const trimEnd = trimEndStr ? parseFloat(trimEndStr) : 0;
    const aspectRatio = formData.get('aspectRatio') as string || 'original';
    const animatedSubtitles = formData.get('animatedSubtitles') === 'true';

    const bgMusicFile = formData.get('bgMusic') as File;
    const bgMusicVolumeStr = formData.get('bgMusicVolume') as string;
    const bgMusicVolume = bgMusicVolumeStr ? parseFloat(bgMusicVolumeStr) / 100 : 0.2;

    const preserveOriginalSfx = formData.get('preserveOriginalSfx') === 'true';
    const originalSfxUrlParam = (formData.get('originalSfxUrl') as string) || '';
    const originalSfxVolumeStr = formData.get('originalSfxVolume') as string;
    const originalSfxVolume = originalSfxVolumeStr
      ? Math.max(0, Math.min(2.0, parseFloat(originalSfxVolumeStr)))
      : 0.90;

    const bRollsJson = formData.get('bRolls') as string;
    let bRolls = bRollsJson ? JSON.parse(bRollsJson) : [];

    let subtitles = subtitlesJson ? JSON.parse(subtitlesJson) : [];

    if (trimStart > 0) {
      subtitles = subtitles.map((sub: any) => ({
        ...sub,
        start: sub.start - trimStart,
        end: sub.end - trimStart
      })).filter((sub: any) => sub.end > 0);

      bRolls = bRolls.map((broll: any) => ({
        ...broll,
        start: broll.start - trimStart,
        end: broll.end - trimStart
      })).filter((broll: any) => broll.end > 0);
    }

    const subtitleStyle = subtitleStyleJson ? JSON.parse(subtitleStyleJson) : null;

    const coverWatermarkJson = formData.get('coverWatermark') as string;
    const coverWatermark = coverWatermarkJson ? JSON.parse(coverWatermarkJson) : null;

    const tempDir = join(process.cwd(), 'tmp');
    const outputDir = join(process.cwd(), 'public', 'exports');

    // Ensure directories exist
    await mkdir(tempDir, { recursive: true });
    await mkdir(outputDir, { recursive: true });

    // Trigger serialized cleanup in background for temp/exports only (do not wipe uploads during active export)
    cleanupOldFiles(tempDir, 2).catch(console.error);
    cleanupOldFiles(outputDir, 2).catch(console.error);

    const uploadDir = join(process.cwd(), 'public', 'uploads');

    const uuid = crypto.randomUUID();
    const srtPath = join(tempDir, `${uuid}_subs.srt`);
    const outputFileName = `${uuid}_exported.mp4`;
    const outputPath = join(outputDir, outputFileName);

    let inputVideoPath = join(tempDir, `${uuid}_input.mp4`);
    let shouldDeleteInputVideo = true;

    if (videoUrlParam) {
      const cleanRel = videoUrlParam.replace(/^\/+/, '');
      const candidatePath = resolve(process.cwd(), 'public', cleanRel);
      const allowedRoot = resolve(uploadDir) + sep;
      if (candidatePath.startsWith(allowedRoot) && fs.existsSync(candidatePath)) {
        inputVideoPath = candidatePath;
        shouldDeleteInputVideo = false;
      } else if (!videoFile) {
        return NextResponse.json({ error: 'Merged video file not found on server.' }, { status: 400 });
      }
    }

    if (shouldDeleteInputVideo) {
      if (!videoFile) {
        return NextResponse.json({ error: 'No video file provided' }, { status: 400 });
      }
      const videoBuffer = Buffer.from(await videoFile.arrayBuffer());
      await writeFile(inputVideoPath, videoBuffer);
    }

    // Save Subtitles (SRT or ASS depending on animated mode)
    let subtitleFilePath = srtPath;
    if (animatedSubtitles) {
      const targetW = aspectRatio === '9:16' ? 1080 : aspectRatio === '1:1' ? 1080 : 1920;
      const targetH = aspectRatio === '9:16' ? 1920 : aspectRatio === '1:1' ? 1080 : 1080;
      const assContent = generateAss(subtitles, subtitleStyle, targetW, targetH);
      subtitleFilePath = join(tempDir, `${uuid}_subs.ass`);
      await writeFile(subtitleFilePath, assContent);
    } else {
      const srtContent = generateSrt(subtitles);
      await writeFile(srtPath, srtContent);
    }

    let bgMusicPath = '';
    if (bgMusicFile) {
      bgMusicPath = join(tempDir, `${uuid}_bgmusic.mp3`);
      const bgBuffer = Buffer.from(await bgMusicFile.arrayBuffer());
      await writeFile(bgMusicPath, bgBuffer);
    }

    // Use a relative path to avoid the Windows drive letter colon (C:) which completely breaks FFmpeg's filter parser
    const relativeSubPath = require('path').relative(process.cwd(), subtitleFilePath);
    const escapedSubPath = relativeSubPath.replace(/\\/g, '/');

    // Download B-Rolls
    const downloadedBRolls = [];
    for (const broll of bRolls) {
      if (broll.mediaUrl) {
        try {
          const res = await fetch(broll.mediaUrl);
          const buf = Buffer.from(await res.arrayBuffer());
          const path = join(tempDir, `${uuid}_broll_${broll.id}.mp4`);
          await writeFile(path, buf);
          downloadedBRolls.push({ ...broll, localPath: path });
        } catch (err) {
          console.warn(`Failed to download B-Roll: ${broll.mediaUrl}`);
        }
      }
    }

    let forceStyleStr = '';
    if (subtitleStyle && !animatedSubtitles) {
      const pColor = parseColorToASS(subtitleStyle.textColor || '#ffffff');
      const isTransparent = subtitleStyle.backgroundColor === 'transparent';
      const bColor = isTransparent ? '&H00000000' : parseColorToASS(subtitleStyle.backgroundColor || '#000000b3');
      const size = subtitleStyle.fontSize || 24;

      if (isTransparent) {
        forceStyleStr = `:force_style='Fontname=Battambang,Fontsize=${size},PrimaryColour=${pColor},OutlineColour=${bColor},BorderStyle=1,Outline=2,Shadow=1'`;
      } else {
        // BorderStyle=3 is Opaque Box in ASS (4 is invalid)
        forceStyleStr = `:force_style='Fontname=Battambang,Fontsize=${size},PrimaryColour=${pColor},BackColour=${bColor},BorderStyle=3,Outline=0,Shadow=0'`;
      }
    }

    const ttsSubtitles = subtitles.filter((s: any) => s.audioUrl);
    const hasTTS = ttsSubtitles.length > 0;
    const hasSFX = bRolls.length > 0;
    let sfxAudioIndex = -1;

    let command = ffmpeg(inputVideoPath);
    if (trimStart > 0) {
      command = command.seekInput(trimStart);
    }
    if (trimEnd > 0 && trimEnd > trimStart) {
      command = command.setDuration(trimEnd - trimStart);
    }

    let outputOptions: string[] = [];

    let complexFilters: string[] = [];
    let currentV = '[0:v]';
    let filterIndex = 0;
    let inputIndex = 1; // 0 is video

    // --- 1. Video Adjustments (Color, Lighting, Orientation) ---
    const videoBrightnessStr = formData.get('videoBrightness') as string;
    const videoBrightness = videoBrightnessStr ? parseFloat(videoBrightnessStr) : 100;
    const videoContrastStr = formData.get('videoContrast') as string;
    const videoContrast = videoContrastStr ? parseFloat(videoContrastStr) : 100;
    const videoSaturationStr = formData.get('videoSaturation') as string;
    const videoSaturation = videoSaturationStr ? parseFloat(videoSaturationStr) : 100;
    const videoFlipH = formData.get('videoFlipH') === 'true';
    const videoRotationStr = formData.get('videoRotation') as string;
    const videoRotation = videoRotationStr ? parseInt(videoRotationStr, 10) : 0;
    const videoSpeedStr = formData.get('videoSpeed') as string;
    const videoSpeed = videoSpeedStr ? Math.max(0.25, Math.min(4.0, parseFloat(videoSpeedStr))) : 1.0;

    const origVideoFilters: string[] = [];
    if (trimStart > 0 || Math.abs(videoSpeed - 1.0) > 0.01) {
      origVideoFilters.push('setpts=PTS-STARTPTS');
    }
    if (Math.abs(videoSpeed - 1.0) > 0.01) {
      origVideoFilters.push(`setpts=PTS/${videoSpeed.toFixed(4)}`);
    }
    if (videoFlipH) {
      origVideoFilters.push('hflip');
    }
    if (videoRotation === 90) {
      origVideoFilters.push('transpose=1');
    } else if (videoRotation === 180) {
      origVideoFilters.push('hflip,vflip');
    } else if (videoRotation === 270) {
      origVideoFilters.push('transpose=2');
    }

    if (videoBrightness !== 100 || videoContrast !== 100 || videoSaturation !== 100) {
      const b = ((videoBrightness - 100) / 100).toFixed(2);
      const c = (videoContrast / 100).toFixed(2);
      const s = (videoSaturation / 100).toFixed(2);
      origVideoFilters.push(`eq=brightness=${b}:contrast=${c}:saturation=${s}`);
    }

    if (origVideoFilters.length > 0) {
      const nextV = `[v${++filterIndex}]`;
      complexFilters.push(`${currentV}${origVideoFilters.join(',')}${nextV}`);
      currentV = nextV;
    }

    // --- 2. Canvas, Aspect Ratio & Background Styling ---
    const videoBgType = (formData.get('videoBgType') as string) || 'color';
    const videoBgColor = (formData.get('videoBgColor') as string) || '#000000';
    const videoFitMode = (formData.get('videoFitMode') as string) || 'contain';
    const videoPaddingStr = formData.get('videoPadding') as string;
    const videoPadding = videoPaddingStr ? parseInt(videoPaddingStr, 10) : 0;

    let targetW = 1920;
    let targetH = 1080;
    const isCustomAspect = aspectRatio && aspectRatio !== 'original';

    if (isCustomAspect || videoPadding > 0 || videoBgType === 'color' || videoBgType === 'blur' || videoBgType === 'gradient') {
      if (isCustomAspect) {
        targetW = aspectRatio === '9:16' ? 1080 : aspectRatio === '1:1' ? 1080 : 1920;
        targetH = aspectRatio === '9:16' ? 1920 : aspectRatio === '1:1' ? 1080 : 1080;
      }

      // If user keeps original aspect and no padding and color is black, no extra canvas scaling is needed
      if (!isCustomAspect && videoPadding === 0 && (videoBgType !== 'color' || videoBgColor === '#000000')) {
        // keep currentV
      } else {
        const effectiveW = Math.max(160, targetW - videoPadding * 2);
        const effectiveH = Math.max(160, targetH - videoPadding * 2);

        if (videoBgType === 'color') {
          // Format color for FFmpeg: '#1e1b4b' -> '0x1E1B4B'
          let cleanHex = videoBgColor.replace('#', '');
          if (cleanHex.length === 3) cleanHex = cleanHex.split('').map(c => c + c).join('');
          const ffmpegColor = `0x${cleanHex.toUpperCase()}`;

          const nextV = `[v${++filterIndex}]`;
          if (videoFitMode === 'cover' && videoPadding === 0) {
            complexFilters.push(`${currentV}scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}${nextV}`);
          } else {
            complexFilters.push(
              `${currentV}scale=${effectiveW}:${effectiveH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=${ffmpegColor}${nextV}`
            );
          }
          currentV = nextV;
        } else {
          // Blur background (or gradient fallback)
          const nextV = `[v${++filterIndex}]`;
          if (videoFitMode === 'cover' && videoPadding === 0) {
            complexFilters.push(`${currentV}scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}${nextV}`);
          } else {
            complexFilters.push(`${currentV}split[orig_${filterIndex}][bg_${filterIndex}]`);
            complexFilters.push(`[bg_${filterIndex}]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},boxblur=40:10[bg_blurred_${filterIndex}]`);
            complexFilters.push(`[orig_${filterIndex}]scale=${effectiveW}:${effectiveH}:force_original_aspect_ratio=decrease[fg_${filterIndex}]`);
            complexFilters.push(`[bg_blurred_${filterIndex}][fg_${filterIndex}]overlay=(main_w-overlay_w)/2:(main_h-overlay_h)/2${nextV}`);
          }
          currentV = nextV;
        }
      }
    }

    // Apply B-Rolls
    for (const broll of downloadedBRolls) {
      command = command.input(broll.localPath);
      const bRollInputIndex = inputIndex++;
      const nextV = `[v${++filterIndex}]`;
      // Scale and crop the B-Roll
      complexFilters.push(`[${bRollInputIndex}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH}[br_${filterIndex}]`);
      complexFilters.push(`${currentV}[br_${filterIndex}]overlay=enable='between(t,${broll.start},${broll.end})'${nextV}`);
      currentV = nextV;
    }

    const burnLogoWatermarkStr = formData.get('burnLogoWatermark') as string;
    const burnLogoWatermark = burnLogoWatermarkStr === 'false' ? false : true;

    let activeWatermarkPath = '';
    if (burnLogoWatermark) {
      const customWatermarkFile = formData.get('customWatermarkFile') as File | null;
      if (customWatermarkFile) {
        activeWatermarkPath = join(tempDir, `${uuid}_custom_watermark.png`);
        const wmBuffer = Buffer.from(await customWatermarkFile.arrayBuffer());
        await writeFile(activeWatermarkPath, wmBuffer);
      } else {
        const defaultWmPath = join(process.cwd(), 'public', 'watermark.png');
        if (fs.existsSync(defaultWmPath)) {
          activeWatermarkPath = defaultWmPath;
        }
      }
    }

    if (burnLogoWatermark && activeWatermarkPath) {
      command = command.input(activeWatermarkPath);
      const wmInputIndex = inputIndex++;
      const nextV = `[v${++filterIndex}]`;
      complexFilters.push(`[${wmInputIndex}:v]scale=180:-1[wm_scaled]`);
      complexFilters.push(`${currentV}[wm_scaled]overlay=main_w-overlay_w-30:30${nextV}`);
      currentV = nextV;
    }

    if (coverWatermark?.enabled) {
      const hRatio = coverWatermark.height / 100;
      const nextV = `[v${++filterIndex}]`;
      complexFilters.push(`${currentV}drawbox=x=0:y=ih-ih*${hRatio}:w=iw:h=ih*${hRatio}:color=black@0.9:t=fill${nextV}`);
      currentV = nextV;
    }

    if (subtitles.length > 0 && burnSubtitles) {
      const nextV = `[v${++filterIndex}]`;
      // Use a relative path for fontsdir to avoid the Windows drive letter colon (C:) breaking the filter
      const relativeFontsDir = require('path').relative(process.cwd(), join(process.cwd(), 'public', 'fonts'));
      const escapedFontsDir = relativeFontsDir.replace(/\\/g, '/');
      complexFilters.push(`${currentV}subtitles='${escapedSubPath}':fontsdir='${escapedFontsDir}'${forceStyleStr}${nextV}`);
      currentV = nextV;
    }

    const hasVideoTrim = trimStart > 0 || (trimEnd > 0 && trimEnd > trimStart);
    if (currentV !== '[0:v]') {
      outputOptions.push(
        '-map', currentV,
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '23',
        '-threads', '0',
        '-movflags', '+faststart'
      );
    } else if (!hasVideoTrim) {
      // Zero video filters or trims active -> instant stream copy (no CPU re-encode!)
      outputOptions.push(
        '-map', '0:v',
        '-c:v', 'copy',
        '-movflags', '+faststart'
      );
    } else {
      outputOptions.push(
        '-map', '0:v',
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '23',
        '-threads', '0',
        '-movflags', '+faststart'
      );
    }

    const syncVoiceStr = formData.get('syncVoice') as string;
    const syncVoice = syncVoiceStr === 'true';

    const tempSessionFiles: string[] = [srtPath];
    if (shouldDeleteInputVideo) tempSessionFiles.push(inputVideoPath);
    let hasAudibleMixedTrack = false;

    if (hasTTS || hasSFX) {
      const mixedAudioPath = join(tempDir, `${uuid}_mixed_audio.wav`);
      tempSessionFiles.push(mixedAudioPath);
      const clips: Array<{ pcm: Buffer; startSec: number }> = [];
      let foundTtsFiles = 0;

      if (hasTTS) {
        // Deduplicate subtitles (exact slot OR identical text fired back-to-back within 0.8s)
        const uniqueTts = [];
        const seen = new Set();
        const lastSeenByText = new Map<string, number>();
        for (const sub of ttsSubtitles) {
          const normText = String(sub.text || '').trim().replace(/\s+/g, ' ');
          if (!normText) continue;
          const key = `${Math.round(sub.start * 10)}-${Math.round(sub.end * 10)}-${normText}`;
          const prevStart = lastSeenByText.get(normText);
          if (!seen.has(key) && (prevStart === undefined || Math.abs(sub.start - prevStart) > 0.8)) {
            seen.add(key);
            lastSeenByText.set(normText, sub.start);
            uniqueTts.push(sub);
          }
        }

        const sortedTts = [...uniqueTts].sort((a, b) => a.start - b.start);
        const speechRateStr = formData.get('speechRate') as string;
        const speechRate = speechRateStr ? parseFloat(speechRateStr) : 1.0;

        // Decode all TTS clips with bounded parallelism (8 concurrent FFmpeg workers)
        const decodedResults = new Array<{ pcm: Buffer; found: boolean }>(sortedTts.length);
        const TTS_DECODE_CONCURRENCY = 8;
        for (let batchStart = 0; batchStart < sortedTts.length; batchStart += TTS_DECODE_CONCURRENCY) {
          const batchSlice = sortedTts.slice(batchStart, batchStart + TTS_DECODE_CONCURRENCY);
          const batchResults = await Promise.all(
            batchSlice.map((sub, offset) => {
              const clipIdx = batchStart + offset;
              let audioFileName = '';
              if (sub.audioUrl.includes('?file=')) {
                audioFileName = sub.audioUrl.split('?file=')[1];
              } else {
                audioFileName = sub.audioUrl.split('/').pop() || '';
              }
              try { audioFileName = decodeURIComponent(audioFileName); } catch { }
              const audioPath = join(uploadDir, audioFileName);

              const visualDur = Math.max(0.4, sub.end - sub.start);
              let atempo = speechRate;
              if (syncVoice && sub.audioDuration && sub.audioDuration > 0) {
                const requiredRate = sub.audioDuration / visualDur;
                // Never slow below 1.0x (prevents sluggish/drunken audio); gently speed up (up to 1.32x) only when needed
                atempo = Math.min(Math.max(requiredRate, 1.0), 1.32);
              }

              const tempPcmPath = join(tempDir, `${uuid}_pcm_${clipIdx}.wav`);
              return decodeToPCM(audioPath, tempPcmPath, atempo);
            })
          );
          for (let offset = 0; offset < batchResults.length; offset++) {
            decodedResults[batchStart + offset] = batchResults[offset];
          }
        }

        // Smart zero-cutoff, zero-overlap scheduler:
        // If a line finishes slightly after the next cue's start, shift the next cue cleanly (up to 1.2s)
        // instead of chopping words mid-sentence; only crossfade if an extreme chain exceeds the 1.2s cap.
        let lastAudioEnd = 0;
        const MAX_QUEUE_SHIFT_SEC = 1.5;

        for (let clipIdx = 0; clipIdx < sortedTts.length; clipIdx++) {
          const sub = sortedTts[clipIdx];
          const decoded = decodedResults[clipIdx];
          if (decoded.found) foundTtsFiles++;

          const clipPcm = decoded.pcm;
          if (clipPcm.length === 0) continue;

          const desiredStart = Math.max(0, sub.start);
          let actualStart = desiredStart;
          if (desiredStart < lastAudioEnd + 0.05) {
            actualStart = Math.min(desiredStart + MAX_QUEUE_SHIFT_SEC, lastAudioEnd + 0.05);
          }

          if (actualStart < lastAudioEnd && clips.length > 0) {
            const prev = clips[clips.length - 1];
            const maxPrevSec = Math.max(0.05, actualStart - prev.startSec - 0.02);
            prev.pcm = capClipToMaxDuration(prev.pcm, maxPrevSec);
          }

          const clipDurSec = clipPcm.length / (CH * BPS * SR);
          clips.push({ pcm: clipPcm, startSec: actualStart });
          lastAudioEnd = actualStart + clipDurSec;
        }

        if (sortedTts.length > 0 && foundTtsFiles === 0) {
          // Clean up temp files created so far before returning actionable error
          const toDelete = [
            ...(shouldDeleteInputVideo ? [inputVideoPath] : []),
            subtitleFilePath,
            bgMusicPath,
            ...downloadedBRolls.map((b: any) => b.localPath),
          ];
          for (const f of toDelete) {
            if (f) fs.promises.unlink(f).catch(() => { });
          }
          if (burnLogoWatermark && activeWatermarkPath.startsWith(tempDir)) {
            fs.promises.unlink(activeWatermarkPath).catch(() => { });
          }
          return NextResponse.json(
            {
              error: `រកមិនឃើញឯកសារសំឡេង TTS នៅលើ Server ទេ (0/${sortedTts.length} ឯកសារ)។ សូមចុចប៊ូតុង "TTS" ដើម្បីបង្កើតសំឡេងឡើងវិញ មុននឹង Export!`
            },
            { status: 400 }
          );
        }
      }

      if (hasSFX) {
        const whooshPath = join(process.cwd(), 'public', 'whoosh.wav');
        if (fs.existsSync(whooshPath)) {
          const whooshPcmPath = join(tempDir, `${uuid}_whoosh_pcm.wav`);
          const whooshDecoded = await decodeToPCM(whooshPath, whooshPcmPath, 1.0, false);
          if (whooshDecoded.found) tempSessionFiles.push(whooshPcmPath);
          for (const broll of bRolls) {
            clips.push({ pcm: whooshDecoded.pcm, startSec: broll.start });
          }
        }
      }

      const mixResult = mixClipsToWav(clips);
      hasAudibleMixedTrack = mixResult.hasAudibleAudio;
      await writeFile(mixedAudioPath, mixResult.buffer);

      const mixedInputIndex = inputIndex++;
      command = command.input(mixedAudioPath);

      sfxAudioIndex = mixedInputIndex;
    }

    let originalSfxPath = '';
    if (preserveOriginalSfx && originalSfxUrlParam) {
      const cleanRel = originalSfxUrlParam.replace(/^\/+/, '');
      const candidatePath = resolve(process.cwd(), 'public', cleanRel);
      const allowedRoot = resolve(uploadDir) + sep;
      if (candidatePath.startsWith(allowedRoot) && fs.existsSync(candidatePath)) {
        originalSfxPath = candidatePath;
      }
    }

    let currentA = `[0:a]`;

    if (sfxAudioIndex !== -1) {
      const nextA = `[a${++filterIndex}]`;
      if (hasTTS) {
        if (originalSfxPath) {
          // Preserve AI-separated original SFX/BGM (vocals removed) and smoothly duck while Khmer TTS speaks
          const sfxInputOpts: string[] = [];
          if (trimStart > 0) sfxInputOpts.push('-ss', String(trimStart));
          if (trimEnd > 0 && trimEnd > trimStart) sfxInputOpts.push('-t', String(trimEnd - trimStart));
          command = command.input(originalSfxPath);
          if (sfxInputOpts.length > 0) command = command.inputOptions(sfxInputOpts);
          const origSfxInputIndex = inputIndex++;

          let sfxSpeedChain = `[${origSfxInputIndex}:a]`;
          if (Math.abs(videoSpeed - 1.0) > 0.01) {
            const speedParts: string[] = [];
            let rem = videoSpeed;
            while (rem > 2.0) { speedParts.push('atempo=2.0'); rem /= 2.0; }
            while (rem < 0.5) { speedParts.push('atempo=0.5'); rem /= 0.5; }
            speedParts.push(`atempo=${rem.toFixed(4)}`);
            complexFilters.push(`${sfxSpeedChain}${speedParts.join(',')}[orig_sfx_spd]`);
            sfxSpeedChain = '[orig_sfx_spd]';
          }

          complexFilters.push(`${sfxSpeedChain}volume=${originalSfxVolume.toFixed(3)}[orig_sfx_vol]`);
          if (hasAudibleMixedTrack) {
            complexFilters.push(`[${sfxAudioIndex}:a]asplit[tts_main][tts_sc_raw]`);
            complexFilters.push(`[tts_sc_raw]apad[tts_sc]`);
            complexFilters.push(`[orig_sfx_vol][tts_sc]sidechaincompress=threshold=0.04:ratio=2.8:attack=25:release=300[orig_sfx_ducked]`);
            complexFilters.push(`[tts_main][orig_sfx_ducked]amix=inputs=2:duration=longest:dropout_transition=2:normalize=0${nextA}`);
            currentA = nextA;
          } else {
            currentA = '[orig_sfx_vol]';
          }
          hasAudibleMixedTrack = true;
        } else {
          // Default: Do NOT include original video sound, only the generated TTS/SFX
          currentA = `[${sfxAudioIndex}:a]`;
        }
      } else {
        // Mix original audio with SFX without lowering volume
        complexFilters.push(`${currentA}[${sfxAudioIndex}:a]amix=inputs=2:duration=first:dropout_transition=2:normalize=0${nextA}`);
        currentA = nextA;
        hasAudibleMixedTrack = true;
      }
    } else if (originalSfxPath) {
      const sfxInputOpts: string[] = [];
      if (trimStart > 0) sfxInputOpts.push('-ss', String(trimStart));
      if (trimEnd > 0 && trimEnd > trimStart) sfxInputOpts.push('-t', String(trimEnd - trimStart));
      command = command.input(originalSfxPath);
      if (sfxInputOpts.length > 0) command = command.inputOptions(sfxInputOpts);
      const origSfxInputIndex = inputIndex++;
      const nextA = `[a${++filterIndex}]`;
      complexFilters.push(`[${origSfxInputIndex}:a]volume=${originalSfxVolume.toFixed(3)}${nextA}`);
      currentA = nextA;
      hasAudibleMixedTrack = true;
    }

    if (bgMusicPath) {
      const bgMusicInputIndex = inputIndex++;
      command = command.input(bgMusicPath).inputOptions(['-stream_loop', '-1']);

      const nextA = `[a${++filterIndex}]`;
      complexFilters.push(`[${bgMusicInputIndex}:a]volume=${bgMusicVolume}[bg_vol]`);
      // Keep full TTS speech volume without cutting in half (normalize=0)
      complexFilters.push(`${currentA}[bg_vol]amix=inputs=2:duration=first:dropout_transition=2:normalize=0${nextA}`);
      currentA = nextA;
      hasAudibleMixedTrack = true;
    }

    if (currentA !== '[0:a]') {
      // TTS clips are already studio-mastered in /api/ai/tts (-16 LUFS, EQ, compressor).
      // Avoid running loudnorm a second time (which pumps volume across silent gaps); only apply a peak safety limiter when mixing BG music or SFX.
      if (hasAudibleMixedTrack && (bgMusicPath || originalSfxPath || (!hasTTS && hasSFX))) {
        const masteredA = `[a${++filterIndex}]`;
        complexFilters.push(`${currentA}alimiter=limit=0.95:attack=5:release=50${masteredA}`);
        currentA = masteredA;
      }

      // If currentA is a raw stream like '[2:a]', we need to strip the brackets for the -map argument
      if (currentA.startsWith('[') && currentA.endsWith(']') && currentA.includes(':')) {
        outputOptions.push('-map', currentA.slice(1, -1));
      } else {
        outputOptions.push('-map', currentA);
      }
      outputOptions.push('-c:a', 'aac');
      outputOptions.push('-b:a', '256k'); // High-fidelity studio bitrate
      outputOptions.push('-ar', '48000');
    } else {
      outputOptions.push('-map', '0:a?');
      outputOptions.push('-c:a', 'copy');
    }

    if (complexFilters.length > 0) {
      command = command.complexFilter(complexFilters);
    }

    if (subtitleFilePath !== srtPath) tempSessionFiles.push(subtitleFilePath);
    if (bgMusicPath) tempSessionFiles.push(bgMusicPath);
    if (burnLogoWatermark && activeWatermarkPath.startsWith(tempDir)) tempSessionFiles.push(activeWatermarkPath);
    for (const broll of downloadedBRolls) {
      if (broll.localPath) tempSessionFiles.push(broll.localPath);
    }

    const cleanupSessionTemp = () => {
      for (const f of tempSessionFiles) {
        if (f) fs.promises.unlink(f).catch(() => { });
      }
      cleanupOldFiles(uploadDir, 24, { ttsMaxAgeHours: 168 }).catch(console.error);
    };

    const stream = new ReadableStream({
      start(controller) {
        let isClosed = false;
        const safeEnqueue = (msg: any) => {
          if (isClosed) return;
          try {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(msg) + '\n'));
          } catch (e) {
            isClosed = true;
          }
        };
        const safeClose = () => {
          if (isClosed) return;
          isClosed = true;
          try {
            controller.close();
          } catch (e) { }
        };

        command
          .outputOptions(outputOptions)
          .save(outputPath)
          .on('progress', (progress) => {
            if (progress && typeof progress.percent === 'number') {
              const percent = Math.min(99, Math.round(progress.percent));
              safeEnqueue({ type: 'progress', percent });
            }
          })
          .on('end', () => {
            cleanupSessionTemp();
            safeEnqueue({ type: 'done', url: `/exports/${outputFileName}` });
            safeClose();
          })
          .on('error', (err: any, stdout: any, stderr: any) => {
            cleanupSessionTemp();
            console.error("FFmpeg error:", err);
            console.error("FFmpeg stderr:", stderr);
            const detailedError = `${err.message}\nDetails: ${stderr || 'None'}`;
            safeEnqueue({ type: 'error', message: detailedError });
            safeClose();
          });
      }
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });

  } catch (error: any) {
    console.error('Export API Error:', error);
    return new Response(JSON.stringify({ error: error.message || 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
