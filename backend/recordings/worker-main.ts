import { loadEnvConfig } from "@next/env";
import path from "node:path";
import { stat } from "node:fs/promises";

async function main() {
  loadEnvConfig(path.resolve("backend"));
  const staging = process.env.VIDEO_REVIEW_DIR?.trim();
  if (!staging || !path.isAbsolute(staging) || !(await stat(staging)).isDirectory()) {
    throw Error("VIDEO_REVIEW_DIR must be an existing absolute path on the private shared volume.");
  }
  if (!["all", "encode", "publish"].includes(process.env.RECORDING_WORKER_STAGE ?? "all")) {
    throw Error("RECORDING_WORKER_STAGE must be all, encode, or publish.");
  }
  if (process.argv.includes("--check-config")) return;
  const { startRecordingWorker } = await import("./source-worker");
  startRecordingWorker({ keepAlive: true });
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Recording worker startup failed.");
  process.exitCode = 1;
});
