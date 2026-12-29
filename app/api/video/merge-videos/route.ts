import { NextRequest, NextResponse } from 'next/server';
import { writeFile, mkdir } from 'fs/promises';
import { join } from 'path';
import fs from 'fs';
import { spawn } from 'child_process';
import crypto from 'crypto';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';
import { cleanupOldFiles } from '@/lib/cleanup';

if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

async function ensureDir(dir: string) {
  try {
    await mkdir(dir, { recursive: true });
  } catch {
    // Ignore error if directory exists
  }
}

type ProbedClip = {
  width: number;
  height: number;
  fps: number;
  tbn: string;
  vCodec: string;
  pixFmt: string;
  duration: number;
  hasAudio: boolean;
  aCodec: string;
  sampleRate: number;
  channels: string;
};

async function probeVideoFile(filePath: string): Promise<ProbedClip> {
  const fallback: ProbedClip = {
    width: 1920,
    height: 1080,
    fps: 30,
    tbn: '',
    vCodec: '',
    pixFmt: '',
    duration: 0,
    hasAudio: true,
    aCodec: '',
    sampleRate: 0,
    channels: '',
  };
  if (!ffmpegStatic) return fallback;

  return new Promise((resolve) => {
    const proc = spawn(ffmpegStatic!, ['-i', filePath]);
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('close', () => {
      let duration = 0;
      const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
      if (durMatch) {
        duration =
          parseInt(durMatch[1], 10) * 3600 +
          parseInt(durMatch[2], 10) * 60 +
          parseFloat(durMatch[3]);
      }

      let width = 1920;
      let height = 1080;
      let fps = 30;
      let tbn = '';
      let vCodec = '';
      let pixFmt = '';
      const vidLine = stderr.match(/Stream #0:\d+[^\r\n]*Video:\s*([^\r\n]+)/);
      if (vidLine) {
        const line = vidLine[1];
        const codecMatch = line.match(/^([a-z0-9_]+)/i);
        if (codecMatch) vCodec = codecMatch[1].toLowerCase();

        const pixMatch = line.match(/\b(yuv[a-z0-9]+|nv12|rgb[a-z0-9]*)\b/i);
        if (pixMatch) pixFmt = pixMatch[1].toLowerCase();

        const resMatch = line.match(/\b(\d{2,5})x(\d{2,5})\b/);
        if (resMatch) {
          width = parseInt(resMatch[1], 10);
          height = parseInt(resMatch[2], 10);
        }
        const fpsMatch = line.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)/);
        if (fpsMatch) {
          const parsedFps = parseFloat(fpsMatch[1]);
          if (parsedFps > 1 && parsedFps <= 120) fps = parsedFps;
        }
        const tbnMatch = line.match(/(\d+(?:\.\d+)?[kM]?)\s*tbn\b/);
        if (tbnMatch) tbn = tbnMatch[1];
      }

      let hasAudio = false;
      let aCodec = '';
      let sampleRate = 0;
      let channels = '';
      const audLine = stderr.match(/Stream #0:\d+[^\r\n]*Audio:\s*([^\r\n]+)/);
      if (audLine) {
        hasAudio = true;
        const line = audLine[1];
        const codecMatch = line.match(/^([a-z0-9_]+)/i);
        if (codecMatch) aCodec = codecMatch[1].toLowerCase();
        const srMatch = line.match(/(\d+)\s*Hz/i);
        if (srMatch) sampleRate = parseInt(srMatch[1], 10);
        const chMatch = line.match(/\b(mono|stereo|5\.1|7\.1|\d+ channels)\b/i);
        if (chMatch) channels = chMatch[1].toLowerCase();
      }

      resolve({
        width,
        height,
        fps,
        tbn,
        vCodec,
        pixFmt,
        duration,
        hasAudio,
        aCodec,
        sampleRate,
        channels,
      });
    });
    proc.on('error', () => resolve(fallback));
  });
}

function canUseFastStreamCopy(
  clips: ProbedClip[],
  trims: Array<{ start: number; end: number }>,
  edits: Array<any>
): boolean {
  if (clips.length < 2) return false;
  const base = clips[0];
  if (!base.vCodec || !base.tbn || !base.pixFmt) return false;

  for (let i = 0; i < clips.length; i++) {
    const t = trims[i];
    if (t && (t.start > 0 || t.end > 0)) return false;

    const e = edits[i];
    if (e) {
      if (Math.abs((Number(e.speed) || 1) - 1) > 0.01) return false;
      if (e.flipHorizontal || (Number(e.rotation) || 0) !== 0) return false;
      if (
        (e.brightness !== undefined && Number(e.brightness) !== 100) ||
        (e.contrast !== undefined && Number(e.contrast) !== 100) ||
        (e.saturation !== undefined && Number(e.saturation) !== 100) ||
        (e.volume !== undefined && Number(e.volume) !== 100)
      ) {
        return false;
      }
    }

    const c = clips[i];
    if (
      c.vCodec !== base.vCodec ||
      c.width !== base.width ||
      c.height !== base.height ||
      c.pixFmt !== base.pixFmt ||
      c.tbn !== base.tbn ||
      Math.abs(c.fps - base.fps) > 0.05 ||
      c.hasAudio !== base.hasAudio ||
      c.aCodec !== base.aCodec ||
      c.sampleRate !== base.sampleRate ||
      c.channels !== base.channels
    ) {
      return false;
    }
  }
  return true;
}

function buildAtempoFilters(speed: number): string[] {
  const filters: string[] = [];
  let remaining = Math.max(0.25, Math.min(4.0, speed));
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  while (remaining < 0.5) {
    filters.push('atempo=0.5');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1.0) > 0.01) {
    filters.push(`atempo=${remaining.toFixed(4)}`);
  }
  return filters;
}

function parseTimemarkSeconds(timemark?: string): number {
  if (!timemark) return 0;
  const m = timemark.match(/(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return 0;
  return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
}

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const files = formData.getAll('videos') as File[];
    const trimsStr = formData.getAll('trims') as string[];
    const editsStr = formData.getAll('edits') as string[];

    if (!files || files.length === 0) {
      return NextResponse.json({ error: 'No videos provided' }, { status: 400 });
    }

    const uploadDir = join(process.cwd(), 'public', 'uploads');
    const tempDir = join(process.cwd(), 'tmp');
    await ensureDir(uploadDir);
    await ensureDir(tempDir);

    // Serialized cleanup with long retention for TTS cache
    cleanupOldFiles(uploadDir, 24, { ttsMaxAgeHours: 168 }).catch(console.error);
    cleanupOldFiles(tempDir, 2).catch(console.error);

    const sessionId = crypto.randomUUID();
    const tempFiles: string[] = [];

    // Save uploaded clips in parallel
    await Promise.all(
      files.map(async (file, i) => {
        const buffer = Buffer.from(await file.arrayBuffer());
        const ext = file.name.split('.').pop() || 'mp4';
        const filePath = join(uploadDir, `${sessionId}-part${i}.${ext}`);
        await writeFile(filePath, buffer);
        tempFiles[i] = filePath;
      })
    );

    // If only 1 video, just return it without merging
    if (tempFiles.length === 1) {
      return NextResponse.json({
        success: true,
        url: `/uploads/${sessionId}-part0.${files[0].name.split('.').pop() || 'mp4'}`,
      });
    }

    const parsedTrims = tempFiles.map((_, i) => {
      if (trimsStr[i]) {
        try {
          const trim = JSON.parse(trimsStr[i]);
          return {
            start: Math.max(0, Number(trim.start) || 0),
            end: Math.max(0, Number(trim.end) || 0),
          };
        } catch {}
      }
      return { start: 0, end: 0 };
    });

    const parsedEdits = tempFiles.map((_, i) => {
      if (editsStr[i]) {
        try {
          return JSON.parse(editsStr[i]);
        } catch {}
      }
      return {};
    });

    // Probe every input clip in parallel
    const probedClips = await Promise.all(tempFiles.map((f) => probeVideoFile(f)));
    const fastCopy = canUseFastStreamCopy(probedClips, parsedTrims, parsedEdits);

    const rawW = probedClips[0]?.width || 1920;
    const rawH = probedClips[0]?.height || 1080;
    const targetW = rawW % 2 === 0 ? rawW : rawW - 1;
    const targetH = rawH % 2 === 0 ? rawH : rawH - 1;
    const targetFps = Number((probedClips[0]?.fps || 30).toFixed(3));

    const outputPath = join(uploadDir, `${sessionId}-merged.mp4`);
    const outputUrl = `/uploads/${sessionId}-merged.mp4`;
    const listPath = join(tempDir, `${sessionId}-concat-list.txt`);

    const cleanupParts = () => {
      for (const file of tempFiles) {
        try {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } catch (e) {
          console.error('Error cleaning up temp file', e);
        }
      }
      try {
        if (fs.existsSync(listPath)) fs.unlinkSync(listPath);
      } catch {}
    };

    const stream = new ReadableStream({
      start(controller) {
        let isClosed = false;
        const safeEnqueue = (data: any) => {
          if (isClosed) return;
          try {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(data) + '\n'));
          } catch {
            isClosed = true;
          }
        };
        const safeClose = () => {
          if (isClosed) return;
          isClosed = true;
          try {
            controller.close();
          } catch {}
        };

        const command = ffmpeg();
        let totalExpectedDuration = 0;

        if (fastCopy) {
          // Fast zero-reencode video stream copy via concat demuxer, while decoding & normalizing
          // each clip's audio stream independently (never -c:a copy across MP4s, whose differing AAC extradata causes mid-video decoder errors).
          const listContent = tempFiles
            .map((f) => `file '${f.replace(/\\/g, '/')}'`)
            .join('\n');
          fs.writeFileSync(listPath, listContent);
          totalExpectedDuration = probedClips.reduce((sum, c) => sum + (c.duration || 0), 0);

          command.input(listPath).inputOptions(['-f', 'concat', '-safe', '0']);

          const hasAudio = Boolean(probedClips[0]?.hasAudio);
          if (hasAudio) {
            const audioFilters: string[] = [];
            const aLabels: string[] = [];
            for (let i = 0; i < tempFiles.length; i++) {
              command.input(tempFiles[i]);
              const inputIdx = i + 1;
              const dur = probedClips[i]?.duration || 0;
              const trimPad = dur > 0 ? `,apad=whole_dur=${dur.toFixed(3)},atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS` : '';
              audioFilters.push(
                `[${inputIdx}:a]aresample=48000:async=1,aformat=sample_fmts=fltp:channel_layouts=stereo${trimPad}[fa${i}]`
              );
              aLabels.push(`[fa${i}]`);
            }
            audioFilters.push(`${aLabels.join('')}concat=n=${tempFiles.length}:v=0:a=1[outa]`);
            command
              .complexFilter(audioFilters)
              .outputOptions([
                '-map', '0:v',
                '-map', '[outa]',
                '-c:v', 'copy',
                '-c:a', 'aac',
                '-ar', '48000',
                '-b:a', '192k',
                '-movflags', '+faststart',
              ]);
          } else {
            command.outputOptions(['-map', '0:v', '-an', '-c:v', 'copy', '-movflags', '+faststart']);
          }
        } else {
          const complexFilters: string[] = [];
          const concatInputs: string[] = [];

          for (let i = 0; i < tempFiles.length; i++) {
            command.input(tempFiles[i]);
            const clipInfo = probedClips[i];
            const trimStart = parsedTrims[i].start;
            const trimEnd = parsedTrims[i].end;
            const edit = parsedEdits[i] || {};

            const speed = Math.max(0.25, Math.min(4.0, Number(edit.speed) || 1.0));
            const volume = edit.volume !== undefined ? Math.max(0, Number(edit.volume)) : 100;
            const brightness = edit.brightness !== undefined ? Number(edit.brightness) : 100;
            const contrast = edit.contrast !== undefined ? Number(edit.contrast) : 100;
            const saturation = edit.saturation !== undefined ? Number(edit.saturation) : 100;
            const flipH = Boolean(edit.flipHorizontal);
            const rotation = Number(edit.rotation) || 0;

            const hasTrim = trimStart > 0 || trimEnd > trimStart;
            const effectiveEnd = trimEnd > trimStart ? trimEnd : clipInfo.duration;
            const rawClipDur = Math.max(0.05, (effectiveEnd > 0 ? effectiveEnd : 10) - trimStart);
            const effectiveDur = rawClipDur / speed;
            totalExpectedDuration += effectiveDur;

            // Video stream normalization for segment i
            const vSteps: string[] = [];
            if (hasTrim) {
              if (trimEnd > trimStart) {
                vSteps.push(`trim=start=${trimStart}:end=${trimEnd}`);
              } else {
                vSteps.push(`trim=start=${trimStart}`);
              }
            }
            vSteps.push('setpts=PTS-STARTPTS');
            if (Math.abs(speed - 1.0) > 0.01) {
              vSteps.push(`setpts=PTS/${speed.toFixed(4)}`);
            }
            if (flipH) vSteps.push('hflip');
            if (rotation === 90) vSteps.push('transpose=1');
            else if (rotation === 180) vSteps.push('hflip,vflip');
            else if (rotation === 270) vSteps.push('transpose=2');
            if (brightness !== 100 || contrast !== 100 || saturation !== 100) {
              const b = ((brightness - 100) / 100).toFixed(2);
              const c = (contrast / 100).toFixed(2);
              const s = (saturation / 100).toFixed(2);
              vSteps.push(`eq=brightness=${b}:contrast=${c}:saturation=${s}`);
            }
            vSteps.push(
              `fps=${targetFps}`,
              `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`,
              `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2`,
              'setsar=1',
              'format=yuv420p'
            );
            complexFilters.push(`[${i}:v]${vSteps.join(',')}[v${i}]`);

            // Audio stream normalization for segment i
            if (clipInfo.hasAudio) {
              const aSteps: string[] = [];
              if (hasTrim) {
                if (trimEnd > trimStart) {
                  aSteps.push(`atrim=start=${trimStart}:end=${trimEnd}`);
                } else {
                  aSteps.push(`atrim=start=${trimStart}`);
                }
              }
              aSteps.push('asetpts=PTS-STARTPTS');
              if (Math.abs(speed - 1.0) > 0.01) {
                aSteps.push(...buildAtempoFilters(speed));
              }
              if (volume !== 100) {
                aSteps.push(`volume=${(volume / 100).toFixed(2)}`);
              }
              aSteps.push('aresample=48000:async=1', 'aformat=sample_fmts=fltp:channel_layouts=stereo');
              complexFilters.push(`[${i}:a]${aSteps.join(',')}[a${i}]`);
            } else {
              complexFilters.push(
                `anullsrc=channel_layout=stereo:sample_rate=48000:d=${effectiveDur.toFixed(3)}[a${i}]`
              );
            }

            concatInputs.push(`[v${i}][a${i}]`);
          }

          complexFilters.push(`${concatInputs.join('')}concat=n=${tempFiles.length}:v=1:a=1[outv][outa]`);

          command
            .complexFilter(complexFilters)
            .outputOptions([
              '-map', '[outv]',
              '-map', '[outa]',
              '-c:v', 'libx264',
              '-preset', 'ultrafast',
              '-crf', '23',
              '-threads', '0',
              '-c:a', 'aac',
              '-ar', '48000',
              '-b:a', '192k',
              '-movflags', '+faststart',
            ]);
        }

        command
          .on('progress', (progress) => {
            let percent = 0;
            if (totalExpectedDuration > 0 && progress?.timemark) {
              const sec = parseTimemarkSeconds(progress.timemark);
              percent = Math.min(99, Math.max(0, Math.round((sec / totalExpectedDuration) * 100)));
            } else if (progress && typeof progress.percent === 'number') {
              percent = Math.min(99, Math.max(0, Math.round(progress.percent)));
            }
            safeEnqueue({ type: 'progress', percent });
          })
          .on('error', (err: any, _stdout: any, stderr: any) => {
            cleanupParts();
            console.error('FFmpeg Merge Error:', err, stderr);
            safeEnqueue({ type: 'error', message: err.message });
            safeClose();
          })
          .on('end', () => {
            cleanupParts();
            safeEnqueue({ type: 'done', url: outputUrl });
            safeClose();
          })
          .save(outputPath);
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });
  } catch (error: any) {
    console.error('Merge API Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
