'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, ClipboardPaste, FileText, Check, List } from 'lucide-react';
import { Subtitle, useVideoEditor } from '@/lib/VideoEditorContext';
import {
  buildScriptPreview,
  parseScriptInput,
  PreviewSubtitleItem,
} from '@/lib/scriptParser';

type PasteScriptModalProps = {
  isOpen: boolean;
  onClose: () => void;
  initialText?: string;
};

function createSubtitleId(index: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().slice(0, 8);
  }
  return `sub-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

export default function PasteScriptModal({ isOpen, onClose, initialText = '' }: PasteScriptModalProps) {
  const { subtitles, setSubtitles, globalVoice } = useVideoEditor();

  const [mounted, setMounted] = useState(false);
  const [rawText, setRawText] = useState(initialText);
  const [pasteMode, setPasteMode] = useState<'replace_text' | 'new_timestamps'>('replace_text');
  const [previewItems, setPreviewItems] = useState<PreviewSubtitleItem[]>([]);
  const [detectedType, setDetectedType] = useState<'empty' | 'srt' | 'json' | 'plain'>('empty');

  useEffect(() => {
    setMounted(true);
  }, []);

  // Load new initialText or clipboard when modal opens
  useEffect(() => {
    if (!isOpen) return;

    if (initialText && initialText.trim()) {
      setRawText(initialText.trim());
      return;
    }

    if (!rawText && typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      navigator.clipboard
        .readText()
        .then((text) => {
          if (text && text.trim()) {
            setRawText(text.trim());
          }
        })
        .catch(() => {});
    }
  }, [isOpen, initialText]);

  // Close modal with Escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Re-compute preview whenever rawText, pasteMode, or subtitles change
  useEffect(() => {
    const parsed = parseScriptInput(rawText, globalVoice);
    setDetectedType(parsed.type);
    setPreviewItems(buildScriptPreview(parsed, subtitles, pasteMode));
  }, [rawText, pasteMode, subtitles, globalVoice]);

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setRawText(text);
    } catch {
      alert('Browser clipboard access blocked. Please press Ctrl+V inside the box.');
    }
  };

  const handleApply = () => {
    if (previewItems.length === 0) {
      alert('សូមបញ្ចូលអត្ថបទ Script ជាមុនសិន (Please enter script text first)');
      return;
    }

    if (detectedType === 'plain' && pasteMode === 'replace_text' && subtitles.length > 0) {
      let updatedCount = 0;
      let addedCount = 0;

      setSubtitles((prev) => {
        const next = [...prev];
        const extraSubs: Subtitle[] = [];

        for (const item of previewItems) {
          if (item.cueIndex < next.length) {
            const existing = next[item.cueIndex];
            const textChanged = existing.text !== item.text;
            next[item.cueIndex] = {
              ...existing,
              text: item.text,
              audioUrl: textChanged ? undefined : existing.audioUrl,
              audioDuration: textChanged ? undefined : existing.audioDuration,
            };
            updatedCount += 1;
          } else {
            extraSubs.push({
              id: createSubtitleId(item.cueIndex),
              start: item.start,
              end: item.end,
              text: item.text,
              voice: globalVoice,
            });
            addedCount += 1;
          }
        }

        return [...next, ...extraSubs];
      });

      const summary =
        addedCount > 0
          ? `បានកែប្រែ Script ក្នុង Subtitles ចំនួន ${updatedCount} និងបន្ថែមថ្មី ${addedCount} ជួរជោគជ័យ!`
          : `បានកែប្រែ Script ក្នុង Subtitles ចំនួន ${updatedCount} ជោគជ័យ!`;
      alert(summary);
    } else {
      const newSubs: Subtitle[] = previewItems.map((item, idx) => ({
        id: createSubtitleId(idx),
        start: item.start,
        end: item.end,
        text: item.text,
        voice: item.voice || globalVoice,
      }));
      setSubtitles(newSubs);
      alert(`បានបង្កើត Subtitles ថ្មីចំនួន ${newSubs.length} រួចរាល់!`);
    }

    onClose();
  };

  if (!isOpen || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/80 backdrop-blur-md p-4 sm:p-6 animate-in fade-in duration-200">
      <div className="bg-[#141417] border border-white/10 rounded-2xl w-full max-w-3xl max-h-[88vh] shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex justify-between items-center bg-white/5 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-[#00d2ff] to-[#3a7bd5] flex items-center justify-center text-white shadow-lg shadow-[#00d2ff]/20">
              <ClipboardPaste className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white flex items-center gap-2">
                បញ្ចូល Script / Subtitles (Paste Script)
              </h2>
              <p className="text-xs text-zinc-400">
                គាំទ្រ Script ធម្មតា, លេខជួរ (1|...\, 1. ...), SRT, WebVTT ឬ JSON
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-white p-2 hover:bg-white/10 rounded-lg transition-colors"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 flex flex-col gap-4 min-h-0 custom-scrollbar">
          {/* Text Area Card */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-zinc-300 uppercase tracking-wide flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-[#00d2ff]" /> Script Content
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePasteClipboard}
                  className="px-2.5 py-1 text-xs bg-white/5 hover:bg-white/10 text-[#00d2ff] border border-[#00d2ff]/30 rounded-lg flex items-center gap-1 transition-colors"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" /> Paste from Clipboard
                </button>
                {rawText && (
                  <button
                    type="button"
                    onClick={() => setRawText('')}
                    className="px-2 py-1 text-xs text-zinc-400 hover:text-red-400 transition-colors"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder={`សូម Paste (Ctrl+V) អត្ថបទ Script របស់អ្នកនៅទីនេះ...\n\nឧទាហរណ៍៖\n1. អត្ថបទ Script ធម្មតា ឬលេខជួរ (1|អត្ថបទ\\)\n1|សួស្តីអ្នកទាំងអស់គ្នា\\\n2|ថ្ងៃនេះខ្ញុំសូមលើកយក...\\\n\n2. ឬ SRT / VTT ជាមួយម៉ោង\n00:00:01,000 --> 00:00:04,000\nសួស្តីអ្នកទាំងអស់គ្នា`}
              rows={6}
              className="w-full min-h-[130px] max-h-[260px] bg-black/50 border border-white/10 rounded-xl p-3.5 text-white text-sm outline-none focus:border-[#00d2ff] focus:ring-1 focus:ring-[#00d2ff] transition-all resize-y custom-scrollbar font-sans leading-relaxed"
            />

            {/* Status detection pill */}
            <div className="flex items-center justify-between text-xs px-1">
              <span className="text-zinc-500">ចំនួនអក្សរ៖ {rawText.length}</span>
              {detectedType !== 'empty' && (
                <span className="text-[#00d2ff] bg-[#00d2ff]/10 px-2.5 py-0.5 rounded-full border border-[#00d2ff]/20 font-medium">
                  {detectedType === 'srt' && `SRT Format (${previewItems.length} cues)`}
                  {detectedType === 'json' && `JSON Format (${previewItems.length} items)`}
                  {detectedType === 'plain' && `Plain Text Script (${previewItems.length} lines)`}
                </span>
              )}
            </div>
          </div>

          {/* Option Mode Selection */}
          {detectedType === 'plain' && subtitles.length > 0 && (
            <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5 animate-in fade-in duration-150">
              <span className="text-xs font-semibold text-zinc-300 uppercase tracking-wide">
                ជ្រើសរើសរបៀបបញ្ចូល Script (Select Paste Mode):
              </span>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setPasteMode('replace_text')}
                  className={`p-3 rounded-xl border text-left flex flex-col gap-1 transition-all ${
                    pasteMode === 'replace_text'
                      ? 'bg-[#00d2ff]/15 border-[#00d2ff] text-white shadow-[0_0_12px_rgba(0,210,255,0.2)]'
                      : 'bg-black/40 border-white/10 text-zinc-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-2 font-medium text-xs">
                    <Check
                      className={`w-3.5 h-3.5 ${pasteMode === 'replace_text' ? 'text-[#00d2ff]' : 'opacity-0'}`}
                    />
                    <span className="text-white font-semibold">ផ្លាស់ប្តូរតែអក្សរ (រក្សាម៉ោងចាស់)</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 pl-5">
                    យក Script ថ្មីទៅដាក់ក្នុង Subtitles ចាស់ដែលមានស្រាប់ ({subtitles.length} cues) ដោយមិនបាត់បង់ម៉ោងនិយាយដើមឡើយ។
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPasteMode('new_timestamps')}
                  className={`p-3 rounded-xl border text-left flex flex-col gap-1 transition-all ${
                    pasteMode === 'new_timestamps'
                      ? 'bg-[#00d2ff]/15 border-[#00d2ff] text-white shadow-[0_0_12px_rgba(0,210,255,0.2)]'
                      : 'bg-black/40 border-white/10 text-zinc-400 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <div className="flex items-center gap-2 font-medium text-xs">
                    <Check
                      className={`w-3.5 h-3.5 ${pasteMode === 'new_timestamps' ? 'text-[#00d2ff]' : 'opacity-0'}`}
                    />
                    <span className="text-white font-semibold">បង្កើត Subtitle ថ្មីទាំងអស់</span>
                  </div>
                  <p className="text-[11px] text-zinc-400 pl-5">
                    លុបចោល Subtitles ចាស់ ហើយរៀបចំម៉ោងថ្មីតាមលំដាប់លំដោយរៀងរាល់ 3s - 5s ក្នុងមួយជួរ។
                  </p>
                </button>
              </div>
            </div>
          )}

          {/* Live Preview Section */}
          {previewItems.length > 0 && (
            <div className="bg-black/40 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2">
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-semibold uppercase tracking-wide text-zinc-300 flex items-center gap-1.5">
                  <List className="w-3.5 h-3.5 text-[#00d2ff]" /> មើលគំរូមុនបញ្ចូល (Preview -{' '}
                  {previewItems.length} ជួរ)
                </span>
                <span>បង្ហាញ 5 ជួរដំបូង</span>
              </div>

              <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                {previewItems.slice(0, 5).map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-3 bg-white/5 p-2 rounded-lg border border-white/5 text-xs text-white/90"
                  >
                    <span className="font-mono text-[#00d2ff] bg-[#00d2ff]/10 px-1.5 py-0.5 rounded text-[10px] shrink-0">
                      #{item.cueIndex + 1}
                    </span>
                    <span className="font-mono text-zinc-400 text-[11px] shrink-0">
                      [{item.start.toFixed(1)}s - {item.end.toFixed(1)}s]
                    </span>
                    <span className="truncate flex-1" title={item.text}>
                      {item.text}
                    </span>
                  </div>
                ))}
                {previewItems.length > 5 && (
                  <div className="text-center text-[11px] text-zinc-500 py-1">
                    ... និង {previewItems.length - 5} ជួរបន្ថែមទៀត
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/10 bg-black/40 flex justify-end gap-3 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl text-xs font-medium text-white hover:bg-white/10 transition-colors"
          >
            Cancel (បោះបង់)
          </button>

          <button
            type="button"
            onClick={handleApply}
            disabled={previewItems.length === 0}
            className="px-6 py-2.5 rounded-xl text-xs font-semibold text-black bg-gradient-to-r from-[#00d2ff] to-[#3a7bd5] hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none transition-all shadow-[0_0_15px_rgba(0,210,255,0.4)] flex items-center gap-1.5"
          >
            <Check className="w-4 h-4" />
            Apply Script (បញ្ចូល Script)
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
