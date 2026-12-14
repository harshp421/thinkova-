import { execFile } from "node:child_process";
import { rename, stat, unlink } from "node:fs/promises";
import { promisify } from "node:util";
import { inspectPlaybackFormat } from "./probe";

const run = promisify(execFile);
let encoding = false;
const waiting: (() => void)[] = [];

async function acquireEncoder(signal: AbortSignal) {
  signal.throwIfAborted();
  if (!encoding) {
    encoding = true;
    return;
  }
  if (waiting.length >= 4) throw new Error("The video encoder queue is full. Retry the upload shortly.");
  await new Promise<void>((resolve, reject) => {
    const start = () => {
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      const index = waiting.indexOf(start);
      if (index !== -1) waiting.splice(index, 1);
      reject(signal.reason);
    };
    waiting.push(start);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

/** Losslessly relocate the MP4 moov atom before mdat so byte-range seeking starts immediately. */
export async function ensureFastStartMp4(input: string, output: string, signal: AbortSignal): Promise<string> {
  await run(process.env.FFMPEG_PATH || "ffmpeg", [
    "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-n",
    "-protocol_whitelist", "file", "-f", "mov", "-i", input,
    "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "0", "-map_chapters", "0", "-c", "copy",
    "-movflags", "+faststart", "-f", "mp4", output,
  ], { signal, timeout: 5 * 60_000, windowsHide: true });
  return output;
}

/** Keep the original MP4 only when it is smaller and already browser-playable with faststart metadata. */
export async function smallerMp4(input: string, output: string, signal: AbortSignal, sourceContentType = "video/mp4") {
  await acquireEncoder(signal);
  const fastStartTemp = output + ".faststart.mp4";
  try {
    await run(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-n",
      "-protocol_whitelist", "file", "-f", "mov", "-threads", "2", "-i", input,
      "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "0", "-map_chapters", "0",
      "-filter_threads", "1", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast",
      "-crf", "24", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "mp4", output,
    ], { signal, timeout: 25 * 60_000, windowsHide: true });

    const outputSize = (await stat(output)).size;
    const inputSize = (await stat(input)).size;
    if (outputSize < inputSize) return output;

    const inspection = await inspectPlaybackFormat(input, sourceContentType, signal);
    if (inspection?.isBrowserPlayable) return input;

    if (inspection?.needsFastStartRemux) {
      try {
        await ensureFastStartMp4(input, fastStartTemp, signal);
        if ((await stat(fastStartTemp)).size < outputSize) {
          await unlink(output).catch(() => undefined);
          await rename(fastStartTemp, output);
        }
      } catch {
        // Keep the re-encoded faststart MP4 in output if lossless remux fails.
      } finally {
        await unlink(fastStartTemp).catch(() => undefined);
      }
    }

    return output;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("The backend needs FFmpeg to prepare MP4 recordings.");
    throw new Error("The backend could not prepare this MP4 for playback.");
  } finally {
    await unlink(fastStartTemp).catch(() => undefined);
    const next = waiting.shift();
    if (next) next();
    else encoding = false;
  }
}
