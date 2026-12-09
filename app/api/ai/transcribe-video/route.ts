import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { writeFile, mkdir, readFile } from 'fs/promises';
import { join } from 'path';
import fs from 'fs';
import ffmpeg from 'fluent-ffmpeg';
import ffmpegStatic from 'ffmpeg-static';

if (ffmpegStatic) {
  ffmpeg.setFfmpegPath(ffmpegStatic);
}

async function ensureDir(dir: string) {
  try {
    await mkdir(dir, { recursive: true });
  } catch (e) {
    // Ignore error if directory exists
  }
}

export async function POST(req: NextRequest) {
  let videoPath = '';
  let audioToUploadPath = '';

  try {
    const formData = await req.formData();
    const file = formData.get('video') as File;
    const voice = (formData.get('voice') as string) || 'Khmer - Piseth';

    const gladiaApiKey = (formData.get('gladiaApiKey') as string) || process.env.GLADIA_API_KEY || '';
    const cleanGladiaKey = gladiaApiKey.trim().replace(/^["']|["']$/g, '');
    
    if (!cleanGladiaKey) {
      return NextResponse.json({ success: false, error: 'Gladia API Key is required. Please set it in Settings.' }, { status: 400 });
    }

    const videoUrl = formData.get('videoUrl') as string;

    if (!file && !videoUrl) {
      return NextResponse.json({ error: 'No video provided' }, { status: 400 });
    }

    let audioUrl = videoUrl;
    const { generateHash, getCachedData, setCachedData } = await import('@/lib/cache');
    let fileHash = '';

    const uploadDir = join(process.cwd(), 'public', 'uploads');
    const tempDir = join(process.cwd(), 'tmp');
    await ensureDir(uploadDir);
    await ensureDir(tempDir);

    const sessionId = crypto.randomUUID();

    if (videoUrl) {
      // Use the URL as the cache key hash
      fileHash = crypto.createHash('md5').update(videoUrl).digest('hex');
    } else {
      const ext = file.name.split('.').pop() || 'mp4';
      videoPath = join(uploadDir, `${sessionId}-video.${ext}`);
      
      const buffer = Buffer.from(await file.arrayBuffer());
      await writeFile(videoPath, buffer);

      fileHash = generateHash(buffer);
    }

    const cachedSubtitles = await getCachedData(fileHash);

    if (cachedSubtitles) {
      // Cleanup temp file since we don't need it
      if (videoPath) {
        try { fs.unlinkSync(videoPath); } catch (e) {}
      }
      // Update the voice field just in case they selected a different voice this time
      const updatedSubtitles = (cachedSubtitles as any[]).map(s => ({...s, voice}));
      return NextResponse.json({ success: true, subtitles: updatedSubtitles, cached: true });
    }

    if (!audioUrl && file) {
      // Extract lightweight mono MP3 audio to reduce upload size by 98% (avoiding upload timeouts & 413 limits)
      const extractedAudioPath = join(tempDir, `${sessionId}-audio.mp3`);
      try {
        await new Promise<void>((resolve, reject) => {
          ffmpeg(videoPath)
            .noVideo()
            .audioCodec('libmp3lame')
            .audioBitrate('64k')
            .audioChannels(1)
            .audioFrequency(16000)
            .save(extractedAudioPath)
            .on('end', () => resolve())
            .on('error', (err) => reject(err));
        });
        audioToUploadPath = extractedAudioPath;
      } catch (err) {
        console.warn('FFmpeg audio extract failed, falling back to original video file:', err);
        audioToUploadPath = videoPath;
      }

      const audioBuffer = await readFile(audioToUploadPath);
      const isMp3 = audioToUploadPath.endsWith('.mp3');

      // 1. Upload the lightweight audio file to Gladia
      const uploadFormData = new FormData();
      uploadFormData.append('audio', new Blob([audioBuffer], { type: isMp3 ? 'audio/mpeg' : 'video/mp4' }), isMp3 ? 'audio.mp3' : file.name);

      const uploadRes = await fetch('https://api.gladia.io/v2/upload', {
        method: 'POST',
        headers: {
          'x-gladia-key': cleanGladiaKey
        },
        body: uploadFormData
      });

      if (!uploadRes.ok) {
        const errText = await uploadRes.text();
        console.error('Gladia upload error:', uploadRes.status, errText);
        throw new Error(`Failed to upload file to Gladia (HTTP ${uploadRes.status}): ${errText || uploadRes.statusText}`);
      }
      const uploadData = await uploadRes.json();
      audioUrl = uploadData.audio_url;

      // Clean up extracted temp audio file
      if (audioToUploadPath && audioToUploadPath !== videoPath) {
        try { fs.unlinkSync(audioToUploadPath); } catch (e) {}
      }
    }

    // 2. Request transcription via Gladia v2 pre-recorded
    const transcribeRes = await fetch('https://api.gladia.io/v2/pre-recorded', {
      method: 'POST',
      headers: {
        'x-gladia-key': cleanGladiaKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        audio_url: audioUrl,
        diarization: false
      })
    });

    if (!transcribeRes.ok) {
      const err = await transcribeRes.text();
      throw new Error(`Failed to start Gladia transcription (HTTP ${transcribeRes.status}): ${err}`);
    }
    const transcribeData = await transcribeRes.json();
    let resultUrl = transcribeData.result_url;

    // 3. Poll for result
    let transcriptionResult = null;
    while (true) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      const pollRes = await fetch(resultUrl, {
        headers: { 'x-gladia-key': cleanGladiaKey }
      });
      const pollData = await pollRes.json();
      if (pollData.status === 'done') {
        transcriptionResult = pollData.result;
        break;
      } else if (pollData.status === 'error') {
        throw new Error('Gladia transcription failed: ' + JSON.stringify(pollData.error || 'Unknown error'));
      }
    }

    // Cleanup temp file
    try {
      if (videoPath && fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
    } catch (e) {
      console.error('Error cleaning up file', e);
    }

    const segments = transcriptionResult.transcription?.utterances || transcriptionResult.transcription?.segments || [];

    // Format response to match our SubtitleEditor state
    const subtitles = segments.map((segment: any) => ({
      id: crypto.randomUUID().substring(0, 8),
      start: segment.start,
      end: segment.end,
      text: segment.text,
      voice: voice
    }));

    await setCachedData(fileHash, subtitles);

    return NextResponse.json({ success: true, subtitles });

  } catch (error: any) {
    // Cleanup on error
    try {
      if (videoPath && fs.existsSync(videoPath)) fs.unlinkSync(videoPath);
      if (audioToUploadPath && audioToUploadPath !== videoPath && fs.existsSync(audioToUploadPath)) fs.unlinkSync(audioToUploadPath);
    } catch (e) {}

    console.error('Gladia Transcribe API Error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
