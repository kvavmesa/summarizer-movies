import { readdir, stat, unlink } from 'fs/promises';
import { join, resolve } from 'path';

export type CleanupOptions = {
  /** Retention window for `*-tts.mp3` cached audio files (default: 168h / 7 days). */
  ttsMaxAgeHours?: number;
  /** Minimum interval in ms between cleanup passes for the same directory (default: 5 min). */
  cooldownMs?: number;
};

const activeCleanups = new Map<string, Promise<void>>();
const lastCleanupAt = new Map<string, number>();

/**
 * Asynchronously deletes files in a directory older than `maxAgeHours`, serialized per
 * directory to prevent concurrent unlink/stat race conditions (`ENOENT`/`EPERM`) on Windows.
 */
export async function cleanupOldFiles(
  dirPath: string,
  maxAgeHours: number = 24,
  options: CleanupOptions = {}
): Promise<void> {
  const key = resolve(dirPath);
  const existing = activeCleanups.get(key);
  if (existing) {
    return existing;
  }

  const cooldownMs = options.cooldownMs ?? 5 * 60 * 1000;
  const lastRun = lastCleanupAt.get(key) ?? 0;
  if (Date.now() - lastRun < cooldownMs) {
    return;
  }

  const task = (async () => {
    try {
      const files = await readdir(key);
      const now = Date.now();
      const defaultMaxAgeMs = maxAgeHours * 60 * 60 * 1000;
      const ttsMaxAgeMs = (options.ttsMaxAgeHours ?? Math.max(maxAgeHours, 168)) * 60 * 60 * 1000;

      for (const file of files) {
        if (file.startsWith('.')) continue;

        const filePath = join(key, file);
        const fileMaxAgeMs = (file.endsWith('-tts.mp3') || file.endsWith('-novocals.mp3')) ? ttsMaxAgeMs : defaultMaxAgeMs;

        try {
          const stats = await stat(filePath);
          if (stats.isFile() && now - stats.mtimeMs > fileMaxAgeMs) {
            await unlink(filePath);
            console.log(`Cleaned up old file: ${filePath}`);
          }
        } catch (err: any) {
          // ENOENT: already deleted; EPERM/EBUSY: currently open by FFmpeg or browser on Windows
          if (err?.code === 'ENOENT' || err?.code === 'EPERM' || err?.code === 'EBUSY') {
            continue;
          }
          console.warn(`Cleanup skipped ${filePath}: ${err?.message || err}`);
        }
      }

      lastCleanupAt.set(key, Date.now());
    } catch (err: any) {
      if (err?.code !== 'ENOENT') {
        console.error(`Error reading directory for cleanup ${key}:`, err);
      }
    } finally {
      activeCleanups.delete(key);
    }
  })();

  activeCleanups.set(key, task);
  return task;
}
