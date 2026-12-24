/// <reference lib="dom.asynciterable" />
import { browserUUID } from "./browser-uuid";
// OPFS keeps media on the tutor's device and lets the download use a disk-backed File.
const MiB = 1024 * 1024;
export async function openLocalRecording() {
  let dir: FileSystemDirectoryHandle | undefined;
  let handle: FileSystemFileHandle | undefined;
  let writer: FileSystemWritableFileStream | undefined;
  const name = Date.now() + "-" + browserUUID();
  try {
    const root = await navigator.storage.getDirectory();
    dir = await root.getDirectoryHandle("thinkova-captures", { create: true });
    // A crashed tab cannot run its cleanup. Only prune files from this recorder.
    const cutoff = Date.now() - 7 * 24 * 60 * 60_000;
    for await (const key of dir.keys()) {
      if (/^\d{13}-[a-f0-9-]{36}$/.test(key) && Number(key.slice(0, 13)) < cutoff) {
        await dir.removeEntry(key).catch(() => undefined);
      }
    }
    handle = await dir.getFileHandle(name, { create: true });
    writer = await handle.createWritable();
  } catch {
    if (dir && handle) await dir.removeEntry(name).catch(() => undefined);
    handle = undefined;
  }
  const chunks: Blob[] = [];
  let pending = Promise.resolve();
  let backlog = 0;
  let bytes = 0;
  let failed = false;
  const limit = writer ? 480 * MiB : 32 * MiB;
  return {
    diskBacked: Boolean(writer),
    get failed() { return failed; },
    get nearLimit() { return bytes >= limit - MiB; },
    append(chunk: Blob) {
      if (failed || !chunk.size) return !failed;
      if (bytes + chunk.size > limit || (writer && backlog + chunk.size > 8 * MiB)) {
        failed = true;
        return false;
      }
      bytes += chunk.size;
      if (writer) {
        backlog += chunk.size;
        const stream = writer;
        pending = pending.then(async () => {
          try { await stream.write(chunk); }
          catch { failed = true; }
          finally { backlog -= chunk.size; }
        });
      } else {
        chunks.push(chunk);
      }
      return true;
    },
    async finish(type: string): Promise<Blob> {
      await pending;
      if (writer && handle) {
        await writer.close();
        return (await handle.getFile()).slice(0, undefined, type);
      }
      const file = new Blob(chunks, { type });
      chunks.length = 0;
      return file;
    },
    async dispose() {
      await pending;
      if (writer) await writer.abort().catch(() => undefined);
      if (dir && handle) await dir.removeEntry(name).catch(() => undefined);
      chunks.length = 0;
    },
  };
}
