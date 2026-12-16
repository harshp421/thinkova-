interface UploadResponse {
  success: boolean;
  videoId: string;
  status?: string;
  videoUrl?: string;
  storage?: "azure_blob" | "local_disk";
}

export class ResumableVideoUploadError extends Error {
  constructor(public readonly videoId: string) {
    super("The transfer was interrupted. Resume to continue sending the staged recording.");
  }
}

export async function resumeTutorVideo(videoId: string): Promise<UploadResponse> {
  const response = await fetch("/api/tutor/videos/upload/" + encodeURIComponent(videoId), { method: "POST" })
    .catch(() => null);
  const result = await response?.json().catch(() => null);
  if (!response || !result || result.resumable) throw new ResumableVideoUploadError(videoId);
  if (!response.ok || !result.success || result.videoId !== videoId || !result.videoUrl) {
    throw new Error(result.error || "Video verification failed.");
  }
  return result;
}

function sendFile(url: string, method: string, data: File, headers: Record<string, string>, onProgress: (percent: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.timeout = 30 * 60 * 1000;
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    let lastPercent = -1;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(99, Math.round(event.loaded / event.total * 100));
      if (percent !== lastPercent) { lastPercent = percent; onProgress(percent); }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText);
      else {
        let reason = "Video upload failed (" + xhr.status + ").";
        try { reason = JSON.parse(xhr.responseText).error || reason; } catch { /* Proxy returned a non-JSON error. */ }
        reject(new Error(reason));
      }
    };
    xhr.onerror = () => reject(new Error("The connection to ThinkOva was interrupted during upload."));
    xhr.ontimeout = () => reject(new Error("Video upload timed out. Try again."));
    xhr.send(data);
  });
}

export async function uploadTutorVideo(input: {
  file: File;
  courseId: string;
  weekNumber: number;
  batchId?: string;
  onProgress: (percent: number) => void;
}): Promise<UploadResponse> {
  const { file, courseId, weekNumber, batchId, onProgress } = input;
  const response = await fetch("/api/tutor/videos/upload", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transfer: "backend", courseId, weekNumber, batchId, fileName: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  const ticket = await response.json();
  if (!response.ok || !ticket.success || !ticket.videoId) throw new Error(ticket.error || "Could not start the upload.");
  const endpoint = "/api/tutor/videos/upload/" + encodeURIComponent(ticket.videoId);
  let result: UploadResponse;
  try {
    result = JSON.parse(await sendFile(endpoint, "PUT", file, ticket.headers, onProgress));
  } catch (transferError) {
    // A lost response can follow a successful transfer. Check the original ID before asking for another file.
    try {
      result = await resumeTutorVideo(ticket.videoId);
    } catch (error) {
      if (error instanceof ResumableVideoUploadError) throw error;
      throw transferError;
    }
  }
  if (!result.success || result.videoId !== ticket.videoId || !result.videoUrl) throw new Error("Video verification failed.");
  onProgress(100);
  return result;
}
