export interface RecordingMetadata {
  durationSeconds?: number;
  width?: number;
  height?: number;
  hasAudio: boolean;
  videoCodec?: string;
  audioCodec?: string;
  pixelFormat?: string;
  fastStart?: boolean;
  chapters: { title: string; startsAtSeconds: number }[];
}
