import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { promisify } from "node:util";
import type { RecordingMetadata } from "@shared/types/recording-metadata";

const run = promisify(execFile);

type ProbeResult = {
  format?: { duration?: string; format_name?: string };
  streams?: {
    codec_type: string;
    codec_name?: string;
    profile?: string;
    pix_fmt?: string;
    width?: number;
    height?: number;
    disposition?: { attached_pic?: number };
  }[];
  chapters?: { start_time?: string; tags?: { title?: string } }[];
};

export interface PlaybackFormatInspection {
  metadata: RecordingMetadata;
  isBrowserPlayable: boolean;
  needsFastStartRemux: boolean;
  issues: string[];
}

export async function isMp4FastStart(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const fileSize = (await handle.stat()).size;
    const header = Buffer.alloc(16);
    let offset = 0;
    let moovOffset: number | null = null;
    let mdatOffset: number | null = null;

    for (let box = 0; box < 256 && offset + 8 <= fileSize; box++) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) break;
      const size32 = header.readUInt32BE(0);
      const type = header.toString("ascii", 4, 8);
      if (type === "moov" && moovOffset === null) moovOffset = offset;
      if (type === "mdat" && mdatOffset === null) mdatOffset = offset;
      if (moovOffset !== null && mdatOffset !== null) break;

      let boxSize: number;
      if (size32 === 0) {
        boxSize = fileSize - offset;
      } else if (size32 === 1) {
        if (bytesRead < 16) break;
        const large = Number(header.readBigUInt64BE(8));
        if (!Number.isSafeInteger(large) || large < 16) break;
        boxSize = large;
      } else if (size32 < 8) {
        break;
      } else {
        boxSize = size32;
      }

      if (boxSize <= 0 || offset + boxSize > fileSize) break;
      offset += boxSize;
    }

    return moovOffset !== null && (mdatOffset === null || moovOffset < mdatOffset);
  } finally {
    await handle.close();
  }
}

export async function inspectPlaybackFormat(
  file: string,
  contentType: string,
  signal: AbortSignal
): Promise<PlaybackFormatInspection | undefined> {
  try {
    const { stdout } = await run(process.env.FFPROBE_PATH || "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file", "-f", contentType === "video/webm" ? "matroska" : "mov",
      "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,profile,pix_fmt,width,height:stream_disposition=attached_pic:chapter=start_time:chapter_tags=title",
      "-of", "json", "-i", file,
    ], { timeout: 15_000, maxBuffer: 256 * 1024, windowsHide: true, signal });
    const result: ProbeResult = JSON.parse(stdout);
    const video = result.streams?.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video) return undefined;
    const audio = result.streams?.find(stream => stream.codec_type === "audio");
    const hasAudio = Boolean(audio);
    const duration = Number(result.format?.duration);
    const videoCodec = video.codec_name?.toLowerCase();
    const audioCodec = audio?.codec_name?.toLowerCase();
    const pixelFormat = video.pix_fmt?.toLowerCase();
    const fastStart = contentType === "video/webm" ? undefined : await isMp4FastStart(file).catch(() => false);

    const chapters = (result.chapters ?? []).flatMap(chapter => {
      const title = chapter.tags?.title?.trim().slice(0, 120);
      const startsAtSeconds = Number(chapter.start_time);
      return title && Number.isFinite(startsAtSeconds) && startsAtSeconds >= 0
        ? [{ title, startsAtSeconds }]
        : [];
    }).slice(0, 30);

    const metadata: RecordingMetadata = {
      ...(Number.isFinite(duration) && duration > 0 ? { durationSeconds: duration } : {}),
      ...(video.width && video.height ? { width: video.width, height: video.height } : {}),
      hasAudio,
      ...(videoCodec ? { videoCodec } : {}),
      ...(audioCodec ? { audioCodec } : {}),
      ...(pixelFormat ? { pixelFormat } : {}),
      ...(fastStart !== undefined ? { fastStart } : {}),
      chapters,
    };

    const issues: string[] = [];
    let needsFastStartRemux = false;

    if (contentType === "video/quicktime") {
      issues.push("MOV container requires MP4 normalization for cross-browser playback.");
    } else if (contentType === "video/mp4") {
      if (videoCodec !== "h264") {
        issues.push(`Unsupported MP4 video codec (${videoCodec || "unknown"}); expected h264.`);
      }
      if (pixelFormat !== "yuv420p") {
        issues.push(`Unsupported pixel format (${pixelFormat || "unknown"}); expected yuv420p.`);
      }
      if (hasAudio && audioCodec !== "aac" && audioCodec !== "mp3") {
        issues.push(`Unsupported MP4 audio codec (${audioCodec || "unknown"}); expected aac or mp3.`);
      }
      const codecsPlayable = issues.length === 0;
      if (!fastStart) {
        issues.push("MP4 moov atom is not before mdat (requires +faststart for CDN byte-range seeking).");
      }
      needsFastStartRemux = codecsPlayable && !fastStart;
    } else if (contentType === "video/webm") {
      if (!videoCodec || !["vp8", "vp9", "av1"].includes(videoCodec)) {
        issues.push(`Unsupported WebM video codec (${videoCodec || "unknown"}).`);
      }
      if (hasAudio && (!audioCodec || !["opus", "vorbis"].includes(audioCodec))) {
        issues.push(`Unsupported WebM audio codec (${audioCodec || "unknown"}).`);
      }
    } else {
      issues.push(`Unsupported video content type (${contentType}).`);
    }

    return {
      metadata,
      isBrowserPlayable: issues.length === 0,
      needsFastStartRemux,
      issues,
    };
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function probeRecording(file: string, contentType: string, signal: AbortSignal): Promise<RecordingMetadata | undefined> {
  return (await inspectPlaybackFormat(file, contentType, signal))?.metadata;
}
