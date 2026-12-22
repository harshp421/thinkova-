import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { generateBlobSas, type AzureBlobConfig } from "../lib/video-storage";

const blockBytes = 2 * 1024 * 1024;

export async function transferRecordingBlocks(
  config: AzureBlobConfig, blobName: string, file: string, size: number, contentType: string, signal: AbortSignal,
  onProgress?: (fraction: number) => void, concurrency = 1,
) {
  // The 2021-12-02 service version requires write for Put Block and read for Get Block List.
  const sas = generateBlobSas(config, blobName, "rw", new Date(Date.now() + 30 * 60_000));
  const request = async (query: Record<string, string>, options: RequestInit) => {
    const url = new URL(sas);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return fetch(url, {
      ...options,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
    });
  };

  const source = await open(file, "r");
  try {
    if ((await source.stat()).size !== size) throw new Error("Staged file size mismatch.");
    const list = await request({ comp: "blocklist", blocklisttype: "uncommitted" }, { method: "GET" });
    let confirmed = new Map<string, number>();
    if (list.ok) {
      const xml = await list.text();
      confirmed = new Map([...xml.matchAll(/<Block>\s*<Name>([A-Za-z0-9+/=]+)<\/Name>\s*<Size>(\d+)<\/Size>\s*<\/Block>/g)]
        .map(([, id, bytes]) => [id!, Number(bytes)]));
    } else {
      await list.body?.cancel();
      if (list.status !== 404) throw new Error("Could not reconcile Azure blocks.");
    }

    const ids: string[] = [];
    let transferred = 0;
    async function transferBlock(offset: number) {
      signal.throwIfAborted();
      const length = Math.min(blockBytes, size - offset);
      const block = new Uint8Array(length);
      let received = 0;
      while (received < length) {
        const { bytesRead } = await source.read(block, received, length - received, offset + received);
        if (!bytesRead) throw new Error("Staged file ended before the expected offset.");
        received += bytesRead;
      }
      const position = Buffer.alloc(4);
      position.writeUInt32BE(offset / blockBytes);
      const digest = createHash("sha256").update(block).digest();
      const id = Buffer.concat([position, digest]).toString("base64");
      ids[offset / blockBytes] = id;
      if (confirmed.get(id) !== length) {
        const response = await request({ comp: "block", blockid: id }, {
          method: "PUT", body: block, headers: { "Content-MD5": createHash("md5").update(block).digest("base64") },
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error("Azure block transfer failed.");
      }
      transferred += length;
      onProgress?.(transferred / size);
    }
    const parallel = Math.max(1, Math.min(4, Math.floor(concurrency)));
    for (let offset = 0; offset < size; offset += parallel * blockBytes) {
      const batch = Array.from({ length: Math.min(parallel, Math.ceil((size - offset) / blockBytes)) },
        (_, index) => transferBlock(offset + index * blockBytes));
      const results = await Promise.allSettled(batch);
      const failed = results.find(result => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }

    const commit = await request({ comp: "blocklist" }, {
      method: "PUT",
      body: `<?xml version="1.0" encoding="utf-8"?><BlockList>${ids.map(id => `<Latest>${id}</Latest>`).join("")}</BlockList>`,
      headers: { "Content-Type": "application/xml", "x-ms-blob-content-type": contentType, "If-None-Match": "*" },
    });
    await commit.body?.cancel();
    if (!commit.ok && commit.status !== 412) throw new Error("Azure block commit failed.");
  } finally {
    await source.close();
  }
}
