type Chunk = { sha256: string; bytes: number };
export type RecordingJob = {
  videoId: string;
  status: "UPLOADING" | "queued" | "running" | "failed" | "done" | "READY" | "PENDING_REVIEW" | "REJECTED";
  progress: number;
  videoUrl?: string;
  chunkSize: number;
  sourceIdentity: string;
  chunks: Record<string, Chunk>;
  error?: string;
};

const endpoint = "/api/tutor/videos/upload";
const item = (id: string) => endpoint + "/" + encodeURIComponent(id);
const storageKey = (owner: string) => "thinkova:recording:" + owner;
type SavedUpload = { id: string; key: string };

function savedUpload(owner: string): SavedUpload | null {
  try { return JSON.parse(localStorage.getItem(storageKey(owner)) || "null"); }
  catch { return null; }
}

export function pendingRecording(owner: string) {
  return savedUpload(owner)?.id;
}

async function responseData(response: Response): Promise<RecordingJob> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Recording request failed.");
  return data;
}

export async function readRecordingJob(id: string, signal?: AbortSignal) {
  return responseData(await fetch(item(id) + "?status=1", { cache: "no-store", signal }));
}

export async function queueRecording(id: string) {
  return responseData(await fetch(item(id), { method: "POST" }));
}

async function sha256(data: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await data.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function uploadSourceRecording(input: {
  owner: string;
  file: File;
  courseId: string;
  weekNumber: number;
  batchId?: string;
  classId?:string;
  title?: string;
  description?: string;
  approvalRequired?: boolean;
  replacesId?: string;
  onProgress: (percent: number) => void;
}) {
  const { owner, file, courseId, weekNumber, batchId, onProgress } = input;
  const fingerprint = await sha256(new Blob([
    JSON.stringify([file.name, file.size, file.lastModified, file.type]),
    file.slice(0, 64 * 1024), file.slice(-64 * 1024),
  ]));
  const key = JSON.stringify([fingerprint, courseId, weekNumber, batchId,input.classId,
    ...(input.title || input.description ? [input.title, input.description] : []),
    ...(input.approvalRequired || input.replacesId ? [input.approvalRequired, input.replacesId] : [])]);
  const previous = savedUpload(owner);
  let ticket: RecordingJob | undefined;
  if (previous?.key === key) {
    const status = await fetch(item(previous.id) + "?status=1", { cache: "no-store" });
    if (status.status !== 404 && status.status !== 410) ticket = await responseData(status);
  }
  if (!ticket) {
    ticket = await responseData(await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transfer: "chunks", classId:input.classId,courseId, weekNumber, batchId,
        title: input.title, description: input.description,
        approvalRequired: input.approvalRequired, replacesId: input.replacesId,
        fileName: file.name, contentType: file.type, sizeBytes: file.size, sourceIdentity: fingerprint }),
    }));
    try { localStorage.setItem(storageKey(owner), JSON.stringify({ id: ticket.videoId, key })); }
    catch { /* Upload still works if the browser blocks storage. */ }
  }
  if (ticket.sourceIdentity && ticket.sourceIdentity !== fingerprint) throw new Error("Choose the original video file.");
  if (["READY", "PENDING_REVIEW", "REJECTED", "running", "queued"].includes(ticket.status)) return ticket;

  const { videoId, chunkSize, chunks = {} } = ticket;
  const count = Math.ceil(file.size / chunkSize);
  const slice = (index: number) => file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize));
  const missing: number[] = [];
  let received = 0;
  let reported = 0;
  const emitProgress = (percent: number) => {
    const next = Math.min(100, Math.max(reported, Math.floor(percent)));
    if (next > reported) {
      reported = next;
      onProgress(next);
    }
  };
  for (let index = 0; index < count; index++) {
    const confirmed = chunks[index];
    if (!confirmed) missing.push(index);
    else {
      const body = slice(index);
      if (confirmed.bytes !== body.size || confirmed.sha256 !== await sha256(body)) throw new Error("Choose the original video file.");
      received += body.size;
    }
  }
  if (received > 0 && file.size > 0) {
    emitProgress(Math.min(99, 100 * received / file.size));
  }
  const controller = new AbortController();
  const send = async () => {
    while (missing.length) {
      controller.signal.throwIfAborted();
      const index = missing.shift()!;
      const body = slice(index);
      const response = await fetch(item(videoId) + "?chunk=" + index, {
        method: "PUT", headers: { "Content-Type": "application/octet-stream", "X-Chunk-SHA256": await sha256(body) },
        body, signal: controller.signal,
      });
      await responseData(response);
      received += body.size;
      if (file.size > 0) emitProgress(Math.min(99, 100 * received / file.size));
    }
  };
  const work = [send(), send()];
  try { await Promise.all(work); }
  catch (error) {
    controller.abort();
    await Promise.allSettled(work);
    throw error;
  }
  const queued = await queueRecording(videoId);
  emitProgress(100);
  return queued;
}
