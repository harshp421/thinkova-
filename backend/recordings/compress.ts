import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
let encoding = false;

/** Keep the original MP4 when the playback copy would increase storage. */
export async function smallerMp4(input: string, output: string, signal: AbortSignal) {
  if (encoding) throw new Error("The video encoder is busy. Retry the upload shortly.");
  encoding = true;
  try {
    await run(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror", "-n",
      "-protocol_whitelist", "file", "-f", "mov", "-threads", "2", "-i", input,
      "-map", "0:v:0", "-map", "0:a?", "-map", "0:s?", "-c:s", "copy",
      "-filter_threads", "1", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "2", "-preset", "veryfast",
      "-crf", "24", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "mp4", output,
    ], { signal, timeout: 25 * 60_000, windowsHide: true });
    return (await stat(output)).size < (await stat(input)).size ? output : input;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("The backend needs FFmpeg to prepare MP4 recordings.");
    throw new Error("The backend could not prepare this MP4 for playback.");
  } finally { encoding = false; }
}
