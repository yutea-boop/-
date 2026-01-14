
import React, { useState, useRef, useEffect, useMemo } from 'react';
import { transcribeAudio } from './services/geminiService';
import { AppStatus } from './types';
import { Button } from './components/Button';
import { audioBufferToWav, blobToBase64, extractRegion, TARGET_SAMPLE_RATE } from './services/audioProcessor';

const formatTime = (seconds: number) => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

const App: React.FC = () => {
  const [status, setStatus] = useState<AppStatus>(AppStatus.IDLE);
  const [error, setError] = useState<string | null>(null);
  const [transcription, setTranscription] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  
  // Trimmer states
  const [startTime, setStartTime] = useState(0);
  const [endTime, setEndTime] = useState(60); 
  const [processedRange, setProcessedRange] = useState<{start: number, end: number} | null>(null);

  // Playback states
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackTime, setPlaybackTime] = useState(0);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const playbackTimerRef = useRef<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 計算優化後的預估大小
  const estimatedSizeMB = useMemo(() => {
    if (!audioBuffer) return 0;
    const duration = endTime - startTime;
    const totalBytes = (duration * TARGET_SAMPLE_RATE * 2) + 44; 
    return totalBytes / (1024 * 1024);
  }, [startTime, endTime, audioBuffer]);

  const isTooLarge = estimatedSizeMB > 20.5;

  // 當邊界調整時，確保播放點被限制在範圍內
  useEffect(() => {
    if (playbackTime < startTime) {
      setPlaybackTime(startTime);
    } else if (playbackTime > endTime) {
      setPlaybackTime(endTime);
    }
    // 如果在播放中調整邊界，停止播放以維護狀態一致
    if (isPlaying) stopPlayback();
  }, [startTime, endTime]);

  useEffect(() => {
    return () => {
      stopPlayback();
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  }, [transcription]);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setSelectedFile(file);
    setError(null);
    setTranscription(null);
    setStatus(AppStatus.DECODING);

    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    audioContextRef.current = audioCtx;
    
    try {
      const arrayBuffer = await file.arrayBuffer();
      const decoded = await audioCtx.decodeAudioData(arrayBuffer);
      setAudioBuffer(decoded);
      setStartTime(0);
      
      const maxSeconds = (20 * 1024 * 1024) / (TARGET_SAMPLE_RATE * 2);
      const initialEnd = Math.min(decoded.duration, Math.floor(maxSeconds));
      setEndTime(initialEnd); 
      setPlaybackTime(0);
      setStatus(AppStatus.PREVIEW);
    } catch (e) {
      setError("無法解析此音檔，請確認格式是否正確。");
      setStatus(AppStatus.ERROR);
    }
  };

  const stopPlayback = () => {
    if (sourceNodeRef.current) {
      try { sourceNodeRef.current.stop(); } catch(e) {}
      sourceNodeRef.current = null;
    }
    if (playbackTimerRef.current) {
      window.clearInterval(playbackTimerRef.current);
      playbackTimerRef.current = null;
    }
    setIsPlaying(false);
  };

  const startPlayback = (fromTime: number) => {
    if (!audioBuffer || !audioContextRef.current) return;

    const ctx = audioContextRef.current;
    if (ctx.state === 'suspended') ctx.resume();
    
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);
    
    const remainingDuration = endTime - fromTime;
    if (remainingDuration <= 0) {
      setPlaybackTime(startTime);
      return;
    }

    source.start(0, fromTime, remainingDuration);
    sourceNodeRef.current = source;
    setIsPlaying(true);
    setPlaybackTime(fromTime);

    const startTimeStamp = ctx.currentTime;
    const offset = fromTime;

    playbackTimerRef.current = window.setInterval(() => {
      const currentPos = offset + (ctx.currentTime - startTimeStamp);
      if (currentPos >= endTime) {
        stopPlayback();
        setPlaybackTime(startTime);
      } else {
        setPlaybackTime(currentPos);
      }
    }, 50);

    source.onended = () => {};
  };

  const togglePlayback = () => {
    if (isPlaying) {
      stopPlayback();
    } else {
      const startPos = (playbackTime >= endTime - 0.05 || playbackTime < startTime) ? startTime : playbackTime;
      startPlayback(startPos);
    }
  };

  const handlePlaybackSeek = (val: number) => {
    const wasPlaying = isPlaying;
    stopPlayback();
    setPlaybackTime(val);
    if (wasPlaying) {
      startPlayback(val);
    }
  };

  const handleTranscribeSegment = async () => {
    if (!audioBuffer) return;
    stopPlayback();
    
    try {
      setStatus(AppStatus.TRANSCRIBING);
      setError(null);

      const regionBuffer = await extractRegion(audioBuffer, startTime, endTime);
      const wavBlob = audioBufferToWav(regionBuffer);
      
      const actualSizeMB = wavBlob.size / (1024 * 1024);
      if (actualSizeMB > 20.8) {
        throw new Error(`優化後檔案仍超出限制 (${actualSizeMB.toFixed(2)}MB)，請縮短範圍。`);
      }

      const base64Data = await blobToBase64(wavBlob);
      const result = await transcribeAudio(base64Data, 'audio/wav');
      
      setTranscription(result);
      setProcessedRange({ start: startTime, end: endTime });
      setStatus(AppStatus.SUCCESS);
    } catch (err: any) {
      setError(err.message || "辨識失敗。");
      setStatus(AppStatus.ERROR);
    }
  };

  const reset = () => {
    stopPlayback();
    setSelectedFile(null);
    setAudioBuffer(null);
    setTranscription(null);
    setStatus(AppStatus.IDLE);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleTimeInput = (type: 'start' | 'end', unit: 'min' | 'sec', val: string) => {
    if (!audioBuffer) return;
    const numVal = parseInt(val) || 0;
    const currentMins = Math.floor((type === 'start' ? startTime : endTime) / 60);
    const currentSecs = Math.floor((type === 'start' ? startTime : endTime) % 60);

    let newTotalSeconds = 0;
    if (unit === 'min') {
      newTotalSeconds = numVal * 60 + currentSecs;
    } else {
      newTotalSeconds = currentMins * 60 + Math.min(59, numVal);
    }

    newTotalSeconds = Math.max(0, Math.min(audioBuffer.duration, newTotalSeconds));

    if (type === 'start') {
      setStartTime(Math.min(newTotalSeconds, endTime - 0.5));
    } else {
      setEndTime(Math.max(newTotalSeconds, startTime + 0.5));
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 pb-12">
      <header className="bg-white border-b border-slate-200 sticky top-0 z-50 shadow-sm">
        <div className="max-w-5xl mx-auto px-4 py-3 sm:py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 sm:w-10 sm:h-10 bg-indigo-600 rounded-lg sm:rounded-xl flex items-center justify-center text-white font-bold shadow-indigo-200 shadow-lg text-sm sm:text-base">A</div>
            <div>
              <h1 className="text-base sm:text-xl font-bold tracking-tight text-slate-800">逐字稿工具</h1>
              <p className="hidden sm:block text-[10px] text-slate-500 font-medium uppercase tracking-widest">AUDIO INTELLIGENCE</p>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 mt-6 sm:mt-8">
        {status === AppStatus.IDLE && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-12 text-center">
            <div 
              className="border-2 border-dashed border-slate-300 rounded-2xl p-8 sm:p-16 hover:border-indigo-400 hover:bg-indigo-50/30 transition-all cursor-pointer group"
              onClick={() => fileInputRef.current?.click()}
            >
              <input 
                type="file" 
                ref={fileInputRef} 
                onChange={handleFileChange} 
                accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg" 
                className="hidden" 
              />
              <div className="w-16 h-16 sm:w-20 sm:h-20 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-6 text-slate-400 group-hover:bg-indigo-100 group-hover:text-indigo-600 transition-colors">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 sm:h-10 sm:w-10" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4v16m8-8H4" />
                </svg>
              </div>
              <h3 className="text-lg sm:text-xl font-bold mb-2 text-slate-800">上傳錄音檔</h3>
              <p className="text-slate-500 max-w-xs mx-auto text-xs sm:text-sm leading-relaxed">請上傳MP3、M4A檔案</p>
            </div>
          </div>
        )}

        {status === AppStatus.DECODING && (
          <div className="bg-white rounded-2xl p-12 sm:p-16 text-center shadow-sm border border-slate-100 animate-pulse">
            <div className="w-12 h-12 sm:w-16 sm:h-16 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto mb-6"></div>
            <p className="text-slate-600 font-bold">解析音軌中...</p>
          </div>
        )}

        {(status === AppStatus.PREVIEW || (status === AppStatus.TRANSCRIBING && !transcription)) && audioBuffer && (
          <div className="bg-white rounded-2xl shadow-lg border border-slate-200 p-5 sm:p-10 mb-8 animate-in fade-in zoom-in-95 duration-500">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between mb-8 sm:mb-10 gap-4">
              <div>
                <h3 className="text-lg sm:text-xl font-black text-slate-800 tracking-tight">音訊剪裁控制</h3>
                <div className="flex items-center gap-2 mt-1">
                  <span className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse"></span>
                  <p className="text-[10px] sm:text-xs text-slate-500 font-medium">輸入分秒或拖曳下方圓點</p>
                </div>
              </div>
              <div className={`self-start sm:self-center px-3 py-1.5 sm:px-4 sm:py-2 rounded-lg sm:rounded-xl text-[10px] sm:text-xs font-black border tracking-wider shadow-sm ${isTooLarge ? 'bg-red-50 text-red-600 border-red-100' : 'bg-indigo-50 text-indigo-700 border-indigo-100'}`}>
                預估: {estimatedSizeMB.toFixed(2)} MB
              </div>
            </div>
            
            <div className="p-4 sm:p-10 bg-slate-50 rounded-2xl sm:rounded-[2.5rem] border border-slate-200 shadow-inner">
              <div className="flex flex-col lg:flex-row justify-between items-center mb-8 sm:mb-12 gap-6">
                <div className="grid grid-cols-2 sm:flex sm:flex-row gap-2 sm:gap-4 w-full sm:w-auto">
                  {/* 起點輸入 */}
                  <div className="bg-white px-3 py-2 sm:px-4 sm:py-2 rounded-xl border border-slate-200 shadow-sm focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
                    <span className="text-[9px] sm:text-[10px] text-slate-400 block font-black uppercase mb-1 tracking-tighter">起始分:秒</span>
                    <div className="flex items-center text-sm sm:text-lg font-black text-slate-700 tabular-nums">
                      <input 
                        type="number" value={Math.floor(startTime / 60)} 
                        onChange={(e) => handleTimeInput('start', 'min', e.target.value)}
                        className="w-8 sm:w-10 bg-transparent border-none p-0 focus:ring-0 text-center"
                      />
                      <span className="mx-0.5 text-slate-300">:</span>
                      <input 
                        type="number" value={Math.floor(startTime % 60)} 
                        onChange={(e) => handleTimeInput('start', 'sec', e.target.value)}
                        className="w-8 sm:w-10 bg-transparent border-none p-0 focus:ring-0 text-center"
                      />
                    </div>
                  </div>

                  {/* 終點輸入 */}
                  <div className="bg-white px-3 py-2 sm:px-4 sm:py-2 rounded-xl border border-slate-200 shadow-sm focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
                    <span className="text-[9px] sm:text-[10px] text-slate-400 block font-black uppercase mb-1 tracking-tighter">結束分:秒</span>
                    <div className="flex items-center text-sm sm:text-lg font-black text-slate-700 tabular-nums">
                      <input 
                        type="number" value={Math.floor(endTime / 60)} 
                        onChange={(e) => handleTimeInput('end', 'min', e.target.value)}
                        className="w-8 sm:w-10 bg-transparent border-none p-0 focus:ring-0 text-center"
                      />
                      <span className="mx-0.5 text-slate-300">:</span>
                      <input 
                        type="number" value={Math.floor(endTime % 60)} 
                        onChange={(e) => handleTimeInput('end', 'sec', e.target.value)}
                        className="w-8 sm:w-10 bg-transparent border-none p-0 focus:ring-0 text-center"
                      />
                    </div>
                  </div>

                  {/* 當前播放位置 - 手機版全寬顯示 */}
                  <div className="col-span-2 bg-indigo-600 px-3 py-2 sm:px-4 sm:py-2 rounded-xl border border-indigo-500 shadow-lg flex justify-between sm:block">
                    <span className="text-[9px] sm:text-[10px] text-white/60 block font-black uppercase mb-1">當前進度</span>
                    <span className="text-sm sm:text-lg font-black text-white tabular-nums">{formatTime(playbackTime)}</span>
                  </div>
                </div>
                
                <button 
                  onClick={togglePlayback}
                  className={`w-full sm:w-auto group flex items-center justify-center gap-3 px-6 py-3 sm:px-8 sm:py-3.5 rounded-xl sm:rounded-2xl font-black text-xs sm:text-sm transition-all shadow-xl active:scale-95 ${isPlaying ? 'bg-red-600 text-white shadow-red-200' : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-indigo-200'}`}
                >
                  <div className={`w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full bg-white ${isPlaying ? 'animate-ping' : ''}`}></div>
                  {isPlaying ? '停止試聽' : '開始試聽'}
                </button>
              </div>
              
              {/* 單一互動時間軸 - 響應式高度 */}
              <div className="relative h-16 sm:h-24 flex items-center group/timeline mt-4">
                <div className="absolute inset-x-0 h-2 sm:h-4 bg-slate-200 rounded-full"></div>
                
                <div 
                  className="absolute h-2 sm:h-4 bg-indigo-500/20 border-x border-indigo-600 z-10 transition-all duration-300"
                  style={{
                    left: `${(startTime / audioBuffer.duration) * 100}%`,
                    width: `${((endTime - startTime) / audioBuffer.duration) * 100}%`
                  }}
                ></div>

                <div className="absolute z-20 pointer-events-none" style={{
                    left: `${(startTime / audioBuffer.duration) * 100}%`,
                    width: `${((endTime - startTime) / audioBuffer.duration) * 100}%`,
                    height: '100%'
                }}>
                   <input 
                    type="range" min={startTime} max={endTime} step="0.01"
                    value={playbackTime}
                    onChange={(e) => handlePlaybackSeek(Number(e.target.value))}
                    className="w-full h-full appearance-none bg-transparent pointer-events-auto cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-0.5 sm:[&::-webkit-slider-thumb]:w-1 [&::-webkit-slider-thumb]:h-10 sm:[&::-webkit-slider-thumb]:h-16 [&::-webkit-slider-thumb]:bg-red-600 [&::-webkit-slider-thumb]:shadow-[0_0_15px_rgba(220,38,38,0.6)] [&::-webkit-slider-thumb]:rounded-full [&::-moz-range-thumb]:appearance-none [&::-moz-range-thumb]:w-1 [&::-moz-range-thumb]:h-10 sm:[&::-moz-range-thumb]:h-16 [&::-moz-range-thumb]:bg-red-600 [&::-moz-range-thumb]:border-none"
                  />
                </div>

                <input 
                  type="range" min="0" max={audioBuffer.duration} step="0.1"
                  value={startTime}
                  onChange={(e) => setStartTime(Math.min(Number(e.target.value), endTime - 0.5))}
                  className="absolute inset-x-0 appearance-none bg-transparent pointer-events-none z-50 [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 sm:[&::-webkit-slider-thumb]:w-8 [&::-webkit-slider-thumb]:h-6 sm:[&::-webkit-slider-thumb]:h-8 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 sm:[&::-webkit-slider-thumb]:border-4 [&::-webkit-slider-thumb]:border-indigo-600 [&::-webkit-slider-thumb]:shadow-xl [&::-webkit-slider-thumb]:cursor-grab"
                />

                <input 
                  type="range" min="0" max={audioBuffer.duration} step="0.1"
                  value={endTime}
                  onChange={(e) => setEndTime(Math.max(Number(e.target.value), startTime + 0.5))}
                  className="absolute inset-x-0 appearance-none bg-transparent pointer-events-none z-40 [&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-6 sm:[&::-webkit-slider-thumb]:w-8 [&::-webkit-slider-thumb]:h-6 sm:[&::-webkit-slider-thumb]:h-8 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 sm:[&::-webkit-slider-thumb]:border-4 [&::-webkit-slider-thumb]:border-slate-400 [&::-webkit-slider-thumb]:shadow-xl [&::-webkit-slider-thumb]:cursor-grab"
                />
              </div>

              <div className="mt-6 sm:mt-8 flex flex-col sm:flex-row justify-between text-[9px] sm:text-[11px] font-black text-slate-400 uppercase tracking-widest gap-2">
                <span className="flex items-center gap-2">
                   <div className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-indigo-200"></div>
                   選取總時長: {formatTime(endTime - startTime)}
                </span>
                <span>音檔全長: {formatTime(audioBuffer.duration)}</span>
              </div>
            </div>

            <div className="mt-8 sm:mt-10 flex flex-col sm:flex-row gap-3 sm:gap-4">
              <Button 
                onClick={handleTranscribeSegment} 
                className="flex-1 py-4 sm:py-5 text-lg sm:text-xl rounded-xl sm:rounded-[1.25rem] shadow-indigo-200 shadow-2xl"
                disabled={isTooLarge || status === AppStatus.TRANSCRIBING}
                isLoading={status === AppStatus.TRANSCRIBING}
              >
                開始辨識
              </Button>
              <Button variant="secondary" onClick={reset} disabled={status === AppStatus.TRANSCRIBING} className="px-6 sm:px-10 py-4 sm:py-5 rounded-xl sm:rounded-[1.25rem] font-black order-last sm:order-none">
                更換檔案
              </Button>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-8 p-4 sm:p-6 bg-red-50 text-red-600 rounded-xl sm:rounded-2xl border border-red-100 font-bold text-center text-sm sm:text-base">
            {error}
          </div>
        )}

        {transcription && (
          <div className="bg-white rounded-2xl sm:rounded-[2.5rem] shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in slide-in-from-bottom-12 duration-700">
            <div className="bg-slate-50 border-b border-slate-200 px-6 py-4 sm:px-10 sm:py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <span className="text-[9px] sm:text-[10px] font-black text-indigo-600 uppercase tracking-[0.2em] block mb-1">GENERATED TRANSCRIPT</span>
                <span className="text-xs sm:text-sm text-slate-700 font-bold tabular-nums">
                  時間範圍：{formatTime(processedRange?.start || 0)} — {formatTime(processedRange?.end || 0)}
                </span>
              </div>
              <Button variant="secondary" onClick={() => navigator.clipboard.writeText(transcription)} className="text-[10px] sm:text-xs py-2 px-4 sm:px-5 rounded-lg sm:rounded-xl border-slate-200 hover:bg-white shadow-sm font-black flex items-center justify-center gap-2">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3 sm:h-4 sm:w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                </svg>
                複製全文
              </Button>
            </div>
            <div className="p-6 sm:p-12">
              <textarea
                ref={textareaRef}
                value={transcription}
                onChange={(e) => setTranscription(e.target.value)}
                className="w-full resize-none border-none focus:ring-0 text-slate-800 text-sm sm:text-lg leading-[2] sm:leading-[2.2] bg-transparent min-h-[300px] sm:min-h-[450px] font-medium"
                spellCheck={false}
              />
            </div>
          </div>
        )}
      </main>
      
      <footer className="max-w-4xl mx-auto px-4 mt-12 sm:mt-16 text-center pb-20">
        <p className="text-[10px] sm:text-[11px] text-slate-300 font-black tracking-[0.3em] uppercase mb-4">CTY TOOL</p>
        <p className="text-[9px] sm:text-[10px] text-slate-400 font-medium px-4 sm:px-16 leading-loose">
          此工具支援雙語混合辨識
        </p>
      </footer>
    </div>
  );
};

export default App;
