import { NextRequest, NextResponse } from 'next/server';
import { writeFile, mkdir, readFile, utimes } from 'fs/promises';
import { join, resolve, sep } from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { spawn } from 'child_process';
import ffmpegStatic from 'ffmpeg-static';

type SepResult = { audioUrl: string; cached: boolean; hasAudio: boolean };
type InFlightJob = {
  promise: Promise<SepResult>;
  percent: number;
  listeners: Set<(pct: number) => void>;
};

const inFlightSeparations = new Map<string, InFlightJob>();

function runExec(
  cmd: string,
  args: string[],
  onStderrLine?: (line: string) => void
): Promise<{ code: number; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let lineBuf = '';
    child.stdout?.on('data', () => {});
    child.stderr?.on('data', (d) => {
      const chunk = d.toString();
      stderr += chunk;
      if (stderr.length > 8000) stderr = stderr.slice(-4000);
      if (onStderrLine) {
        lineBuf += chunk;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? '';
        for (const line of lines) onStderrLine(line.trim());
      }
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (onStderrLine && lineBuf.trim()) onStderrLine(lineBuf.trim());
      resolvePromise({ code: code ?? 1, stderr });
    });
  });
}

function resolveFfmpegBin(): string {
  return ffmpegStatic || 'ffmpeg';
}

function resolvePythonBin(): string {
  return process.env.PYTHON_PATH || 'python';
}

async function runVocalSeparation(
  sourceVideoPath: string,
  cacheKey: string,
  uploadsDir: string,
  tempDir: string,
  onProgress?: (pct: number) => void
): Promise<SepResult> {
  const outMp3Name = `${cacheKey}-novocals.mp3`;
  const outMp3Path = join(uploadsDir, outMp3Name);
  const publicUrl = `/uploads/${outMp3Name}`;

  if (fs.existsSync(outMp3Path)) {
    const stats = fs.statSync(outMp3Path);
    if (stats.size > 1024) {
      const now = new Date();
      utimes(outMp3Path, now, now).catch(() => {});
      onProgress?.(100);
      return { audioUrl: publicUrl, cached: true, hasAudio: true };
    }
  }

  const existing = inFlightSeparations.get(cacheKey);
  if (existing) {
    if (onProgress) {
      existing.listeners.add(onProgress);
      onProgress(existing.percent);
    }
    try {
      return await existing.promise;
    } finally {
      if (onProgress) existing.listeners.delete(onProgress);
    }
  }

  const listeners = new Set<(pct: number) => void>();
  if (onProgress) listeners.add(onProgress);

  const jobEntry: InFlightJob = {
    promise: null as any,
    percent: 1,
    listeners,
  };

  const emit = (pct: number) => {
    const clamped = Math.max(jobEntry.percent, Math.min(99, Math.round(pct)));
    jobEntry.percent = clamped;
    for (const fn of jobEntry.listeners) {
      try { fn(clamped); } catch {}
    }
  };

  jobEntry.promise = (async (): Promise<SepResult> => {
    const uid = crypto.randomUUID().slice(0, 8);
    const decodedWav = join(tempDir, `${cacheKey}_${uid}_in.wav`);
    const separatedWav = join(tempDir, `${cacheKey}_${uid}_novocals.wav`);
    const scriptPath = join(process.cwd(), 'scripts', 'separate_vocals.py');
    const ffmpegBin = resolveFfmpegBin();

    try {
      emit(2);
      // 1. Extract original video audio to clean 44.1kHz stereo 16-bit PCM WAV
      const extractRes = await runExec(ffmpegBin, [
        '-y',
        '-i',
        sourceVideoPath,
        '-vn',
        '-acodec',
        'pcm_s16le',
        '-ar',
        '44100',
        '-ac',
        '2',
        decodedWav,
      ]);

      if (extractRes.code !== 0 || !fs.existsSync(decodedWav) || fs.statSync(decodedWav).size <= 44) {
        return { audioUrl: '', cached: false, hasAudio: false };
      }

      emit(5);
      // 2. Run Demucs (htdemucs) Python worker to remove vocals stem and keep music + SFX
      const pyRes = await runExec(
        resolvePythonBin(),
        ['-u', scriptPath, decodedWav, separatedWav],
        (line) => {
          if (line.startsWith('PROGRESS:')) {
            const raw = parseInt(line.slice('PROGRESS:'.length), 10);
            if (!isNaN(raw)) {
              // Map python 0..99 into 5..95
              emit(5 + Math.round(raw * 0.9));
            }
          }
        }
      );
      if (pyRes.code !== 0 || !fs.existsSync(separatedWav)) {
        throw new Error(`Demucs vocal separation failed (code ${pyRes.code}): ${pyRes.stderr.slice(-500)}`);
      }

      emit(96);
      // 3. Encode clean 48kHz stereo MP3 into public/uploads/ for fast Studio playback + Export mixing
      const encodeRes = await runExec(ffmpegBin, [
        '-y',
        '-i',
        separatedWav,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        outMp3Path,
      ]);

      if (encodeRes.code !== 0 || !fs.existsSync(outMp3Path)) {
        throw new Error(`MP3 encode failed: ${encodeRes.stderr.slice(-400)}`);
      }

      return { audioUrl: publicUrl, cached: false, hasAudio: true };
    } finally {
      fs.promises.unlink(decodedWav).catch(() => {});
      fs.promises.unlink(separatedWav).catch(() => {});
      inFlightSeparations.delete(cacheKey);
    }
  })();

  inFlightSeparations.set(cacheKey, jobEntry);
  return jobEntry.promise;
}

export async function POST(req: NextRequest) {
  let tempUploadPath = '';
  const cleanupTempUpload = () => {
    if (tempUploadPath) {
      fs.promises.unlink(tempUploadPath).catch(() => {});
      tempUploadPath = '';
    }
  };

  try {
    const wantsStream = req.nextUrl.searchParams.get('stream') === '1';
    const formData = await req.formData();
    const videoFile = formData.get('video') as File | null;
    const videoUrlParam = (formData.get('videoUrl') as string) || '';

    const tempDir = join(process.cwd(), 'tmp');
    const uploadsDir = join(process.cwd(), 'public', 'uploads');
    await mkdir(tempDir, { recursive: true });
    await mkdir(uploadsDir, { recursive: true });

    let sourcePath = '';
    let cacheKey = '';

    if (videoUrlParam) {
      const cleanRel = videoUrlParam.replace(/^\/+/, '');
      const candidatePath = resolve(process.cwd(), 'public', cleanRel);
      const allowedUploads = resolve(uploadsDir) + sep;
      const allowedExports = resolve(process.cwd(), 'public', 'exports') + sep;
      if ((candidatePath.startsWith(allowedUploads) || candidatePath.startsWith(allowedExports)) && fs.existsSync(candidatePath)) {
        sourcePath = candidatePath;
        const buf = await readFile(sourcePath);
        cacheKey = crypto.createHash('md5').update(buf).update('_demucs_ht_v1').digest('hex');
      } else if (!videoFile) {
        return NextResponse.json({ success: false, error: 'Video file not found on server' }, { status: 404 });
      }
    }

    if (!sourcePath && videoFile) {
      const buf = Buffer.from(await videoFile.arrayBuffer());
      cacheKey = crypto.createHash('md5').update(buf).update('_demucs_ht_v1').digest('hex');

      const cachedMp3 = join(uploadsDir, `${cacheKey}-novocals.mp3`);
      if (fs.existsSync(cachedMp3) && fs.statSync(cachedMp3).size > 1024) {
        const now = new Date();
        utimes(cachedMp3, now, now).catch(() => {});
        const cachedPayload = {
          success: true,
          audioUrl: `/uploads/${cacheKey}-novocals.mp3`,
          url: `/uploads/${cacheKey}-novocals.mp3`,
          cached: true,
          hasAudio: true,
        };
        if (wantsStream) {
          return new Response(JSON.stringify({ type: 'done', ...cachedPayload }) + '\n', {
            headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' },
          });
        }
        return NextResponse.json(cachedPayload);
      }

      tempUploadPath = join(tempDir, `sep_src_${cacheKey}.mp4`);
      await writeFile(tempUploadPath, buf);
      sourcePath = tempUploadPath;
    }

    if (!sourcePath) {
      return NextResponse.json({ success: false, error: 'No video provided' }, { status: 400 });
    }

    if (!wantsStream) {
      try {
        const result = await runVocalSeparation(sourcePath, cacheKey, uploadsDir, tempDir);
        return NextResponse.json({ success: true, ...result });
      } finally {
        cleanupTempUpload();
      }
    }

    // Stream NDJSON progress + 2.5s heartbeats so Chrome never hits idle headersTimeout on long clips
    const stream = new ReadableStream({
      async start(controller) {
        let closed = false;
        let lastSentPct = 1;
        const encoder = new TextEncoder();

        const send = (obj: any) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(JSON.stringify(obj) + '\n'));
          } catch {
            closed = true;
          }
        };

        const heartbeat = setInterval(() => {
          send({ type: 'progress', percent: lastSentPct });
        }, 2500);

        send({ type: 'progress', percent: 1 });

        try {
          const result = await runVocalSeparation(sourcePath, cacheKey, uploadsDir, tempDir, (pct) => {
            lastSentPct = Math.max(lastSentPct, pct);
            send({ type: 'progress', percent: lastSentPct });
          });
          send({ type: 'done', success: true, url: result.audioUrl, ...result });
        } catch (err: any) {
          console.error('Vocal separation API error:', err);
          send({ type: 'error', message: err?.message || 'Vocal separation failed' });
        } finally {
          clearInterval(heartbeat);
          cleanupTempUpload();
          if (!closed) {
            closed = true;
            try { controller.close(); } catch {}
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (error: any) {
    cleanupTempUpload();
    console.error('Vocal separation API error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Vocal separation failed' },
      { status: 500 }
    );
  }
}
