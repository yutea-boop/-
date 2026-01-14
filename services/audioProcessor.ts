
/**
 * 處理音訊裁切與轉換的工具 - 16kHz 辨識優化版
 */

export const TARGET_SAMPLE_RATE = 16000; // 語音辨識標準取樣率

/**
 * 將 AudioBuffer 轉換為標準 WAV Blob
 */
export function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numOfChan = buffer.numberOfChannels;
  const length = buffer.length * numOfChan * 2 + 44;
  const outBuffer = new ArrayBuffer(length);
  const view = new DataView(outBuffer);
  const channels = [];
  let i;
  let sample;
  let offset = 0;
  let pos = 0;

  const setUint16 = (data: number) => { view.setUint16(pos, data, true); pos += 2; };
  const setUint32 = (data: number) => { view.setUint32(pos, data, true); pos += 4; };

  // RIFF header
  setUint32(0x46464952); // "RIFF"
  setUint32(length - 8);
  setUint32(0x45564157); // "WAVE"
  
  // fmt chunk
  setUint32(0x20746d66); // "fmt "
  setUint32(16);
  setUint16(1); // PCM format
  setUint16(numOfChan);
  setUint32(buffer.sampleRate);
  setUint32(buffer.sampleRate * 2 * numOfChan);
  setUint16(numOfChan * 2);
  setUint16(16); // 16-bit
  
  // data chunk
  setUint32(0x61746164); // "data"
  setUint32(length - pos - 4);

  for (i = 0; i < buffer.numberOfChannels; i++) {
    channels.push(buffer.getChannelData(i));
  }

  while (pos < length) {
    for (i = 0; i < numOfChan; i++) {
      sample = Math.max(-1, Math.min(1, channels[i][offset]));
      sample = (0.5 + sample < 0 ? sample * 32768 : sample * 32767) | 0;
      view.setInt16(pos, sample, true);
      pos += 2;
    }
    offset++;
  }

  return new Blob([outBuffer], { type: 'audio/wav' });
}

/**
 * 提取音訊片段並進行 Resampling (16kHz) 與 Mono 轉換
 * 這是解決體積爆炸的關鍵步驟
 */
export async function extractRegion(
  audioBuffer: AudioBuffer, 
  start: number, 
  end: number
): Promise<AudioBuffer> {
  const duration = end - start;
  const frameCount = Math.floor(duration * TARGET_SAMPLE_RATE);
  
  // 使用 OfflineAudioContext 進行硬體加速的重取樣
  const offlineCtx = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);
  
  const source = offlineCtx.createBufferSource();
  source.buffer = audioBuffer;
  
  // 從 start 秒處開始播放，持續播放 duration 秒
  source.start(0, start, duration);
  source.connect(offlineCtx.destination);
  
  const renderedBuffer = await offlineCtx.startRendering();
  return renderedBuffer;
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64String = (reader.result as string).split(',')[1];
      resolve(base64String);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
