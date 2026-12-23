import { execFile, spawn } from "node:child_process";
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
    duration?: string;
    avg_frame_rate?: string;
    r_frame_rate?: string;
    tags?: { DURATION?: string; duration?: string };
    disposition?: { attached_pic?: number };
  }[];
  chapters?: { start_time?: string; tags?: { title?: string } }[];
};

export interface PlaybackFormatInspection {
  metadata: RecordingMetadata;
  isBrowserPlayable: boolean;
  needsFastStartRemux: boolean;
  issues: string[];
  videoDurationSeconds?: number;
  audioDurationSeconds?: number;
  frameRate?: number;
  hasContainerDuration: boolean;
}

function parseDurationSeconds(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(trimmed);
  if (!match) return undefined;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let fps: number;
  if (trimmed.includes("/")) {
    const [numStr, denStr] = trimmed.split("/");
    const num = Number(numStr);
    const den = Number(denStr);
    if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return undefined;
    fps = num / den;
  } else {
    fps = Number(trimmed);
  }
  return Number.isFinite(fps) && fps >= 10 && fps <= 120 ? fps : undefined;
}

function probePacketDuration(
  file: string,
  demuxer: string,
  streamSelector: "v:0" | "a:0",
  signal: AbortSignal
): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.env.FFPROBE_PATH || "ffprobe", [
      "-v", "error", "-protocol_whitelist", "file", "-f", demuxer,
      "-select_streams", streamSelector, "-show_entries", "packet=pts_time,duration_time",
      "-of", "csv=p=0", "-i", file,
    ], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, signal });

    const timeout = setTimeout(() => child.kill(), 60_000);
    let pending = "";
    let maxEnd = 0;
    const processLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const [ptsRaw, durRaw] = trimmed.split(",");
      const pts = Number(ptsRaw);
      if (!Number.isFinite(pts) || pts < 0) return;
      const dur = Number(durRaw);
      const end = pts + (Number.isFinite(dur) && dur > 0 ? dur : 0);
      if (end > maxEnd) maxEnd = end;
    };

    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    });

    child.on("error", err => {
      clearTimeout(timeout);
      if (signal.aborted) reject(signal.reason);
      else if ((err as NodeJS.ErrnoException).name === "AbortError") reject(err);
      else resolve(undefined);
    });

    child.on("close", code => {
      clearTimeout(timeout);
      if (pending) processLine(pending);
      if (signal.aborted) reject(signal.reason);
      else resolve(code === 0 && maxEnd > 0 ? maxEnd : undefined);
    });
  });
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
      "-show_entries", "format=duration,format_name:stream=codec_type,codec_name,profile,pix_fmt,width,height,duration,avg_frame_rate,r_frame_rate:stream_tags=DURATION:stream_disposition=attached_pic:chapter=start_time:chapter_tags=title",
      "-of", "json", "-i", file,
    ], { timeout: 15_000, maxBuffer: 256 * 1024, windowsHide: true, signal });
    const result: ProbeResult = JSON.parse(stdout);
    const video = result.streams?.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
    if (!video) return undefined;
    const audio = result.streams?.find(stream => stream.codec_type === "audio");
    const hasAudio = Boolean(audio);
    const formatDuration = parseDurationSeconds(result.format?.duration);
    const hasContainerDuration = formatDuration !== undefined;
    let videoDurationSeconds = parseDurationSeconds(video.duration) ??
      parseDurationSeconds(video.tags?.DURATION ?? video.tags?.duration);
    let audioDurationSeconds = audio
      ? (parseDurationSeconds(audio.duration) ?? parseDurationSeconds(audio.tags?.DURATION ?? audio.tags?.duration))
      : undefined;
    if (!hasContainerDuration && contentType === "video/webm") {
      if (videoDurationSeconds === undefined) {
        videoDurationSeconds = await probePacketDuration(file, "matroska", "v:0", signal);
      }
      if (hasAudio && audioDurationSeconds === undefined) {
        audioDurationSeconds = await probePacketDuration(file, "matroska", "a:0", signal);
      }
    }
    const maxTrackDuration = Math.max(videoDurationSeconds ?? 0, audioDurationSeconds ?? 0);
    const duration = formatDuration ?? (maxTrackDuration > 0 ? maxTrackDuration : undefined);
    const avgFps = parseFrameRate(video.avg_frame_rate);
    const realFps = parseFrameRate(video.r_frame_rate);
    const frameRate = (avgFps !== undefined && avgFps <= 60 ? avgFps : undefined) ??
      (realFps !== undefined && realFps <= 60 ? realFps : undefined);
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
      ...(duration !== undefined && duration > 0 ? { durationSeconds: duration } : {}),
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
      videoDurationSeconds,
      audioDurationSeconds,
      frameRate,
      hasContainerDuration,
    };
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

export async function probeRecording(file: string, contentType: string, signal: AbortSignal): Promise<RecordingMetadata | undefined> {
  return (await inspectPlaybackFormat(file, contentType, signal))?.metadata;
}
