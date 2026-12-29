# MesaIT Studio — AI Video Summarizer & Khmer Dubbing Architecture

ឯកសារនេះបង្ហាញពីភាសាកូដ បច្ចេកវិទ្យា (Tech Stack) រចនាសម្ព័ន្ធ API និងប្រព័ន្ធ AI ដែលប្រើនៅក្នុងគម្រោង `ai-video-summarizer`។

---

## 1. Frontend & Desktop App (UI / Studio)

| បច្ចេកវិទ្យា | កំណែ | មុខងារ |
| :--- | :--- | :--- |
| **Next.js (App Router)** | `16.3.2` | Framework ចម្បងសម្រាប់ UI និង Backend API Routes |
| **React** | `19.2.8` | UI Components និង State Management (`VideoEditorContext.tsx`) |
| **TypeScript** | `^5` | Type safety ទាំង Frontend និង API Routes |
| **Tailwind CSS** | `^4` (`@tailwindcss/postcss`) | Styling UI ទូទាំងកម្មវិធី (`app/globals.css`) |
| **Lucide React** | `^1.33.0` | Icons |
| **Framer Motion** | `^13.1.1` | Animations & Transitions |
| **Electron + electron-builder** | `^44.0.0` / `^26.15.3` | Build ជាកម្មវិធី Desktop Windows (`.exe` NSIS) តាម `main.js` |

### Browser Web APIs ដែលប្រើក្នុង Studio
- **HTML5 `<video>` & `<audio>` + `requestAnimationFrame`**: Frame-level sync រវាងវីដេអូ សំឡេងខ្មែរ (TTS) និង SFX ដើម (`components/video-editor/VideoPlayer.tsx`)។
- **File System Access API (`showDirectoryPicker`)**: រក្សាទុកវីដេអូ Export ចូលថតគោលដៅផ្ទាល់ និង fallback ទៅ Browser `<a download>` (`components/video-editor/MediaLibrary.tsx`)។

---

## 2. Backend, Database & Storage

- **Node.js (Next.js API Routes)**: `app/api/...`
- **PostgreSQL + Prisma (`^6.19.3`)**: គ្រប់គ្រង Users, Accounts, Sessions និង Credits (`prisma/schema.prisma`)។
- **NextAuth (`^4.24.15`) + `bcryptjs`**: Authentication (`app/api/auth/[...nextauth]/route.ts`)។
- **AWS SDK S3 (`@aws-sdk/client-s3`, `s3-request-presigner`)**: Presigned upload (`app/api/upload/presign/route.ts`)។
- **Local Disk Cache & Auto-Cleanup (`lib/cleanup.ts`, `lib/cache.ts`)**:
  - `tmp/cache/`: រក្សាទុកលទ្ធផល Transcribe និង Translate។
  - `public/uploads/`: រក្សាទុកឯកសារបញ្ចូល, merged clips, `*-tts.mp3`, និង `*-novocals.mp3` (រក្សាទុក 168 ម៉ោង)។
  - `public/exports/`: រក្សាទុកវីដេអូ MP4 ដែលបាន Export។

---

## 3. ប្រព័ន្ធ AI (AI Services & Local ML)

| មុខងារ | សេវាកម្ម / Model | ទីតាំងកូដ |
| :--- | :--- | :--- |
| **ដកស្រង់អត្ថបទពីវីដេអូ (Transcribe)** | **Gladia API**, `youtube-transcript` | `app/api/ai/transcribe-video/route.ts`, `app/api/ai/transcribe/route.ts` |
| **បកប្រែទៅជាខ្មែរ (Translate + Lip-Sync)** | **Google Gemini AI** (`gemini-3.5-flash-lite`, `3.1-flash-lite`, `3.5-flash`, `3.6-flash`, `3.7-flash`, `3.8-flash`, `gemini-flash-latest`) + **OpenAI `gpt-4o-mini` Fallback** | `lib/gemini.ts`, `app/api/ai/translate/route.ts` |
| **សំឡេងនិយាយខ្មែរ (TTS)** | **Microsoft Edge TTS** (`node-edge-tts`: `km-KH-PisethNeural`, `km-KH-SreymomNeural`) & **ElevenLabs** (Cloned Voices) | `app/api/ai/tts/route.ts` |
| **ដកសំឡេងមនុស្សដើម រក្សា SFX/ភ្លេង** | **Python 3.14 + PyTorch (`2.13.0+cpu`) + Demucs (`4.1.0` `htdemucs`)** (Offline Local, Streaming NDJSON Progress) | `scripts/separate_vocals.py`, `app/api/audio/separate/route.ts` |
| **AI ជំនួយផ្សេងទៀត** | AI B-Roll, AI Highlight, Summarize | `app/api/ai/broll/route.ts`, `app/api/ai/highlight/route.ts`, `app/api/summarize/route.ts` |

---

## 4. ប្រព័ន្ធកាត់តវីដេអូ និងលាយសំឡេង (Media & Export Engine)

- **FFmpeg (`fluent-ffmpeg` + `ffmpeg-static`)**:
  - **Video Merge (`app/api/video/merge-videos/route.ts`)**: Stream copy លឿន (`-c copy`) ពេល stream ដូចគ្នា ឬ normalized `concat` filter (`fps`, `scale`, `pad`, `aresample=48000`) ពេលខុស FPS ឬមាន Trim/Edit។
  - **Video Export (`app/api/export/route.ts`)**:
    - Aspect Ratio (`original`, `16:9`, `9:16`, `1:1`), Blur/Color/Gradient Background, Brightness/Contrast/Saturation, Flip/Rotate/Speed/Trim, Watermark, និង Burn Subtitles (`SRT` / `ASS` Karaoke ជាមួយពុម្ពអក្សរ `Battambang`)។
    - **Node.js Raw PCM Mixer (`48kHz stereo s16le`)**: ដាក់សំឡេងខ្មែរ TTS តាមលំដាប់ (គ្មានសំឡេងជាន់គ្នាឬដាច់ពាក្យ, lip-sync `atempo 1.0x–1.32x`)។
    - **Studio Audio Mastering**: `silenceremove` + EQ (`highpass`, `bass`, `treble`) + `acompressor` + `loudnorm -16 LUFS` ក្នុង `tts/route.ts`, និង `sidechaincompress` auto-ducking + `alimiter` ពេលលាយ SFX ដើម / BG Music។

---

## 5. រចនាសម្ព័ន្ធថតឯកសារសំខាន់ៗ (Project Structure)

```text
ai-video-summarizer/
├── app/
│   ├── dashboard/          # ទំព័រ Dashboard
│   ├── studio/             # ទំព័រ Studio កាត់ត និងបញ្ចូលសំឡេងខ្មែរ
│   ├── api/
│   │   ├── ai/             # transcribe-video, translate, tts, broll, highlight
│   │   ├── audio/separate/ # AI Demucs vocal removal endpoint (NDJSON stream)
│   │   ├── auth/           # NextAuth authentication
│   │   ├── export/         # FFmpeg + PCM final video export (NDJSON stream)
│   │   ├── upload/presign/ # S3 upload presigner
│   │   └── video/          # merge, merge-videos
│   └── globals.css         # Tailwind CSS v4 (scoped @source)
├── components/video-editor/
│   ├── AudioFXPanel.tsx    # កំណត់សំឡេង, Sync Voice, Keep Original SFX, BG Music
│   ├── MediaLibrary.tsx    # Add/Edit/Merge/Export & File System saving
│   ├── SubtitleEditor.tsx  # Transcribe, Translate, Parallel 6x TTS, Auto-Fit, Paste
│   ├── VideoEditModal.tsx  # Trim, Color, Transform, Speed, Volume
│   └── VideoPlayer.tsx     # Preview player 60fps sync + live SFX ducking
├── lib/
│   ├── VideoEditorContext.tsx
│   ├── gemini.ts           # Multi-model failover & JSON parser
│   ├── cache.ts
│   └── cleanup.ts          # Serialized temp/upload cleanup
├── prisma/schema.prisma    # PostgreSQL schema
├── scripts/
│   └── separate_vocals.py  # Demucs htdemucs vocal-removal Python worker
└── main.js                 # Electron entry point
```

---

## 6. Environment Variables (ឈ្មោះ Key ដែលកម្មវិធីប្រើ)

* `DATABASE_URL` — PostgreSQL connection string
* `GEMINI_API_KEY` — Google Gemini API key (Translation / Highlight)
* `OPENAI_API_KEY` — OpenAI API key (Fallback Translation)
* `GLADIA_API_KEY` — Gladia Speech-to-Text API key
* `ELEVENLABS_API_KEY` — ElevenLabs Voice Cloning API key (Optional)
* `PEXELS_API_KEY` — Pexels B-Roll API key (Optional)
* `NEXTAUTH_SECRET` / `NEXTAUTH_URL` — Authentication

---

## 7. Scripts សម្រាប់ដំណើរការ

```powershell
# បើក Dev Server
npm run dev

# បើកជាមួយ Electron Desktop
npm run electron:dev

# Build Production & Installer
npm run build
npm run electron:build
```
