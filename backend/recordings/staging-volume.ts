import { constants } from "node:fs";
import { access, chmod, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { getLocalVideoDir } from "../lib/video-storage";

export function stagingRoot() {
  const configured = process.env.VIDEO_REVIEW_DIR?.trim();
  return path.resolve(configured || path.join(getLocalVideoDir(), "..", "review"));
}

export function stagingPath(id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid recording ID.");
  return path.join(stagingRoot(), id);
}

export function usesSeparateRecordingWorker() {
  return process.env.THINKOVA_MULTI_REPLICA === "true" ||
    process.env.ENABLE_RECORDING_WORKER === "false" ||
    (process.env.NODE_ENV === "production" && process.env.ENABLE_RECORDING_WORKER !== "true");
}

export async function checkSharedStagingVolume() {
  const configured = process.env.VIDEO_REVIEW_DIR?.trim();
  if (!configured || !path.isAbsolute(configured)) {
    throw new Error("VIDEO_REVIEW_DIR must be an existing absolute path on the private shared staging volume.");
  }
  const root = stagingRoot();
  try {
    if (!(await stat(root)).isDirectory()) throw new Error();
    await access(root, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Error("The private recording staging volume is unavailable or is not readable and writable.");
  }
}

// On POSIX, a private setgid root opts into staging for a shared service group.
export async function createSourceDirectory(directory: string) {
  if (usesSeparateRecordingWorker()) await checkSharedStagingVolume();
  else await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });

  const root = await stat(path.dirname(directory));
  const groupShared = process.platform !== "win32" && (root.mode & 0o2000) !== 0;
  const created = await mkdir(directory, { recursive: true, mode: groupShared ? 0o2770 : 0o700 });
  if (groupShared && created) await chmod(directory, 0o2770);
  return groupShared;
}
