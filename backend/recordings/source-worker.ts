import { adaptiveDurationLimit, encodeTracks, type Track } from "./adaptive";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, link, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { VideoUploadEntity } from "../database/types";
import { ensureFastStartMp4 } from "./compress";
import { inspectPlaybackFormat, probeRecording } from "./probe";
import { chunkCount, readVerifiedSourceChunk, sourceDirectory } from "./source-chunks";
import { publishRecording, recordingDriver, stagingPath } from "./review";
import { recordingFailure } from "./job-failure";
import { cleanExpiredRecordingStaging } from "./staging-cleanup";
import { processRecordingDeletions } from "./delete";

const leaseMs = 60_000;
const profile = "h264-crf24-yuv420p-v2";
type Segment = NonNullable<NonNullable<VideoUploadEntity["job"]>["segments"]>[string];
const rows = () => recordingDriver().withDatabase(db => Promise.resolve(db.collection<VideoUploadEntity>("video_uploads")));

async function digest(file: string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

function ffmpeg(args: string[], signal: AbortSignal, update?: (info: { seconds?: number; frame?: number }) => void) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", [
      "-nostdin", "-v", "error", "-xerror", "-n", "-progress", "pipe:1", ...args,
    ], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, signal });

    let settled = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 25 * 60_000);

    let pending = "";
    let stderr = "";
    const parseLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const timeMatch = /^out_time_us=(\d+)$/.exec(trimmed);
      if (timeMatch) {
        update?.({ seconds: Number(timeMatch[1]) / 1_000_000 });
        return;
      }
      const frameMatch = /^frame=(\d+)$/.exec(trimmed);
      if (frameMatch) {
        update?.({ frame: Number(frameMatch[1]) });
      }
    };

    child.stdout?.setEncoding("utf8").on("data", (data: string) => {
      pending += data;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) parseLine(line);
    });

    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
    });

    child.on("error", err => {
      clearTimeout(timeout);
      if (settled) return;
      settled = true;
      if (signal.aborted) reject(signal.reason);
      else reject(new Error(err.message || "FFmpeg could not prepare or validate the recording."));
    });

    child.on("close", code => {
      clearTimeout(timeout);
      if (pending) parseLine(pending);
      if (settled) return;
      settled = true;
      if (signal.aborted) reject(signal.reason);
      else if (timedOut || code !== 0) {
        reject(new Error(stderr.trim() || "FFmpeg could not prepare or validate the recording."));
      } else {
        resolve();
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
      yield await readVerifiedSourceChunk(upload, directory, index);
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
  // Preserve group access when the encoder and publisher run as separate accounts.
  if (process.platform !== "win32" && ((await stat(path.dirname(target))).mode & 0o2000) !== 0 &&
    ((await stat(source)).mode & 0o777) !== 0o660) {
    await chmod(source, 0o660);
  }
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
  let latestPercent = upload.job?.progress ?? 0;
  const reportProgress = (percent: number) => {
    const clamped = Math.min(95, Math.max(0, Math.floor(percent)));
    if (clamped <= latestPercent) return;
    latestPercent = clamped;
    void collection.updateOne(fenced(), { $max: { "job.progress": clamped }, $set: { "job.updatedAt": new Date() } }).catch(() => undefined);
  };
  const phase = (value: NonNullable<NonNullable<VideoUploadEntity["job"]>["phase"]>) =>
    collection.updateOne(fenced(), { $set: { "job.phase": value, "job.updatedAt": new Date() } });
  await phase("assembling");
  const directory = sourceDirectory(upload.id);
  const source = await assembleSource(upload, directory, token, signal);
  const sourceType = upload.contentType;
  let workingSource = source;
  let sourceInspection = await inspectPlaybackFormat(workingSource, sourceType, signal);
  if (sourceType === "video/webm" && sourceInspection && !sourceInspection.hasContainerDuration) {
    const indexed = path.join(directory, "source.indexed.webm");
    const existingIndexed = await stat(indexed).catch(() => null);
    if (!existingIndexed || existingIndexed.size <= 0) {
      const tempIndexed = path.join(directory, `${token}.indexed.webm`);
      try {
        await ffmpeg([
          "-protocol_whitelist", "file", "-f", "matroska", "-i", source,
          "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-f", "matroska", tempIndexed,
        ], signal);
        await createOnce(tempIndexed, indexed);
      } finally {
        await unlink(tempIndexed).catch(() => undefined);
      }
    }
    workingSource = indexed;
    sourceInspection = await inspectPlaybackFormat(workingSource, "video/webm", signal);
  }
  const media = sourceInspection?.metadata;
  const containerTotal = media?.durationSeconds;
  const videoTotal = sourceInspection?.videoDurationSeconds ?? containerTotal;
  const audioTotal = sourceInspection?.audioDurationSeconds;
  if (!videoTotal || videoTotal <= 0 || !media?.width || !media.height) {
    throw new Error("The source has no readable video track or duration.");
  }
  const expectedFinalDuration = Math.max(videoTotal, audioTotal ?? 0, containerTotal ?? 0);
  // Preserve a compatible MP4 regardless of bitrate or resolution. An in-progress
  // transcode with saved checkpoints still resumes its original encoding path.
  let candidate: string | undefined;
  if (sourceType === "video/mp4" &&
    !Object.keys(upload.job?.segments || {}).length && (sourceInspection?.isBrowserPlayable || sourceInspection?.needsFastStartRemux)) {
    candidate = sourceInspection.isBrowserPlayable
      ? source
      : await ensureFastStartMp4(source, path.join(directory, token + ".direct-faststart.mp4"), signal);
  }
  const passthrough = candidate !== undefined;
  if (candidate) {
    reportProgress(88);
  } else {
    await phase("encoding");
    const segmentSetting = Number(process.env.VIDEO_SEGMENT_SECONDS ?? 60);
    const segmentSeconds = Number.isInteger(segmentSetting) && segmentSetting >= 1 && segmentSetting <= 120 ? segmentSetting : 60;
    if (Math.ceil(videoTotal / segmentSeconds) > 2_000) throw new Error("The recording is too long to process.");
    const targetFps = Math.max(15, Math.min(60, Math.round(sourceInspection?.frameRate ?? 24)));
    const demuxer = sourceType === "video/webm" ? "matroska" : "mov";
    const inputs = ["-protocol_whitelist", "file", "-f", demuxer];
    const files: string[] = [];
    for (let start = 0, index = 0; start < videoTotal; index++) {
      signal.throwIfAborted();
      const remaining = videoTotal - start;
      // MP4 track durations can extend past the last video frame. Keep a tiny tail in the preceding segment.
      const isFinal = remaining <= segmentSeconds + 0.25;
      const duration = isFinal ? remaining : segmentSeconds;
      const saved = upload.job?.segments?.[index];
      if (saved && await validSegment(directory, saved, start, duration)) {
        files.push(saved.file);
        start += duration;
        reportProgress(88 * start / videoTotal);
        continue;
      }
      const name = `${token}.${index}.mp4`;
      const file = path.join(directory, name);
      await ffmpeg([
        ...inputs, "-ss", String(start), "-accurate_seek", "-i", workingSource,
        ...(!isFinal ? ["-frames:v", String(Math.round(duration * targetFps))] : []),
        "-map", "0:v:0", "-an", "-filter_threads", "1", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-fps_mode", "cfr", "-r", String(targetFps), "-video_track_timescale", "90000", "-avoid_negative_ts", "make_zero",
        "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p", file,
      ], signal, info => {
        const elapsed = info.seconds ?? (info.frame !== undefined ? info.frame / targetFps : undefined);
        if (elapsed !== undefined) {
          reportProgress(88 * (start + Math.min(elapsed, duration)) / videoTotal);
        }
      });
      const checked = await probeRecording(file, "video/mp4", signal);
      const finalMax = Math.max(duration, index === 0 ? expectedFinalDuration : duration);
      const finalTolerance = sourceType === "video/webm" ? 2.5 : 1.0;
      const segmentOk = isFinal
        ? Boolean(
            checked?.durationSeconds &&
              checked.durationSeconds >= Math.max(0.04, duration - finalTolerance) &&
              checked.durationSeconds <= finalMax + finalTolerance,
          )
        : Boolean(checked?.durationSeconds && Math.abs(checked.durationSeconds - duration) <= 0.25);
      if (!segmentOk) {
        await unlink(file).catch(() => undefined);
        throw new Error("Encoded segment duration failed verification.");
      }
      const segment: Segment = { start, duration, profile, file: name, bytes: (await stat(file)).size, sha256: await digest(file) };
      const segmentPercent = Math.min(88, Math.floor(88 * (start + duration) / videoTotal));
      latestPercent = Math.max(latestPercent, segmentPercent);
      const checkpoint = await collection.updateOne(fenced(), {
        $set: { [`job.segments.${index}`]: segment },
        $max: { "job.progress": segmentPercent },
      });
      if (!checkpoint.matchedCount) throw new Error("Recording worker lease expired.");
      files.push(name);
      start += duration;
    }
    const list = path.join(directory, token + ".concat");
    await writeFile(list, files.map(file => `file '${file}'`).join("\n"), { flag: "wx", mode: 0o600 });
    const output = path.join(directory, token + ".final.mp4");
    // Keep one continuous audio encode to avoid inserting AAC priming at segment boundaries.
    await ffmpeg([
      "-protocol_whitelist", "file", "-f", "concat", "-safe", "1", "-i", list,
      ...inputs, "-i", workingSource, "-map", "0:v:0", "-map", "1:a?", "-map_metadata", "1", "-map_chapters", "1",
      "-c:v", "copy",
      ...(media.hasAudio ? ["-af", "aresample=async=1:first_pts=0", "-c:a", "aac", "-b:a", "96k"] : ["-an"]),
      "-movflags", "+faststart", output,
    ], signal, info => {
      const elapsed = info.seconds ?? (info.frame !== undefined ? info.frame / targetFps : undefined);
      if (elapsed !== undefined) {
        reportProgress(88 + 2 * Math.min(elapsed, expectedFinalDuration) / expectedFinalDuration);
      }
    });
    candidate = output;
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
  }
  await phase("validating");
  const result = await inspectPlaybackFormat(candidate, "video/mp4", signal);
  const durationTolerance = sourceType === "video/webm" ? 2.5 : 0.75;
  if (
    !result?.metadata.durationSeconds ||
    !result.isBrowserPlayable ||
    result.metadata.hasAudio !== media.hasAudio ||
    Math.abs(result.metadata.durationSeconds - expectedFinalDuration) > durationTolerance
  ) {
    throw new Error("Final recording duration, audio, or playback format failed verification.");
  }
  reportProgress(90);
  await ffmpeg(["-protocol_whitelist", "file", "-f", "mov", "-threads", "2", "-i", candidate,
    "-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"], signal, info => {
      if (info.seconds !== undefined) reportProgress(90 + 2 * Math.min(info.seconds, expectedFinalDuration) / expectedFinalDuration);
    });
  signal.throwIfAborted();
  if (!await collection.findOne(fenced(), { projection: { _id: 1 } })) throw new Error("Recording worker lease expired.");
  await createOnce(candidate, stagingPath(upload.id));
  const storedSizeBytes = (await stat(stagingPath(upload.id))).size;
  let renditions: Track[] = [];
  if (!passthrough && result.metadata.durationSeconds <= adaptiveDurationLimit()) {
    await phase("adaptive");
    const adaptiveDeadline = AbortSignal.timeout(5 * 60_000);
    try {
      renditions = await encodeTracks(stagingPath(upload.id), directory, token, result.metadata.height || 0,
        result.metadata.durationSeconds, AbortSignal.any([signal, adaptiveDeadline]), ffmpeg,
        fraction => reportProgress(92 + 3 * fraction));
    } catch (error) {
      signal.throwIfAborted();
      console.warn("Adaptive recording encoding failed. Continuing with the validated MP4.", upload.id,
        adaptiveDeadline.aborted ? "time limit reached" : error instanceof Error ? error.message : "unknown error");
    }
  }
  const staged = await collection.updateOne(fenced(), {
    $set: { status: "STAGED", renditions, contentType: "video/mp4", storedSizeBytes, "job.progress": 96, "job.phase": "uploading", "job.updatedAt": new Date(),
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

export async function runNextRecording(stage: RecordingStage, shutdown?: AbortSignal, recordingId?: string) {
  shutdown?.throwIfAborted();
  const collection = await rows();
  const now = new Date();
  const token = randomUUID();
  const upload = await collection.findOneAndUpdate({ ...(recordingId ? { id: recordingId } : {}),
    chunkSize: { $exists: true }, status: stage === "encode" ? "UPLOADING" : "STAGED", $or: [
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
    // A database outage or a lost heartbeat is not an encoding failure.
    // Only the owner of this lease may requeue the job.
    if (controller.signal.aborted || isStorageInterruption(error)) {
      await collection.updateOne(scope, {
        $set: { "job.state": "queued", "job.retryAt": new Date(Date.now() + 30_000) },
        $inc: { "job.attempts": -1 },
        $unset: { "job.token": "", "job.leaseUntil": "" },
      });
      return;
    }
    const attempts = upload.job?.attempts ?? 1;
    const message = error instanceof Error ? error.message : "Recording processing interrupted.";
    const state = attempts >= 3 ? "failed" : "queued";
    const updated = await collection.findOneAndUpdate(scope,
      { $set: { "job.state": state, "job.retryAt": new Date(Date.now() + 15_000),
        "job.error": message, "job.updatedAt": new Date() },
        $unset: { "job.token": "", "job.leaseUntil": "" } }, { returnDocument: "after" });
    if (updated && state === "failed") {
      console.error("[Recording worker] Job failed", { recordingId: upload.id, stage, reason: recordingFailure(updated) });
    }
  } finally { clearInterval(timer); }
}

export function isStorageInterruption(error: unknown) {
  return error instanceof Error && (
    /^Mongo(Network|ServerSelection|TopologyClosed|PoolCleared|NotConnected|OperationTimeout)/.test(error.name)
    || error.message.startsWith("[MongoDatabaseDriver] Not connected")
  );
}

export function startRecordingWorker({ keepAlive = false } = {}) {
  const key = Symbol.for("thinkova.recording-worker");
  const timers = globalThis as typeof globalThis & Record<symbol, NodeJS.Timeout>;
  if (timers[key]) return;
  const configured = process.env.RECORDING_WORKER_STAGE ?? "all";
  if (configured !== "all" && configured !== "encode" && configured !== "publish") {
    console.error("Invalid RECORDING_WORKER_STAGE. Use all, encode, or publish.");
    return;
  }
  const stages: RecordingStage[] = configured === "all" ? ["encode", "publish"] : [configured];
  const requestedPollMs = Number(process.env.RECORDING_WORKER_POLL_MS || 2000);
  const pollMs = Number.isInteger(requestedPollMs) && requestedPollMs >= 1000 && requestedPollMs <= 15000 ? requestedPollMs : 2000;
  const active = new Set<RecordingStage>();
  const delays = new Map<RecordingStage, { until: number; delay: number }>();
  let nextCleanup = 0;
  let cleaning = false;
  let nextDeletion = 0;
  let deleting = false;
  timers[key] = setInterval(() => {
    if (!cleaning && Date.now() >= nextCleanup) {
      cleaning = true;
      nextCleanup = Date.now() + 60_000;
      void cleanExpiredRecordingStaging()
        .catch(() => console.error("Recording staging cleanup failed."))
        .finally(() => { cleaning = false; });
    }
    if (!deleting && Date.now() >= nextDeletion) {
      deleting = true;
      nextDeletion = Date.now() + 15000;
      void processRecordingDeletions()
        .catch(() => console.error("Recording deletion cleanup failed."))
        .finally(() => { deleting = false; });
    }
    for (const stage of stages) {
      if (active.has(stage) || (delays.get(stage)?.until ?? 0) > Date.now()) continue;
      active.add(stage);
      void runNextRecording(stage)
        .then(() => {
          if (delays.delete(stage)) console.info("Recording polling recovered", stage);
        })
        .catch(() => {
          const delay = Math.min(60_000, (delays.get(stage)?.delay ?? 5_000) * 2);
          delays.set(stage, { delay, until: Date.now() + delay });
          console.error("Recording poll failed", stage, "retry in ms", delay);
        })
        .finally(() => active.delete(stage));
    }
  }, pollMs);
  if (!keepAlive) timers[key].unref();
}
