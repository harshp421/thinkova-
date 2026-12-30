"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UploadCloud, Video } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { uploadSourceRecording } from "@/lib/chunked-video-client";
import type { TutorClassSession } from "@shared/lib/class-session-schema";
import { useAdminFormat } from "./AdminPreferences";
import css from "./dashboard.module.css";

const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  return `${Math.max(0.1, bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function QuickRecordingUpload() {
  const { user } = useAuth();
  const { date: formatDate } = useAdminFormat();
  const inputRef = useRef<HTMLInputElement>(null);

  const [sessions, setSessions] = useState<TutorClassSession[]>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [file, setFile] = useState<File>();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [uploadedId, setUploadedId] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoadFailed(false);
    fetch("/api/tutor/class-sessions?view=completed", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error("Unable to load completed sessions.");
        const data = await res.json();
        if (controller.signal.aborted) return;
        const rows = (data.classes ?? []) as TutorClassSession[];
        setSessions(rows);
        setSelectedId((prev) => prev || rows[0]?.id || "");
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadFailed(true);
          setSessions([]);
        }
      });
    return () => controller.abort();
  }, [retryCount]);

  function pickFile(candidate?: File) {
    if (!candidate) return;
    setError("");
    setStatus("");
    setUploadedId("");
    const extOk = /\.(mp4|mov|webm)$/i.test(candidate.name);
    if (!ACCEPTED_TYPES.has(candidate.type) && !extOk) {
      setError("Please select an MP4, MOV, or WebM video file.");
      return;
    }
    if (candidate.size > MAX_BYTES) {
      setError("File exceeds the 2 GB upload limit.");
      return;
    }
    setFile(candidate);
  }

  async function handleUpload() {
    const session = sessions?.find((s) => s.id === selectedId);
    if (!user || !session || !file || busy) return;
    setBusy(true);
    setError("");
    setUploadedId("");
    setStatus("Starting upload…");
    try {
      const result = await uploadSourceRecording({
        owner: user.id,
        file,
        classId: session.id,
        courseId: session.courseId,
        batchId: session.batchId,
        weekNumber: session.weekNumber,
        title: session.title,
        onProgress: (percent) => setStatus(`Uploading ${percent}%`),
      });
      setUploadedId(result.videoId);
      setStatus("Upload complete. Recording is queued for processing.");
      setFile(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed. Please try again.");
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  const labelFor = (session: TutorClassSession) => {
    const parts = [session.title];
    if (session.hostName) parts.push(session.hostName);
    const when = formatDate(session.startsAt, { day: "numeric", month: "short" });
    return `${parts.join(" · ")}${when && when !== "—" ? ` (${when})` : ""}`;
  };

  return (
    <section className={css.uploadCard} aria-label="Upload recorded live session">
      <div className={css.uploadHead}>
        <i className={css.issueIcon}>
          <Video size={18} />
        </i>
        <div>
          <h2>Upload recorded live session</h2>
          <small>Attach a tutor&apos;s class video to a completed batch session for learner playback.</small>
        </div>
        <Link href="/admin/recordings">Open full uploader →</Link>
      </div>

      <div className={css.uploadField}>
        <label htmlFor="quick-upload-session">Tutor &amp; live session</label>
        <select
          id="quick-upload-session"
          value={selectedId}
          disabled={busy || !sessions?.length}
          onChange={(e) => {
            setSelectedId(e.target.value);
            setError("");
          }}
        >
          {!sessions && !loadFailed && <option value="">Loading completed sessions…</option>}
          {loadFailed && <option value="">Could not load completed sessions</option>}
          {!loadFailed && sessions?.length === 0 && <option value="">No completed sessions yet</option>}
          {sessions?.map((session) => (
            <option key={session.id} value={session.id}>
              {labelFor(session)}
            </option>
          ))}
        </select>
        {loadFailed && (
          <button
            type="button"
            onClick={() => { setSessions(undefined); setRetryCount((n) => n + 1); }}
            style={{ marginTop: 6, fontSize: 12, textDecoration: "underline" }}
          >
            Retry loading sessions
          </button>
        )}
      </div>

      <div className={css.uploadRow}>
        <div
          className={css.dropzone}
          data-dragging={dragging}
          role="button"
          tabIndex={0}
          aria-label="Drop video file or browse"
          onClick={() => !busy && inputRef.current?.click()}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !busy) {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (!busy) pickFile(e.dataTransfer.files?.[0]);
          }}
        >
          <span className={css.dropIcon}>
            <UploadCloud size={18} />
          </span>
          <div className={css.dropText}>
            <strong>{file ? file.name : "Drop MP4, MOV, or WebM file"}</strong>
            <small>{file ? formatBytes(file.size) : "Up to 2 GB · HD 1080p"}</small>
          </div>
          <button
            type="button"
            className={css.browseBtn}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
          >
            Browse
          </button>
          <input
            ref={inputRef}
            type="file"
            hidden
            accept="video/mp4,video/quicktime,video/webm"
            onChange={(e) => {
              pickFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>

        <button
          type="button"
          className={css.uploadSubmit}
          disabled={busy || !file || !selectedId || !user}
          onClick={() => void handleUpload()}
        >
          {busy ? "Uploading…" : "Upload"}
        </button>
      </div>

      {error && (
        <p role="alert" className={css.uploadError}>
          {error}
        </p>
      )}
      {status && (
        <p role="status" className={css.uploadStatus}>
          {status}{" "}
          {uploadedId && (
            <Link href="/admin/recordings" className={css.uploadStatusLink}>
              View recordings →
            </Link>
          )}
        </p>
      )}
    </section>
  );
}
