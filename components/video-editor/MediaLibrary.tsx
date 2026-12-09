'use client';

import { useRef, useState } from 'react';
import { Rocket, Film, Play, Upload, Trash2, Scissors, Copy, SlidersHorizontal, Palette } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useVideoEditor, VideoFile } from '@/lib/VideoEditorContext';
import VideoEditModal from './VideoEditModal';

export default function MediaLibrary() {
  const { 
    videos, 
    activeVideoId, 
    setActiveVideoId, 
    selectedVideoIds, 
    toggleVideoSelection, 
    clearVideoSelection,
    addVideo,
    removeVideos,
    duplicateVideo,
    subtitles,
    subtitleStyle,
    exportMode,
    setExportMode,
    syncVoice,
    exportDirHandle,
    setExportDirHandle,
    durations,
    burnSubtitles,
    setBurnSubtitles,
    burnLogoWatermark,
    setBurnLogoWatermark,
    coverWatermark,
    speechRate,
    aspectRatio,
    setAspectRatio,
    bgMusic,
    bgMusicVolume,
    animatedSubtitles,
    bRolls,
    customWatermark,
    videoBackground,
    setVideoBackground,
    videoFitMode,
    setVideoFitMode,
    videoPadding,
    setVideoPadding
  } = useVideoEditor();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [editVideoId, setEditVideoId] = useState<string | null>(null);
  const [editModalTab, setEditModalTab] = useState<'trim' | 'color' | 'transform' | 'audio'>('trim');

  const handleAddVideosClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files) {
      Array.from(files).forEach((file) => {
        const url = URL.createObjectURL(file);
        addVideo({
          id: Math.random().toString(36).substring(7),
          name: file.name,
          url: url,
          file: file,
        });
      });
    }
  };

  const toggleSelection = (id: string, e: React.MouseEvent) => {
    if (e.detail === 2) {
      setActiveVideoId(id);
      return;
    }
    toggleVideoSelection(id);
  };

  const handleRemoveSelected = () => {
    removeVideos(selectedVideoIds);
    clearVideoSelection();
  };

  const handleExport = async () => {
    const playlistIds = selectedVideoIds.length > 0 ? selectedVideoIds : (activeVideoId ? [activeVideoId] : []);
    const playlist = playlistIds.map(id => videos.find(v => v.id === id)).filter(Boolean) as typeof videos;
    
    if (playlist.length === 0) {
      alert("Please select a video to export.");
      return;
    }

    let activeDirHandle = exportDirHandle;
    try {
      if ('showDirectoryPicker' in window) {
        if (!activeDirHandle) {
          activeDirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
          setExportDirHandle(activeDirHandle);
        } else {
          const permission = await activeDirHandle.queryPermission({ mode: 'readwrite' });
          if (permission !== 'granted') {
            const request = await activeDirHandle.requestPermission({ mode: 'readwrite' });
            if (request !== 'granted') {
              activeDirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite' });
              setExportDirHandle(activeDirHandle);
            }
          }
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError') return; // User cancelled
      console.warn("Directory picker failed, will fallback to auto-download", err);
      setExportDirHandle(null);
      activeDirHandle = null;
    }

    setIsExporting(true);
    setExportProgress(0);

    const getTimestamp = () => {
      const d = new Date();
      return `${d.getFullYear()}${(d.getMonth()+1).toString().padStart(2,'0')}${d.getDate().toString().padStart(2,'0')}_${d.getHours().toString().padStart(2,'0')}${d.getMinutes().toString().padStart(2,'0')}${d.getSeconds().toString().padStart(2,'0')}`;
    };

    const saveFile = async (fileUrl: string, name: string) => {
      const timestamp = getTimestamp();
      const cleanName = name.replace(/\.mp4$/i, '');
      const finalFileName = `exported_${cleanName}_${timestamp}.mp4`;
      
      try {
        if (activeDirHandle) {
          const res = await fetch(fileUrl);
          const blob = await res.blob();
          const fileHandle = await activeDirHandle.getFileHandle(finalFileName, { create: true });
          const writable = await fileHandle.createWritable();
          await writable.write(blob);
          await writable.close();
          return true;
        }
      } catch (e) {
        console.error("Failed to write to directory", e);
      }
      const a = document.createElement('a');
      a.href = fileUrl;
      a.download = finalFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return true;
    };
    
    try {
      if (exportMode === 'separate' && playlist.length > 1) {
        // Batch export one by one
        let accumulatedDuration = 0;
        for (let i = 0; i < playlist.length; i++) {
          const video = playlist[i];
          if (!video.file) continue;
          
          const vDur = durations[video.id] || 0;
          const videoStartTime = accumulatedDuration;
          const videoEndTime = vDur > 0 ? videoStartTime + vDur : Number.MAX_SAFE_INTEGER;
          
          // Slice and shift subtitles for this specific video
          const localSubtitles = subtitles
            .filter(sub => sub.start >= videoStartTime && sub.start < videoEndTime)
            .map(sub => ({
              ...sub,
              start: Math.max(0, sub.start - videoStartTime),
              end: Math.max(0, sub.end - videoStartTime)
            }));
            
          accumulatedDuration += vDur;

          const formData = new FormData();
          formData.append('video', video.file);
          formData.append('trimStart', (video.trimStart || 0).toString());
          formData.append('trimEnd', (video.trimEnd || 0).toString());
          formData.append('subtitles', JSON.stringify(localSubtitles));
          formData.append('subtitleStyle', JSON.stringify(subtitleStyle));
          formData.append('burnSubtitles', burnSubtitles.toString());
          formData.append('burnLogoWatermark', burnLogoWatermark.toString());
          formData.append('syncVoice', syncVoice.toString());
          formData.append('speechRate', speechRate.toString());
          formData.append('aspectRatio', aspectRatio);
          formData.append('videoBgType', videoBackground.type);
          formData.append('videoBgColor', videoBackground.color);
          formData.append('videoBgGradient', videoBackground.gradient);
          formData.append('videoBgBlur', videoBackground.blurAmount.toString());
          formData.append('videoFitMode', videoFitMode);
          formData.append('videoPadding', videoPadding.toString());
          formData.append('videoBrightness', (video.brightness ?? 100).toString());
          formData.append('videoContrast', (video.contrast ?? 100).toString());
          formData.append('videoSaturation', (video.saturation ?? 100).toString());
          formData.append('videoFlipH', video.flipHorizontal ? 'true' : 'false');
          formData.append('videoRotation', (video.rotation ?? 0).toString());
          formData.append('videoSpeed', (video.speed ?? 1.0).toString());
          formData.append('videoVolume', (video.volume ?? 100).toString());
          if (coverWatermark?.enabled) {
            formData.append('coverWatermark', JSON.stringify(coverWatermark));
          }
          if (customWatermark) {
            formData.append('customWatermarkFile', customWatermark);
          }
          
          const response = await fetch('/api/export', { method: 'POST', body: formData });
          if (!response.ok) throw new Error(`Export failed for ${video.name}`);
          if (!response.body) throw new Error("No response body");

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let done = false;
          let finalUrl = '';

          while (!done) {
            const { value, done: readerDone } = await reader.read();
            done = readerDone;
            if (value) {
              const chunk = decoder.decode(value, { stream: true });
              const lines = chunk.split('\n').filter(Boolean);
              for (const line of lines) {
                try {
                  const data = JSON.parse(line);
                  if (data.type === 'progress') setExportProgress(data.percent);
                  else if (data.type === 'done') finalUrl = data.url;
                  else if (data.type === 'error') {
                    throw new Error(data.message);
                  }
                } catch (e: any) {
                  // Only rethrow if it's the explicit FFmpeg error we just created
                  if (e.message && e.message !== "Unexpected end of JSON input" && !e.message.includes("JSON")) {
                    throw e;
                  }
                }
              }
            }
          }

          if (!finalUrl) throw new Error("Export failed to return a URL");
          await saveFile(finalUrl, video.name);
        }
        alert("Batch export completed!");
      } else {
        // Single file or Merge mode
        let targetVideoBlob: Blob;
        let exportName = playlist[0].name;

        if (playlist.length > 1) {
          // Merge first
          exportName = "merged_video.mp4";
          const mergeFormData = new FormData();
          for (const video of playlist) {
            if (video.file) {
              mergeFormData.append('videos', video.file, video.name);
              mergeFormData.append('trims', JSON.stringify({ start: video.trimStart, end: video.trimEnd }));
            }
          }
          const mergeRes = await fetch('/api/video/merge-videos', { method: 'POST', body: mergeFormData });
          
          if (!mergeRes.body) throw new Error("No response body from merge");
          const mergeReader = mergeRes.body.getReader();
          const mergeDecoder = new TextDecoder();
          let mergeDone = false;
          let finalMergeUrl = '';

          while (!mergeDone) {
            const { value, done: readerDone } = await mergeReader.read();
            mergeDone = readerDone;
            if (value) {
              const chunk = mergeDecoder.decode(value, { stream: true });
              const lines = chunk.split('\n').filter(Boolean);
              for (const line of lines) {
                try {
                  const data = JSON.parse(line);
                  if (data.type === 'progress') {
                    // Map 0-100% of merge to 0-50% overall
                    setExportProgress(data.percent / 2);
                  }
                  else if (data.type === 'done') finalMergeUrl = data.url;
                  else if (data.type === 'error') throw new Error(data.message);
                } catch (e: any) {
                  if (e.message && e.message !== "Unexpected end of JSON input" && !e.message.includes("JSON")) {
                    throw e;
                  }
                }
              }
            }
          }
          
          if (!finalMergeUrl) throw new Error("Merge failed to return a URL");

          const mergedVideoRes = await fetch(finalMergeUrl);
          targetVideoBlob = await mergedVideoRes.blob();
        } else {
          targetVideoBlob = playlist[0].file!;
        }

        const formData = new FormData();
        formData.append('video', targetVideoBlob, exportName);
        if (playlist.length === 1) {
          const video = playlist[0];
          formData.append('trimStart', (video.trimStart || 0).toString());
          formData.append('trimEnd', (video.trimEnd || 0).toString());
          formData.append('videoBrightness', (video.brightness ?? 100).toString());
          formData.append('videoContrast', (video.contrast ?? 100).toString());
          formData.append('videoSaturation', (video.saturation ?? 100).toString());
          formData.append('videoFlipH', video.flipHorizontal ? 'true' : 'false');
          formData.append('videoRotation', (video.rotation ?? 0).toString());
          formData.append('videoSpeed', (video.speed ?? 1.0).toString());
          formData.append('videoVolume', (video.volume ?? 100).toString());
        }
        formData.append('videoBgType', videoBackground.type);
        formData.append('videoBgColor', videoBackground.color);
        formData.append('videoBgGradient', videoBackground.gradient);
        formData.append('videoBgBlur', videoBackground.blurAmount.toString());
        formData.append('videoFitMode', videoFitMode);
        formData.append('videoPadding', videoPadding.toString());
        formData.append('subtitles', JSON.stringify(subtitles));
        formData.append('subtitleStyle', JSON.stringify(subtitleStyle));
        formData.append('burnSubtitles', burnSubtitles.toString());
        formData.append('burnLogoWatermark', burnLogoWatermark.toString());
        formData.append('syncVoice', syncVoice.toString());
        formData.append('speechRate', speechRate.toString());
        formData.append('aspectRatio', aspectRatio);
        formData.append('animatedSubtitles', animatedSubtitles.toString());
        if (bRolls.length > 0) {
          formData.append('bRolls', JSON.stringify(bRolls));
        }
        if (bgMusic) {
          formData.append('bgMusic', bgMusic);
          formData.append('bgMusicVolume', bgMusicVolume.toString());
        }
        if (coverWatermark?.enabled) {
          formData.append('coverWatermark', JSON.stringify(coverWatermark));
        }
        if (customWatermark) {
          formData.append('customWatermarkFile', customWatermark);
        }
        
        const response = await fetch('/api/export', { method: 'POST', body: formData });
        if (!response.ok) throw new Error('Export failed');
        if (!response.body) throw new Error("No response body");

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let done = false;
        let finalUrl = '';

        while (!done) {
          const { value, done: readerDone } = await reader.read();
          done = readerDone;
          if (value) {
            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n').filter(Boolean);
            for (const line of lines) {
              try {
                const data = JSON.parse(line);
                if (data.type === 'progress') {
                  if (playlist.length > 1) {
                    setExportProgress(50 + data.percent / 2);
                  } else {
                    setExportProgress(data.percent);
                  }
                }
                else if (data.type === 'done') finalUrl = data.url;
                else if (data.type === 'error') throw new Error(data.message);
              } catch (e: any) {
                // Only rethrow if it's the explicit FFmpeg error we just created
                if (e.message && e.message !== "Unexpected end of JSON input" && !e.message.includes("JSON")) {
                  throw e;
                }
              }
            }
          }
        }

        if (!finalUrl) throw new Error("Export failed to return a URL");
        await saveFile(finalUrl, exportName);
        alert("Video saved successfully!");
      }
    } catch (error: any) {
      console.error("Export Error:", error);
      alert(`Export Error: ${error.message}`);
    } finally {
      setIsExporting(false);
      setExportProgress(0);
    }
  };

  return (
    <div className="flex flex-col gap-2.5 bg-zinc-900/40 backdrop-blur-md rounded-2xl border border-white/5 p-3.5 h-full min-w-0 shadow-[0_8px_32px_rgba(0,0,0,0.4)] overflow-hidden">
      <div className="flex items-center justify-between shrink-0 mb-0.5">
        <h2 className="text-white/90 font-medium text-base flex items-center gap-2">
          <Film className="w-4 h-4 text-[#00d2ff]" /> Media Library
        </h2>
        {videos.length > 0 && (
          <span className="text-xs text-zinc-400 font-mono">
            {videos.length} clip{videos.length > 1 ? 's' : ''}
          </span>
        )}
      </div>
      
      {/* List Area: Guaranteed visible height for video thumbnails */}
      <div className="h-36 min-h-[140px] max-h-44 bg-black/40 rounded-xl border border-white/5 overflow-y-auto p-2 custom-scrollbar shrink-0">
        {videos.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-zinc-600 gap-2">
            <Film className="w-7 h-7 opacity-20" />
            <p className="text-xs">No videos added.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {videos.map(video => {
              const isSelected = selectedVideoIds.includes(video.id);
              
              return (
                <button 
                  key={video.id}
                  onClick={(e) => toggleSelection(video.id, e)}
                  className={`w-full aspect-video rounded-lg overflow-hidden border-2 relative transition-all duration-300 group
                    ${isSelected ? 'border-[#00d2ff] shadow-[0_0_15px_rgba(0,210,255,0.3)]' : 'border-transparent hover:border-zinc-700'}`}
                >
                  <video src={`${video.url}#t=0.001`} preload="metadata" className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" />
                  
                  {/* Overlay icon */}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity">
                    <div className="w-9 h-9 rounded-full bg-white/10 backdrop-blur-md flex items-center justify-center border border-white/20">
                      <Play className="w-3.5 h-3.5 text-white" />
                    </div>
                  </div>

                  {/* Actions Top Right */}
                  <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <div 
                      onClick={(e) => { e.stopPropagation(); setEditVideoId(video.id); setEditModalTab('color'); }}
                      className="w-6 h-6 bg-black/70 hover:bg-[#00d2ff] hover:text-black rounded-md flex items-center justify-center text-white transition-colors cursor-pointer backdrop-blur-sm shadow-md"
                      title="Edit Video (កែពណ៌ ពន្លឺ ល្បឿន)"
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                    </div>
                    <div 
                      onClick={(e) => { e.stopPropagation(); setEditVideoId(video.id); setEditModalTab('trim'); }}
                      className="w-6 h-6 bg-black/70 hover:bg-[#00d2ff] hover:text-black rounded-md flex items-center justify-center text-white transition-colors cursor-pointer backdrop-blur-sm shadow-md"
                      title="Trim Video (កាត់តម្រឹម)"
                    >
                      <Scissors className="w-3 h-3" />
                    </div>
                    <div 
                      onClick={(e) => { e.stopPropagation(); duplicateVideo(video.id); }}
                      className="w-6 h-6 bg-black/70 hover:bg-[#00d2ff] hover:text-black rounded-md flex items-center justify-center text-white transition-colors cursor-pointer backdrop-blur-sm shadow-md"
                      title="Duplicate Video"
                    >
                      <Copy className="w-3 h-3" />
                    </div>
                  </div>
                  
                  {/* Title Bar */}
                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/90 to-transparent p-1.5 pt-4 pointer-events-none">
                    <p className="text-white/90 text-[11px] font-medium truncate w-full text-left" title={video.name}>
                      {video.name}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Middle Controls (Scrollable when needed, no squishing) */}
      <div className="flex-1 overflow-y-auto custom-scrollbar flex flex-col gap-2 min-h-0 pr-0.5">
        {/* Action Buttons */}
        <div className="grid grid-cols-2 gap-2 shrink-0">
          <label className="flex items-center justify-center gap-1.5 bg-white/5 hover:bg-white/10 border border-white/10 text-white/90 py-2 px-2.5 rounded-xl text-xs font-medium transition-all cursor-pointer">
            <Upload className="w-3.5 h-3.5" /> Add Videos
            <input type="file" multiple accept="video/mp4,video/webm" className="hidden" onChange={handleFileChange} />
          </label>

          <button 
            onClick={() => {
              const vidId = selectedVideoIds[0] || activeVideoId;
              if (vidId) {
                setEditVideoId(vidId);
                setEditModalTab('color');
              }
            }}
            disabled={!activeVideoId && selectedVideoIds.length === 0}
            className="flex items-center justify-center gap-1.5 bg-[#00d2ff]/10 hover:bg-[#00d2ff]/20 border border-[#00d2ff]/30 text-[#00d2ff] disabled:opacity-30 disabled:pointer-events-none py-2 px-2.5 rounded-xl text-xs font-semibold transition-all shadow-[0_0_12px_rgba(0,210,255,0.15)]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" /> Edit Video
          </button>
        </div>

        <div className="flex items-center justify-between px-1">
          <button 
            onClick={handleRemoveSelected}
            disabled={selectedVideoIds.length === 0}
            className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-red-400 disabled:opacity-30 disabled:pointer-events-none transition-colors"
          >
            <Trash2 className="w-3 h-3" /> Remove Selected
          </button>
          {selectedVideoIds.length > 0 && (
            <span className="text-[10px] text-[#00d2ff]">
              {selectedVideoIds.length} selected
            </span>
          )}
        </div>

        <div className="flex items-center justify-between px-1">
          <label className="flex items-center gap-1.5 cursor-pointer group">
            <input 
              type="checkbox" 
              checked={burnSubtitles} 
              onChange={(e) => setBurnSubtitles(e.target.checked)}
              className="w-3.5 h-3.5 rounded border-white/20 bg-black/40 text-[#00d2ff] focus:ring-[#00d2ff]/50 focus:ring-offset-0 cursor-pointer transition-colors"
            />
            <span className="text-[11px] text-zinc-300 group-hover:text-white transition-colors">Burn Subtitles</span>
          </label>
          
          <label className="flex items-center gap-1.5 cursor-pointer group">
            <input 
              type="checkbox" 
              checked={burnLogoWatermark} 
              onChange={(e) => setBurnLogoWatermark(e.target.checked)}
              className="w-3.5 h-3.5 rounded border-white/20 bg-black/40 text-[#00d2ff] focus:ring-[#00d2ff]/50 focus:ring-offset-0 cursor-pointer transition-colors"
            />
            <span className="text-[11px] text-zinc-300 group-hover:text-white transition-colors">Logo Watermark</span>
          </label>
        </div>

        {/* Canvas, Background & Styling */}
        <div className="bg-white/5 border border-white/10 rounded-xl p-2.5 flex flex-col gap-2">
          {/* Aspect Ratio Row */}
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-zinc-300 uppercase tracking-wide">Aspect Ratio</span>
            <select
              value={aspectRatio}
              onChange={(e) => setAspectRatio(e.target.value as any)}
              className="bg-black/60 border border-white/10 text-white text-[11px] rounded-lg px-2 py-0.5 outline-none focus:border-[#00d2ff]/50 transition-colors"
            >
              <option value="original">Original (ដើម)</option>
              <option value="9:16">9:16 (Vertical)</option>
              <option value="16:9">16:9 (Landscape)</option>
              <option value="1:1">1:1 (Square)</option>
            </select>
          </div>

          {/* Background Style Switcher */}
          <div className="flex flex-col gap-1.5 pt-1.5 border-t border-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-zinc-300 flex items-center gap-1.5">
                <Palette className="w-3 h-3 text-[#00d2ff]" /> Background
              </span>
              <div className="flex bg-black/60 p-0.5 rounded-lg border border-white/10">
                <button
                  type="button"
                  onClick={() => setVideoBackground(prev => ({ ...prev, type: 'color' }))}
                  className={`px-2 py-0.5 text-[10px] font-medium rounded-md transition-all ${
                    videoBackground.type === 'color' ? 'bg-[#00d2ff] text-black font-semibold' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Color
                </button>
                <button
                  type="button"
                  onClick={() => setVideoBackground(prev => ({ ...prev, type: 'blur' }))}
                  className={`px-2 py-0.5 text-[10px] font-medium rounded-md transition-all ${
                    videoBackground.type === 'blur' ? 'bg-[#00d2ff] text-black font-semibold' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Blur
                </button>
                <button
                  type="button"
                  onClick={() => setVideoBackground(prev => ({ ...prev, type: 'gradient' }))}
                  className={`px-2 py-0.5 text-[10px] font-medium rounded-md transition-all ${
                    videoBackground.type === 'gradient' ? 'bg-[#00d2ff] text-black font-semibold' : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  Gradient
                </button>
              </div>
            </div>

            {/* If Color selected */}
            {videoBackground.type === 'color' && (
              <div className="flex flex-col gap-1.5 mt-0.5">
                {/* Color Swatches */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { name: 'Black', hex: '#000000' },
                    { name: 'White', hex: '#ffffff' },
                    { name: 'Slate', hex: '#0f172a' },
                    { name: 'Indigo', hex: '#1e1b4b' },
                    { name: 'Purple', hex: '#3b0764' },
                    { name: 'Burgundy', hex: '#4c0519' },
                    { name: 'Emerald', hex: '#022c22' },
                    { name: 'Navy', hex: '#0c4a6e' },
                  ].map(item => (
                    <button
                      key={item.hex}
                      type="button"
                      onClick={() => setVideoBackground(prev => ({ ...prev, color: item.hex }))}
                      style={{ backgroundColor: item.hex }}
                      className={`w-5 h-5 rounded-md border transition-all ${
                        videoBackground.color.toLowerCase() === item.hex.toLowerCase()
                          ? 'border-[#00d2ff] scale-110 shadow-[0_0_8px_rgba(0,210,255,0.6)]'
                          : 'border-white/20 hover:scale-105'
                      }`}
                      title={item.name}
                    />
                  ))}
                  
                  {/* Custom Color Input */}
                  <div className="relative flex items-center" title="Custom color picker">
                    <input
                      type="color"
                      value={videoBackground.color}
                      onChange={(e) => setVideoBackground(prev => ({ ...prev, color: e.target.value }))}
                      className="w-5 h-5 rounded-md cursor-pointer border border-white/20 bg-transparent p-0 appearance-none"
                    />
                  </div>
                </div>
                <div className="flex items-center justify-between text-[10px] text-zinc-400 font-mono">
                  <span>Selected:</span>
                  <span className="uppercase text-white font-medium">{videoBackground.color}</span>
                </div>
              </div>
            )}

            {/* If Gradient selected */}
            {videoBackground.type === 'gradient' && (
              <div className="grid grid-cols-3 gap-1.5 mt-0.5">
                {[
                  { name: 'Midnight', val: 'linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%)' },
                  { name: 'Cyan Glow', val: 'linear-gradient(135deg, #082f49 0%, #0369a1 100%)' },
                  { name: 'Sunset', val: 'linear-gradient(135deg, #2e0854 0%, #701a75 100%)' },
                  { name: 'Crimson', val: 'linear-gradient(135deg, #3f0713 0%, #881337 100%)' },
                  { name: 'Emerald', val: 'linear-gradient(135deg, #022c22 0%, #064e3b 100%)' },
                  { name: 'Charcoal', val: 'linear-gradient(135deg, #18181b 0%, #27272a 100%)' },
                ].map(g => (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => setVideoBackground(prev => ({ ...prev, gradient: g.val }))}
                    style={{ background: g.val }}
                    className={`h-6 rounded-md border text-[9px] font-medium text-white shadow-sm transition-all truncate px-1 flex items-center justify-center ${
                      videoBackground.gradient === g.val
                        ? 'border-[#00d2ff] ring-1 ring-[#00d2ff] scale-105'
                        : 'border-white/20 hover:border-white/40'
                    }`}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
            )}

            {/* If Blur selected */}
            {videoBackground.type === 'blur' && (
              <div className="flex items-center gap-1 mt-0.5">
                {[
                  { label: 'Soft', px: 15 },
                  { label: 'Standard', px: 25 },
                  { label: 'Deep', px: 45 },
                ].map(b => (
                  <button
                    key={b.label}
                    type="button"
                    onClick={() => setVideoBackground(prev => ({ ...prev, blurAmount: b.px }))}
                    className={`flex-1 py-0.5 text-[10px] rounded-md border transition-all ${
                      (videoBackground.blurAmount || 25) === b.px
                        ? 'bg-[#00d2ff]/20 border-[#00d2ff] text-[#00d2ff] font-medium'
                        : 'bg-black/40 border-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            )}

            {/* Video Fit & Frame Margin */}
            <div className="flex items-center justify-between pt-1.5 border-t border-white/5 text-[11px] text-zinc-300">
              <span>Video Fit:</span>
              <button
                type="button"
                onClick={() => setVideoFitMode(videoFitMode === 'contain' ? 'cover' : 'contain')}
                className="px-2 py-0.5 rounded-lg bg-black/60 border border-white/10 text-[#00d2ff] font-medium hover:border-[#00d2ff]/40 text-[11px] transition-colors"
              >
                {videoFitMode === 'contain' ? 'Fit (Contain)' : 'Fill (Cover)'}
              </button>
            </div>

            <div className="flex items-center justify-between text-[11px] text-zinc-300">
              <span>Frame Border:</span>
              <div className="flex items-center gap-1">
                {[0, 8, 16, 24].map(pad => (
                  <button
                    key={pad}
                    type="button"
                    onClick={() => setVideoPadding(pad)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono transition-colors ${
                      videoPadding === pad 
                        ? 'bg-[#00d2ff] text-black font-semibold' 
                        : 'bg-black/40 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {pad === 0 ? 'None' : `${pad}px`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Start Export Button & Progress Bar */}
      <div className="relative w-full shrink-0 pt-0.5">
        <button 
          onClick={handleExport}
          disabled={isExporting || !activeVideoId}
          className="w-full relative z-10 bg-gradient-to-r from-[#00d2ff] to-[#3a7bd5] hover:opacity-90 disabled:opacity-50 text-white font-semibold py-2.5 px-4 rounded-xl flex items-center justify-center gap-2 transition-all shadow-[0_0_20px_rgba(0,210,255,0.3)] overflow-hidden text-sm"
        >
          {isExporting ? (
            <>
              <div 
                className="absolute left-0 top-0 bottom-0 bg-white/20 transition-all duration-300"
                style={{ width: `${exportProgress}%` }}
              />
              <span className="relative z-10 font-medium">Exporting... {exportProgress}%</span>
            </>
          ) : (
            <>
              <Rocket className="w-4 h-4" />
              Start Export
            </>
          )}
        </button>
      </div>

      {/* Video Edit Modal */}
      {editVideoId && typeof document !== 'undefined' && createPortal(
        <VideoEditModal 
          video={videos.find(v => v.id === editVideoId)!} 
          onClose={() => setEditVideoId(null)}
          initialTab={editModalTab}
        />,
        document.body
      )}
    </div>
  );
}
