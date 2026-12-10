import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { link, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { VideoUploadEntity } from "../database/types";
import { ensureFastStartMp4 } from "./compress";
import { inspectPlaybackFormat, probeRecording } from "./probe";
import { chunkCount, sourceDigest, sourceDirectory } from "./source-chunks";
import { publishRecording, recordingDriver, stagingPath } from "./review";
import { cleanExpiredRecordingStaging } from "./staging-cleanup";

const leaseMs = 60_000;
const profile = "h264-crf24-yuv420p-v1";
type Segment = NonNullable<NonNullable<VideoUploadEntity["job"]>["segments"]>[string];
const rows = () => recordingDriver().withDatabase(db => Promise.resolve(db.collection<VideoUploadEntity>("video_uploads")));

async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

function ffmpeg(args: string[], signal: AbortSignal, update?: (seconds: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-v", "error", "-xerror", "-n", "-progress", "pipe:1", ...args,
    ], { signal, windowsHide: true, timeout: 25 * 60_000, maxBuffer: 2 * 1024 * 1024 },
    error => error ? reject(new Error("FFmpeg could not prepare or validate the recording.")) : resolve());
    let pending = "";
    child.stdout?.setEncoding("utf8").on("data", (data: string) => {
      pending += data;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const match = /^out_time_us=(\d+)/.exec(line);
        if (match) update?.(Number(match[1]) / 1_000_000);
      }
    });
  });
}

async function assembleSource(upload: VideoUploadEntity, directory: string, token: string, signal: AbortSignal) {
  const file = path.join(directory, "source.media");
  const existing = await stat(file).catch(() => null);
  if (existing?.size === upload.sizeBytes) return file;
  const temporary = path.join(directory, `${token}.source`);
  async function* verifiedChunks() {
    for (let index = 0; index < chunkCount(upload); index++) {
      signal.throwIfAborted();
      const chunk = await readFile(path.join(directory, String(index)));
      const expected = upload.chunks?.[index];
      if (!expected || chunk.length !== expected.bytes || sourceDigest(chunk) !== expected.sha256) {
        throw new Error("Saved source chunk failed verification.");
      }
      yield chunk;
    }
  }
  try {
    await pipeline(verifiedChunks(), createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal });
    if ((await stat(temporary)).size !== upload.sizeBytes) throw new Error("Assembled source length mismatch.");
    await createOnce(temporary, file);
    return file;
  } finally { await unlink(temporary).catch(() => undefined); }
}

async function createOnce(source: string, target: string) {
  try { await link(source, target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
}

async function validSegment(directory: string, segment: Segment | undefined, start: number, duration: number) {
  if (!segment || segment.start !== start || segment.duration !== duration || segment.profile !== profile ||
    !/^[a-f0-9-]{36}\.\d+\.mp4$/.test(segment.file)) return false;
  const file = path.join(directory, segment.file);
  return (await stat(file).catch(() => null))?.size === segment.bytes && (await digest(file)) === segment.sha256;
}

async function prepareRecording(upload: VideoUploadEntity, token: string, signal: AbortSignal) {
  const collection = await rows();
  const fenced = () => ({ id: upload.id, "job.token": token, "job.state": "running" as const, "job.leaseUntil": { $gt: new Date() } });
  const directory = sourceDirectory(upload.id);
  const source = await assembleSource(upload, directory, token, signal);
  const sourceType = upload.contentType;
  const media = await probeRecording(source, sourceType, signal);
  if (!media?.durationSeconds || !media.width || !media.height) throw new Error("The source has no readable video track or duration.");
  const total = media.durationSeconds;
  const segmentSetting = Number(process.env.VIDEO_SEGMENT_SECONDS ?? 60);
  const segmentSeconds = Number.isInteger(segmentSetting) && segmentSetting >= 1 && segmentSetting <= 120 ? segmentSetting : 60;
  if (Math.ceil(total / segmentSeconds) > 2_000) throw new Error("The recording is too long to process.");
  const demuxer = sourceType === "video/webm" ? "matroska" : "mov";
  const inputs = ["-protocol_whitelist", "file", "-f", demuxer];
  const files: string[] = [];
  for (let start = 0, index = 0; start < total; index++) {
    signal.throwIfAborted();
    const remaining = total - start;
    // MP4 track durations can extend past the last video frame. Keep a tiny tail in the preceding segment.
    const duration = remaining <= segmentSeconds + 0.25 ? remaining : segmentSeconds;
    const saved = upload.job?.segments?.[index];
    if (saved && await validSegment(directory, saved, start, duration)) {
      files.push(saved.file);
      start += duration;
      continue;
    }
    const name = `${token}.${index}.mp4`;
    const file = path.join(directory, name);
    let latestPercent = 0;
    await ffmpeg([...inputs, "-ss", String(start), "-accurate_seek", "-i", source, "-t", String(duration),
      "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p", file],
    signal, seconds => {
      const progress = Math.min(94, Math.floor(95 * (start + Math.min(seconds, duration)) / total));
      if (progress <= latestPercent) return;
      latestPercent = progress;
      void collection.updateOne(fenced(), { $max: { "job.progress": progress } }).catch(() => undefined);
    });
    const checked = await probeRecording(file, "video/mp4", signal);
    if (!checked?.durationSeconds || Math.abs(checked.durationSeconds - duration) > 0.25) throw new Error("Encoded segment duration failed verification.");
    const segment: Segment = { start, duration, profile, file: name, bytes: (await stat(file)).size, sha256: await digest(file) };
    const checkpoint = await collection.updateOne(fenced(), { $set: { [`job.segments.${index}`]: segment } });
    if (!checkpoint.matchedCount) throw new Error("Recording worker lease expired.");
    files.push(name);
    start += duration;
  }
  const list = path.join(directory, token + ".concat");
  await writeFile(list, files.map(file => `file '${file}'`).join("\n"), { flag: "wx", mode: 0o600 });
  const output = path.join(directory, token + ".final.mp4");
  // Keep one continuous audio encode to avoid inserting AAC priming at segment boundaries.
  await ffmpeg(["-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", list,
    ...inputs, "-i", source, "-map", "0:v:0", "-map", "1:a?", "-map_metadata", "1", "-map_chapters", "1",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", output], signal);
  let candidate = output;
  if (sourceType === "video/mp4" && (await stat(output)).size >= upload.sizeBytes) {
    const sourceFormat = await inspectPlaybackFormat(source, "video/mp4", signal);
    if (sourceFormat?.isBrowserPlayable) {
      candidate = source;
    } else if (sourceFormat?.needsFastStartRemux) {
      const faststartFile = path.join(directory, token + ".faststart.mp4");
      try {
        await ensureFastStartMp4(source, faststartFile, signal);
        if ((await stat(faststartFile)).size < (await stat(output)).size) {
          candidate = faststartFile;
        }
      } catch {
        // Keep the validated transcoded output if lossless faststart remux fails.
      }
    }
  }
  const result = await inspectPlaybackFormat(candidate, "video/mp4", signal);
  if (
    !result?.metadata.durationSeconds ||
    !result.isBrowserPlayable ||
    result.metadata.hasAudio !== media.hasAudio ||
    Math.abs(result.metadata.durationSeconds - total) > 0.5
  ) {
    throw new Error("Final recording duration, audio, or playback format failed verification.");
  }
  await ffmpeg(["-protocol_whitelist", "file", "-f", "mov", "-threads", "2", "-i", candidate,
    "-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"], signal);
  signal.throwIfAborted();
  if (!await collection.findOne(fenced(), { projection: { _id: 1 } })) throw new Error("Recording worker lease expired.");
  await createOnce(candidate, stagingPath(upload.id));
  const storedSizeBytes = (await stat(stagingPath(upload.id))).size;
  const staged = await collection.updateOne(fenced(), {
    $set: { status: "STAGED", contentType: "video/mp4", storedSizeBytes, "job.progress": 96,
      "job.state": "queued", "job.retryAt": new Date(), "job.attempts": 0 },
    $unset: { "job.token": "", "job.leaseUntil": "", "job.error": "" },
  });
  if (!staged.matchedCount) throw new Error("Recording worker lease expired.");
}

async function publishStagedRecording(upload: VideoUploadEntity, token: string, signal: AbortSignal) {
  const directory = sourceDirectory(upload.id);
  await publishRecording(upload, signal, undefined, token);
  // A successful publication is durable even if scratch cleanup is interrupted.
  for (const file of await readdir(directory).catch(() => [])) {
    await unlink(path.join(directory, file)).catch(() => undefined);
  }
  await rmdir(directory).catch(() => undefined);
}

type RecordingStage = "encode" | "publish";

export async function runNextRecording(stage: RecordingStage, shutdown?: AbortSignal) {
  shutdown?.throwIfAborted();
  const collection = await rows();
  const now = new Date();
  const token = randomUUID();
  const upload = await collection.findOneAndUpdate({ chunkSize: { $exists: true }, status: stage === "encode" ? "UPLOADING" : "STAGED", $or: [
    { "job.state": "queued", "job.retryAt": { $lte: now } },
    { "job.state": "running", "job.leaseUntil": { $lte: now } },
  ] }, { $set: { "job.state": "running", "job.token": token, "job.leaseUntil": new Date(now.getTime() + leaseMs) },
    $inc: { "job.attempts": 1 } }, { returnDocument: "after", sort: { createdAt: 1 } });
  if (!upload) return;

  const controller = new AbortController();
  const scope = { id: upload.id, "job.token": token, "job.state": "running" };
  const timer = setInterval(() => {
    const now = new Date();
    void collection.updateOne({ ...scope, "job.leaseUntil": { $gt: now } },
      { $set: { "job.leaseUntil": new Date(now.getTime() + leaseMs) } }).then(result => {
      if (!result.matchedCount) controller.abort();
    }, () => controller.abort());
  }, 15_000);
  try {
    const signal = shutdown ? AbortSignal.any([shutdown, controller.signal]) : controller.signal;
    const runStage = stage === "encode" ? prepareRecording : publishStagedRecording;
    await runStage(upload, token, signal);
  } catch (error) {
    if (shutdown?.aborted) return;
    const attempts = upload.job?.attempts ?? 1;
    await collection.updateOne(scope,
      { $set: { "job.state": attempts >= 3 ? "failed" : "queued", "job.retryAt": new Date(Date.now() + 15_000),
        "job.error": error instanceof Error ? error.message : "Recording processing interrupted." },
        $unset: { "job.token": "", "job.leaseUntil": "" } });
  } finally { clearInterval(timer); }
}

export function startRecordingWorker() {
  const key = Symbol.for("thinkova.recording-worker");
  const timers = globalThis as typeof globalThis & Record<symbol, NodeJS.Timeout>;
  if (timers[key]) return;
  const configured = process.env.RECORDING_WORKER_STAGE ?? "all";
  if (configured !== "all" && configured !== "encode" && configured !== "publish") {
    console.error("Invalid RECORDING_WORKER_STAGE. Use all, encode, or publish.");
    return;
  }
  const stages: RecordingStage[] = configured === "all" ? ["encode", "publish"] : [configured];
  const active = new Set<RecordingStage>();
  let nextCleanup = 0;
  let cleaning = false;
  timers[key] = setInterval(() => {
    if (!cleaning && Date.now() >= nextCleanup) {
      cleaning = true;
      nextCleanup = Date.now() + 60_000;
      void cleanExpiredRecordingStaging()
        .catch(() => console.error("Recording staging cleanup failed."))
        .finally(() => { cleaning = false; });
    }
    for (const stage of stages) {
      if (active.has(stage)) continue;
      active.add(stage);
      void runNextRecording(stage)
        .catch(() => console.error("Recording worker could not poll MongoDB."))
        .finally(() => active.delete(stage));
    }
  }, 5_000);
  timers[key].unref();
}
