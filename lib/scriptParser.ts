export type ParsedPlainLine = {
  lineNum: number | null;
  text: string;
};

export type ParsedScriptCue = {
  start: number;
  end: number;
  text: string;
  voice?: string;
};

export type ParsedScriptResult =
  | { type: 'empty'; items: []; plainLines: [] }
  | { type: 'json' | 'srt'; items: ParsedScriptCue[]; plainLines: [] }
  | { type: 'plain'; items: []; plainLines: ParsedPlainLine[] };

export type PreviewSubtitleItem = {
  cueIndex: number; // 0-based target subtitle index
  start: number;
  end: number;
  text: string;
  voice?: string;
};

/**
 * Strip leading cue numbering (e.g. "1|...", "1. ...", "[1] ...", "1) ...")
 * and trailing backslashes ("...\") from a single plain script line.
 */
export function stripScriptLineFormatting(rawLine: string): ParsedPlainLine {
  let cleaned = rawLine.trim().replace(/\s*\\+\s*$/, '').trim();
  if (!cleaned) {
    return { lineNum: null, text: '' };
  }

  // 1. Pipe-separated cue numbering: "1|text", "1 | text", "[1]|text"
  const pipeMatch = cleaned.match(/^\[?(\d+)\]?\s*\|\s*(.*)$/);
  if (pipeMatch) {
    return {
      lineNum: parseInt(pipeMatch[1], 10),
      text: pipeMatch[2].replace(/\s*\\+\s*$/, '').trim(),
    };
  }

  // 2. Bracketed cue numbering: "[1] text" or "[1]text"
  const bracketMatch = cleaned.match(/^\[(\d+)\]\s*(.*)$/);
  if (bracketMatch) {
    return {
      lineNum: parseInt(bracketMatch[1], 10),
      text: bracketMatch[2].replace(/\s*\\+\s*$/, '').trim(),
    };
  }

  // 3. Standard list prefixes: "1. text", "1) text", "1: text", "1 - text"
  // Guard against breaking decimals ("3.5s") or clock times ("10:30").
  const listMatch = cleaned.match(/^(\d+)(?:[.):]\s*(?=[^\d\s]|$)|\s*-\s+)(.*)$/);
  if (listMatch) {
    return {
      lineNum: parseInt(listMatch[1], 10),
      text: listMatch[2].replace(/\s*\\+\s*$/, '').trim(),
    };
  }

  return { lineNum: null, text: cleaned };
}

/**
 * Parse pasted JSON, SRT/WebVTT, or plain/numbered script text.
 */
export function parseScriptInput(text: string, defaultVoice?: string): ParsedScriptResult {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) {
    return { type: 'empty', items: [], plainLines: [] };
  }

  // 1. JSON array
  try {
    const parsed = JSON.parse(clean);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const validJson: ParsedScriptCue[] = parsed
        .map((item: any) => ({
          start: typeof item.start === 'number' ? item.start : 0,
          end:
            typeof item.end === 'number'
              ? item.end
              : typeof item.start === 'number'
                ? item.start + 3
                : 3,
          text: String(item.text || item.subtitle || '').trim(),
          voice: item.voice || defaultVoice,
        }))
        .filter((i) => !!i.text);

      if (validJson.length > 0) {
        return { type: 'json', items: validJson, plainLines: [] };
      }
    }
  } catch {
    // Not valid JSON; continue to SRT/plain detection
  }

  // 2. SRT / WebVTT (supports comma or dot ms separator, optional hours)
  const srtRegex =
    /(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})[,\.](\d{1,3})\s*-->\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})[,\.](\d{1,3})/;
  if (srtRegex.test(clean)) {
    const blocks = clean.split(/\n\s*\n/).filter((b) => b.trim());
    const srtItems: ParsedScriptCue[] = [];

    for (const block of blocks) {
      const lines = block
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      let timeMatch: RegExpMatchArray | null = null;
      let timeLineIdx = -1;

      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(srtRegex);
        if (m) {
          timeMatch = m;
          timeLineIdx = i;
          break;
        }
      }

      if (timeMatch && timeLineIdx !== -1) {
        const toSec = (h: string | undefined, m: string, s: string, ms: string) => {
          const hours = parseInt(h || '0', 10) * 3600;
          const mins = parseInt(m, 10) * 60;
          const secs = parseInt(s, 10);
          const millis = parseInt(ms.padEnd(3, '0').slice(0, 3), 10) / 1000;
          return hours + mins + secs + millis;
        };

        const start = toSec(timeMatch[1], timeMatch[2], timeMatch[3], timeMatch[4]);
        const end = toSec(timeMatch[5], timeMatch[6], timeMatch[7], timeMatch[8]);
        const subText = lines.slice(timeLineIdx + 1).join(' ').trim();

        if (subText) {
          srtItems.push({ start, end, text: subText });
        }
      }
    }

    if (srtItems.length > 0) {
      return { type: 'srt', items: srtItems, plainLines: [] };
    }
  }

  // 3. Plain text / numbered script lines (e.g. "1|text\", "2. text")
  const rawLines = clean.split('\n');
  const plainLines: ParsedPlainLine[] = [];

  for (const rawLine of rawLines) {
    const parsedLine = stripScriptLineFormatting(rawLine);
    if (parsedLine.text) {
      plainLines.push(parsedLine);
    }
  }

  if (plainLines.length === 0) {
    return { type: 'empty', items: [], plainLines: [] };
  }

  return { type: 'plain', items: [], plainLines };
}

function shouldAlignByExplicitNumbers(lines: ParsedPlainLine[], existingCount: number): boolean {
  if (lines.length === 0 || existingCount === 0) return false;
  const numbered = lines.filter((l) => l.lineNum !== null);
  if (numbered.length < Math.ceil(lines.length * 0.8)) return false;

  const firstNum = numbered[0].lineNum!;
  const lastNum = numbered[numbered.length - 1].lineNum!;
  if (firstNum < 1 || firstNum > 5) return false;
  if (lastNum > existingCount + Math.max(20, lines.length)) return false;

  for (let i = 1; i < numbered.length; i++) {
    if (numbered[i].lineNum! <= numbered[i - 1].lineNum!) {
      return false;
    }
  }
  return true;
}

/**
 * Map parsed script entries into preview items aligned with existing cues or new timestamps.
 */
export function buildScriptPreview(
  parsed: ParsedScriptResult,
  existingSubtitles: Array<{ start: number; end: number }>,
  pasteMode: 'replace_text' | 'new_timestamps'
): PreviewSubtitleItem[] {
  if (parsed.type === 'empty') return [];

  if (parsed.type === 'srt' || parsed.type === 'json') {
    return parsed.items.map((item, idx) => ({
      cueIndex: idx,
      start: item.start,
      end: item.end,
      text: item.text,
      voice: item.voice,
    }));
  }

  const lines = parsed.plainLines;
  if (pasteMode === 'replace_text' && existingSubtitles.length > 0) {
    const alignByNumber = shouldAlignByExplicitNumbers(lines, existingSubtitles.length);
    let fallbackNextIdx = 0;
    let extraOffset = 0;
    const lastExistingEnd = existingSubtitles[existingSubtitles.length - 1]?.end || 0;

    return lines.map((line, idx) => {
      let targetIdx = idx;
      if (alignByNumber) {
        if (line.lineNum !== null) {
          targetIdx = Math.max(0, line.lineNum - 1);
          fallbackNextIdx = targetIdx + 1;
        } else {
          targetIdx = fallbackNextIdx++;
        }
      }

      if (targetIdx < existingSubtitles.length) {
        return {
          cueIndex: targetIdx,
          start: existingSubtitles[targetIdx].start,
          end: existingSubtitles[targetIdx].end,
          text: line.text,
        };
      }

      const start = Number((lastExistingEnd + extraOffset * 3.5).toFixed(2));
      const end = Number((lastExistingEnd + (extraOffset + 1) * 3.5).toFixed(2));
      extraOffset += 1;
      return {
        cueIndex: targetIdx,
        start,
        end,
        text: line.text,
      };
    });
  }

  // Generate sequential timestamps for new subtitles
  let cur = 0;
  return lines.map((line, idx) => {
    const wordUnits = Math.max(line.text.split(/\s+/).length, Math.ceil(line.text.length / 10));
    const dur = Math.max(2.5, Math.min(6.0, Number((wordUnits * 0.45).toFixed(2))));
    const start = Number(cur.toFixed(2));
    const end = Number((cur + dur).toFixed(2));
    cur = end + 0.3;
    return {
      cueIndex: idx,
      start,
      end,
      text: line.text,
    };
  });
}

