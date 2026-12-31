import { loadEnvConfig } from "@next/env";
import path from "node:path";
import { checkSharedStagingVolume } from "./staging-volume";

async function main() {
  loadEnvConfig(path.resolve("backend"));
  await checkSharedStagingVolume();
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
