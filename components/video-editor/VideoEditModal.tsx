'use client';

import React, { useState, useRef, useEffect } from 'react';
import { 
  X, Play, Pause, Scissors, Sun, Sparkles, RotateCw, 
  FlipHorizontal, Volume2, Gauge, RefreshCw, Check
} from 'lucide-react';
import { VideoFile, useVideoEditor } from '@/lib/VideoEditorContext';

type VideoEditModalProps = {
  video: VideoFile;
  onClose: () => void;
  initialTab?: 'trim' | 'color' | 'transform' | 'audio';
};

export default function VideoEditModal({ video, onClose, initialTab = 'trim' }: VideoEditModalProps) {
  const { updateVideo } = useVideoEditor();
  const videoRef = useRef<HTMLVideoElement>(null);

  const [activeTab, setActiveTab] = useState<'trim' | 'color' | 'transform' | 'audio'>(initialTab);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(1);

  // Video properties state
  const [trimStart, setTrimStart] = useState<number>(video.trimStart || 0);
  const [trimEnd, setTrimEnd] = useState<number>(video.trimEnd || 0);
  const [brightness, setBrightness] = useState<number>(video.brightness ?? 100);
  const [contrast, setContrast] = useState<number>(video.contrast ?? 100);
  const [saturation, setSaturation] = useState<number>(video.saturation ?? 100);
  const [flipHorizontal, setFlipHorizontal] = useState<boolean>(video.flipHorizontal ?? false);
  const [rotation, setRotation] = useState<number>(video.rotation ?? 0);
  const [speed, setSpeed] = useState<number>(video.speed ?? 1.0);
  const [volume, setVolume] = useState<number>(video.volume ?? 100);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.currentTime = trimStart;
      videoRef.current.playbackRate = speed;
      videoRef.current.volume = Math.min(1, volume / 100);
    }
  }, []);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = Math.min(1, volume / 100);
    }
  }, [volume]);

  const handleLoadedMetadata = () => {
    if (videoRef.current) {
      const dur = videoRef.current.duration;
      setDuration(dur);
      if (!trimEnd || trimEnd > dur || trimEnd === 0) {
        setTrimEnd(dur);
      }
    }
  };

  const handleTimeUpdate = () => {
    if (videoRef.current) {
      const time = videoRef.current.currentTime;
      setCurrentTime(time);
      if (isPlaying && trimEnd > 0 && time >= trimEnd) {
        videoRef.current.pause();
        setIsPlaying(false);
        videoRef.current.currentTime = trimStart;
      }
    }
  };

  const togglePlay = () => {
    if (videoRef.current) {
      if (isPlaying) {
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        if (currentTime >= trimEnd) {
          videoRef.current.currentTime = trimStart;
        }
        videoRef.current.play().then(() => {
          setIsPlaying(true);
        }).catch(() => {
          setIsPlaying(false);
        });
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const setStartToPlayhead = () => {
    if (currentTime >= trimEnd) {
      alert("Start time cannot be after end time.");
      return;
    }
    setTrimStart(Number(currentTime.toFixed(2)));
  };

  const setEndToPlayhead = () => {
    if (currentTime <= trimStart) {
      alert("End time cannot be before start time.");
      return;
    }
    setTrimEnd(Number(currentTime.toFixed(2)));
  };

  const applyPreset = (b: number, c: number, s: number) => {
    setBrightness(b);
    setContrast(c);
    setSaturation(s);
  };

  const resetAll = () => {
    setTrimStart(0);
    setTrimEnd(duration);
    setBrightness(100);
    setContrast(100);
    setSaturation(100);
    setFlipHorizontal(false);
    setRotation(0);
    setSpeed(1.0);
    setVolume(100);
  };

  const handleSave = () => {
    updateVideo(video.id, {
      trimStart,
      trimEnd,
      brightness,
      contrast,
      saturation,
      flipHorizontal,
      rotation,
      speed,
      volume
    });
    onClose();
  };

  const formatTime = (time: number) => {
    const m = Math.floor(time / 60).toString().padStart(2, '0');
    const s = (time % 60).toFixed(2).padStart(5, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-md p-4 animate-in fade-in duration-200">
      <div className="bg-[#121215] border border-white/10 rounded-2xl w-full max-w-4xl max-h-[92vh] shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex justify-between items-center bg-white/5 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-[#00d2ff] to-[#3a7bd5] flex items-center justify-center text-white shadow-lg shadow-[#00d2ff]/20">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white truncate max-w-md">
                Edit Video: {video.name}
              </h2>
              <p className="text-xs text-zinc-400">កែសម្រួល កាត់តម្រឹម ពន្លឺ ពណ៌ និងទិសដៅវីដេអូ</p>
            </div>
          </div>
          <button 
            onClick={onClose} 
            className="text-zinc-400 hover:text-white p-2 hover:bg-white/10 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-white/10 bg-black/30 px-6 shrink-0 gap-1 overflow-x-auto">
          <button
            onClick={() => setActiveTab('trim')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider flex items-center gap-2 border-b-2 transition-all ${
              activeTab === 'trim' 
                ? 'border-[#00d2ff] text-[#00d2ff] bg-white/5' 
                : 'border-transparent text-zinc-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Scissors className="w-3.5 h-3.5" /> Trim & Cut
          </button>

          <button
            onClick={() => setActiveTab('color')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider flex items-center gap-2 border-b-2 transition-all ${
              activeTab === 'color' 
                ? 'border-[#00d2ff] text-[#00d2ff] bg-white/5' 
                : 'border-transparent text-zinc-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Sun className="w-3.5 h-3.5" /> Color & Light
          </button>

          <button
            onClick={() => setActiveTab('transform')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider flex items-center gap-2 border-b-2 transition-all ${
              activeTab === 'transform' 
                ? 'border-[#00d2ff] text-[#00d2ff] bg-white/5' 
                : 'border-transparent text-zinc-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <FlipHorizontal className="w-3.5 h-3.5" /> Transform
          </button>

          <button
            onClick={() => setActiveTab('audio')}
            className={`py-3 px-4 text-xs font-semibold uppercase tracking-wider flex items-center gap-2 border-b-2 transition-all ${
              activeTab === 'audio' 
                ? 'border-[#00d2ff] text-[#00d2ff] bg-white/5' 
                : 'border-transparent text-zinc-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Gauge className="w-3.5 h-3.5" /> Speed & Audio
          </button>
        </div>

        {/* Main Content Area */}
        <div className="flex-1 overflow-y-auto p-6 flex flex-col lg:flex-row gap-6 min-h-0 custom-scrollbar">
          {/* Video Preview Panel */}
          <div className="flex-1 flex flex-col gap-3 min-w-0">
            <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden border border-white/10 shadow-inner flex items-center justify-center">
              <video
                ref={videoRef}
                src={video.url}
                className="w-full h-full object-contain transition-all duration-150"
                style={{
                  filter: `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`,
                  transform: `scaleX(${flipHorizontal ? -1 : 1}) rotate(${rotation}deg)`,
                }}
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onClick={togglePlay}
              />

              {/* Trim visual indicator bar */}
              <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-white/20">
                <div 
                  className="absolute top-0 bottom-0 bg-[#00d2ff]" 
                  style={{ 
                    left: `${(trimStart / (duration || 1)) * 100}%`, 
                    right: `${100 - (trimEnd / (duration || 1)) * 100}%` 
                  }}
                />
              </div>
            </div>

            {/* Playback Controls & Scrubber */}
            <div className="flex items-center gap-3 bg-white/5 border border-white/10 rounded-xl p-2.5">
              <button 
                onClick={togglePlay}
                className="w-9 h-9 flex items-center justify-center bg-[#00d2ff] hover:bg-[#00b8e6] rounded-lg text-black font-semibold transition-colors shrink-0 shadow-md shadow-[#00d2ff]/20"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
              </button>
              
              <div className="flex-1 flex flex-col gap-1">
                <input 
                  type="range" 
                  min="0" 
                  max={duration} 
                  step="0.01" 
                  value={currentTime} 
                  onChange={handleSeek}
                  className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#00d2ff]"
                />
                <div className="flex justify-between text-[11px] text-zinc-400 font-mono">
                  <span>{formatTime(currentTime)}</span>
                  <span>{formatTime(duration)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Controls Panel */}
          <div className="w-full lg:w-80 shrink-0 flex flex-col gap-4">
            {/* TAB 1: TRIM */}
            {activeTab === 'trim' && (
              <div className="flex flex-col gap-4 animate-in fade-in duration-150">
                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-semibold text-zinc-300 uppercase tracking-wide">Trim Start</span>
                    <span className="text-xs text-[#00d2ff] font-mono">{formatTime(trimStart)}</span>
                  </div>
                  <button 
                    onClick={setStartToPlayhead}
                    className="w-full bg-[#00d2ff]/15 hover:bg-[#00d2ff]/25 text-[#00d2ff] border border-[#00d2ff]/30 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" /> Set to Current Playhead
                  </button>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5">
                  <div className="flex justify-between items-center">
                    <span className="text-xs font-semibold text-zinc-300 uppercase tracking-wide">Trim End</span>
                    <span className="text-xs text-[#00d2ff] font-mono">{formatTime(trimEnd)}</span>
                  </div>
                  <button 
                    onClick={setEndToPlayhead}
                    className="w-full bg-[#00d2ff]/15 hover:bg-[#00d2ff]/25 text-[#00d2ff] border border-[#00d2ff]/30 py-2 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-3.5 h-3.5" /> Set to Current Playhead
                  </button>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex justify-between items-center text-xs text-zinc-400">
                  <span>Total Duration:</span>
                  <span className="text-white font-mono font-medium">
                    {Math.max(0, trimEnd - trimStart).toFixed(2)}s
                  </span>
                </div>
              </div>
            )}

            {/* TAB 2: COLOR & LIGHT */}
            {activeTab === 'color' && (
              <div className="flex flex-col gap-4 animate-in fade-in duration-150">
                {/* Brightness */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3 flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs font-medium">
                    <span className="text-zinc-300">Brightness (ពន្លឺ)</span>
                    <span className="text-[#00d2ff] font-mono">{brightness}%</span>
                  </div>
                  <input 
                    type="range" 
                    min="50" 
                    max="150" 
                    value={brightness} 
                    onChange={(e) => setBrightness(parseInt(e.target.value))}
                    className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#00d2ff]"
                  />
                </div>

                {/* Contrast */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3 flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs font-medium">
                    <span className="text-zinc-300">Contrast (កម្រិតពណ៌ច្បាស់)</span>
                    <span className="text-[#00d2ff] font-mono">{contrast}%</span>
                  </div>
                  <input 
                    type="range" 
                    min="50" 
                    max="150" 
                    value={contrast} 
                    onChange={(e) => setContrast(parseInt(e.target.value))}
                    className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#00d2ff]"
                  />
                </div>

                {/* Saturation */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3 flex flex-col gap-1.5">
                  <div className="flex justify-between text-xs font-medium">
                    <span className="text-zinc-300">Saturation (ភាពដិតពណ៌)</span>
                    <span className="text-[#00d2ff] font-mono">{saturation}%</span>
                  </div>
                  <input 
                    type="range" 
                    min="0" 
                    max="200" 
                    value={saturation} 
                    onChange={(e) => setSaturation(parseInt(e.target.value))}
                    className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#00d2ff]"
                  />
                </div>

                {/* Preset Filters */}
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wide">Quick Presets</span>
                  <div className="grid grid-cols-3 gap-2">
                    <button 
                      onClick={() => applyPreset(100, 100, 100)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-white transition-colors"
                    >
                      Original
                    </button>
                    <button 
                      onClick={() => applyPreset(95, 115, 115)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-[#00d2ff] transition-colors"
                    >
                      Cinematic
                    </button>
                    <button 
                      onClick={() => applyPreset(105, 108, 135)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-emerald-400 transition-colors"
                    >
                      Vibrant
                    </button>
                    <button 
                      onClick={() => applyPreset(102, 102, 110)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-amber-400 transition-colors"
                    >
                      Warm
                    </button>
                    <button 
                      onClick={() => applyPreset(98, 120, 80)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-indigo-400 transition-colors"
                    >
                      Noir
                    </button>
                    <button 
                      onClick={() => applyPreset(100, 105, 0)}
                      className="px-2 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-medium text-zinc-300 transition-colors"
                    >
                      B & W
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: TRANSFORM */}
            {activeTab === 'transform' && (
              <div className="flex flex-col gap-4 animate-in fade-in duration-150">
                {/* Flip Horizontal */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <FlipHorizontal className="w-4 h-4 text-[#00d2ff]" />
                    <span className="text-xs font-medium text-white">Flip Horizontal (ឆ្លុះកញ្ចក់)</span>
                  </div>
                  <button
                    onClick={() => setFlipHorizontal(!flipHorizontal)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                      flipHorizontal 
                        ? 'bg-[#00d2ff] text-black shadow-md shadow-[#00d2ff]/30' 
                        : 'bg-white/10 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {flipHorizontal ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Rotate */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5">
                  <div className="flex items-center gap-2">
                    <RotateCw className="w-4 h-4 text-[#00d2ff]" />
                    <span className="text-xs font-medium text-white">Rotate (បង្វិល)</span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[0, 90, 180, 270].map(deg => (
                      <button
                        key={deg}
                        onClick={() => setRotation(deg)}
                        className={`py-1.5 rounded-lg text-xs font-medium transition-all ${
                          rotation === deg
                            ? 'bg-[#00d2ff] text-black font-semibold shadow-md shadow-[#00d2ff]/20'
                            : 'bg-white/10 text-zinc-400 hover:text-white hover:bg-white/15'
                        }`}
                      >
                        {deg}°
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: SPEED & AUDIO */}
            {activeTab === 'audio' && (
              <div className="flex flex-col gap-4 animate-in fade-in duration-150">
                {/* Speed */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-white flex items-center gap-2">
                      <Gauge className="w-4 h-4 text-[#00d2ff]" /> Playback Speed
                    </span>
                    <span className="text-xs text-[#00d2ff] font-mono font-semibold">{speed}x</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map(rate => (
                      <button
                        key={rate}
                        onClick={() => setSpeed(rate)}
                        className={`py-1.5 rounded-lg text-xs font-medium transition-all ${
                          speed === rate
                            ? 'bg-[#00d2ff] text-black font-semibold shadow-md shadow-[#00d2ff]/20'
                            : 'bg-white/10 text-zinc-400 hover:text-white'
                        }`}
                      >
                        {rate}x
                      </button>
                    ))}
                  </div>
                </div>

                {/* Volume */}
                <div className="bg-white/5 border border-white/10 rounded-xl p-3.5 flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span className="text-white flex items-center gap-2">
                      <Volume2 className="w-4 h-4 text-[#00d2ff]" /> Clip Audio Volume
                    </span>
                    <span className="text-[#00d2ff] font-mono">{volume}%</span>
                  </div>
                  <input 
                    type="range" 
                    min="0" 
                    max="200" 
                    value={volume} 
                    onChange={(e) => setVolume(parseInt(e.target.value))}
                    className="w-full h-1.5 bg-white/20 rounded-lg appearance-none cursor-pointer accent-[#00d2ff]"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/10 bg-black/40 flex justify-between items-center shrink-0">
          <button 
            onClick={resetAll}
            className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white px-3 py-2 rounded-lg hover:bg-white/5 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Reset Defaults
          </button>

          <div className="flex items-center gap-3">
            <button 
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-medium text-white hover:bg-white/10 transition-colors"
            >
              Cancel
            </button>
            <button 
              onClick={handleSave}
              className="px-6 py-2.5 rounded-xl text-xs font-semibold text-black bg-gradient-to-r from-[#00d2ff] to-[#3a7bd5] hover:opacity-90 transition-all shadow-[0_0_15px_rgba(0,210,255,0.4)]"
            >
              Apply & Save Changes
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

