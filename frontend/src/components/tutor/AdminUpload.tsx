"use client";
import { useState, useEffect } from "react";
import { useAuth } from "@/lib/auth-context";
import { readRecordingJob, uploadSourceRecording, queueRecording } from "@/lib/chunked-video-client";
import type { TutorClassSession } from "@shared/lib/class-session-schema";
export function AdminUpload({ session }: { session: TutorClassSession }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [job, setJob] = useState("");
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!job || failed || ready) return;
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await readRecordingJob(job, c.signal);
        if (c.signal.aborted) return;
        if (result.status === "READY" || result.status === "PENDING_REVIEW" || result.status === "REJECTED") {
          setReady(true);
          setMessage(result.status === "READY" ? "Published to this batch." : result.status === "REJECTED" ? "Changes requested." : "Ready for recording review.");
          return;
        }
        if (result.status === "failed") {
          setFailed(true);
          setMessage(result.error || "Processing failed.");
          return;
        }
        setMessage(result.status === "queued" ? "Recording queued. Waiting for the processing worker." :
          "Processing recording · " + result.progress + "%");
      } catch {
        if (c.signal.aborted) return;
        setMessage("Reconnecting to processing job…");
      }
      timer = setTimeout(check, 3000);
    }
    void check();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [job, failed, ready]);
  if (user?.role !== "SUPER_ADMIN") return null;
  async function upload(file: File) {
    if (!user || busy) return;
    setBusy(true);
    try {
      const result = await uploadSourceRecording({
        owner: user.id,
        classId: session.id,
        file,
        batchId: session.batchId,
        weekNumber: session.weekNumber,
        courseId: session.courseId,
        onProgress: (p) => setMessage("Uploading " + p + "%"),
      });
      setJob(result.videoId);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Upload failed. Select the same file to resume.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="rounded-xl bg-stone-50 p-4 text-sm">
      {!job && (
        <label>
          Upload and publish the recording for this batch and week
          <input
            className="block max-w-full py-3"
            type="file"
            accept="video/mp4,video/webm,video/quicktime"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void upload(f);
              e.target.value = "";
            }}
          />
        </label>
      )}
      <p role="status">{message}</p>
      {failed && <p>Recording ID {job}</p>}
      {failed && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await queueRecording(job);
              setFailed(false);
            } catch (error) {
              setMessage(error instanceof Error ? error.message : "Could not queue the recording again.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Retry processing
        </button>
      )}
      {ready && (
        <a href="/admin/recordings" className="underline">
          View recordings
        </a>
      )}
    </div>
  );
}
