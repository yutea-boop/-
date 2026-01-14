
export interface TranscriptionResult {
  text: string;
  language: 'zh-TW' | 'en' | 'mixed';
  confidence?: number;
}

export enum AppStatus {
  IDLE = 'IDLE',
  DECODING = 'DECODING',
  PREVIEW = 'PREVIEW',
  TRANSCRIBING = 'TRANSCRIBING',
  SUCCESS = 'SUCCESS',
  ERROR = 'ERROR'
}
