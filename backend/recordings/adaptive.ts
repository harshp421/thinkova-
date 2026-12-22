import type { VideoUploadEntity } from "../database/types";
import { readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { availableParallelism } from "node:os";
import { getAzureVideoProperties, type AzureBlobConfig } from "../lib/video-storage";
import { transferRecordingBlocks } from "./azure-blocks";

export type Track = NonNullable<VideoUploadEntity["renditions"]>[number];

export function adaptiveDurationLimit() {
  const configured = Number(process.env.RECORDING_ADAPTIVE_MAX_SECONDS ?? 1200);
  return Number.isFinite(configured) && configured >= 0 ? configured : 1200;
}
export const trackBlob = (name: string, h: number) => name + ".hls-" + h + ".ts";
export function trackFile(dir: string, t: Track) {
  if (!/^[a-f0-9-]{36}\.\d+\.ts$/.test(t.file)) throw Error("Invalid rendition file");
  return path.join(dir, t.file);
}

// Each quality uses one private block blob. Aligned four-second IDRs let HLS clients
// switch at byte-range boundaries without issuing a separate blob per segment.
export async function encodeTracks(
  input: string,
  dir: string,
  token: string,
  height: number,
  duration: number,
  signal: AbortSignal,
  encode: (args: string[], signal: AbortSignal, progress?: (info: { seconds?: number; frame?: number }) => void) => Promise<void>,
  onProgress?: (fraction: number) => void,
) {
  const tracks: Track[] = [];
  const top = Math.min(720, Math.floor(height / 2) * 2);
  if (top < 2) return tracks;
  const heights = [...new Set([240, 360, top].filter((n) => n <= top))];
  const requested = Number(process.env.RECORDING_ADAPTIVE_CONCURRENCY || (availableParallelism() >= 4 ? 2 : 1));
  const concurrency = Number.isInteger(requested) && requested >= 1 && requested <= 3 ? requested : 1;
  const progress = heights.map(() => 0);
  function report(index: number, fraction: number) {
    progress[index] = Math.max(progress[index] || 0, fraction);
    onProgress?.(progress.reduce((sum, value) => sum + value, 0) / heights.length);
  }
  async function encodeTrack(h: number, index: number) {
    const kbps = h <= 240 ? 220 : h <= 360 ? 500 : h <= 540 ? 900 : 1650;
    const file = token + "." + h + ".ts";
    const media = path.join(dir, file);
    const playlist = media + ".m3u8";
    await encode(
      [
        "-protocol_whitelist",
        "file",
        "-f",
        "mov",
        "-threads",
        "2",
        "-i",
        input,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-filter_threads",
        "1",
        "-vf",
        "scale=-2:" + h + ",fps=24",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "veryfast",
        "-threads",
        "2",
        "-g",
        "96",
        "-sc_threshold",
        "0",
        "-b:v",
        kbps + "k",
        "-maxrate",
        kbps + "k",
        "-bufsize",
        2 * kbps + "k",
        "-c:a",
        "aac",
        "-ac",
        "1",
        "-ar",
        "48000",
        "-b:a",
        "64k",
        "-f",
        "hls",
        "-hls_time",
        "4",
        "-hls_list_size",
        "0",
        "-hls_playlist_type",
        "vod",
        "-hls_flags",
        "single_file+independent_segments",
        "-hls_segment_filename",
        media,
        playlist,
      ],
      signal,
      info => {
        if (info.seconds !== undefined) report(index, Math.min(1, info.seconds / duration));
      },
    );
    const text = await readFile(playlist, "utf8");
    const size = (await stat(media)).size;
    let offset = 0,
      seconds = 0,
      peak = 0;
    const ranges: [number, number][] = [];
    for (const m of text.matchAll(/#EXTINF:([\d.]+),\s*#EXT-X-BYTERANGE:(\d+)@(\d+)/g)) {
      const time = Number(m[1]),
        bytes = Number(m[2]);
      if (Number(m[3]) !== offset || !(time > 0) || !bytes) throw Error("Invalid adaptive segment");
      ranges.push([time, bytes]);
      offset += bytes;
      seconds += time;
      if (time >= 1) peak = Math.max(peak, (bytes * 8) / time);
    }
    if (
      !ranges.length ||
      size !== offset ||
      Math.abs(seconds - duration) > 1 ||
      !text.includes("#EXT-X-ENDLIST")
    )
      throw Error("Adaptive recording verification failed");
    await unlink(playlist);
    report(index, 1);
    return { height: h, file, size, bandwidth: Math.ceil(Math.max((kbps + 90) * 1000, peak)), ranges };
  }
  for (let index = 0; index < heights.length; index += concurrency) {
    const results = await Promise.allSettled(heights.slice(index, index + concurrency).map((height, offset) => encodeTrack(height, index + offset)));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      tracks.push(result.value);
    }
  }
  return tracks;
}

export async function publishTracks(
  config: AzureBlobConfig,
  upload: VideoUploadEntity,
  dir: string,
  signal: AbortSignal,
) {
  for (const track of upload.renditions || []) {
    const name = trackBlob(upload.blobName, track.height);
    let info = await getAzureVideoProperties(config, name);
    if (!info) {
      await transferRecordingBlocks(config, name, trackFile(dir, track), track.size, "video/mp2t", signal, undefined, 3);
      info = await getAzureVideoProperties(config, name);
    }
    if (!info?.etag || info.sizeBytes !== track.size || info.contentType !== "video/mp2t")
      throw Error("Azure rendition verification failed");
  }
}

export function mediaPlaylist(track: Track, src: string) {
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:4",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-TARGETDURATION:" + Math.ceil(track.ranges.reduce((max, [s]) => Math.max(max, s), 0)),
    "#EXT-X-MEDIA-SEQUENCE:0",
  ];
  let start = 0;
  for (const [time, length] of track.ranges) {
    lines.push("#EXTINF:" + time + ",", "#EXT-X-BYTERANGE:" + length + "@" + start, src);
    start += length;
  }
  return [...lines, "#EXT-X-ENDLIST", ""].join("\n");
}
