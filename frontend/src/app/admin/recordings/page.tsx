"use client";

import { useAdminFormat } from "../AdminPreferences";

import { useEffect, useState } from "react";
import { CheckCircle2, CirclePlay, Upload, X } from "lucide-react";
import { AdminDashboard } from "../AdminDashboard";
import { useAuth } from "@/lib/auth-context";
import { queueRecording, uploadSourceRecording } from "@/lib/chunked-video-client";
import { ACTIVE_RECORDING_POLL_MS, IDLE_RECORDING_POLL_MS, startRecordingPoll } from "@/lib/recording-poll";
import type { ClassAssignment, TutorClassSession } from "@shared/lib/class-session-schema";
import { AdaptiveVideo } from "@/components/learning/AdaptiveVideo";
import s from "./recordings.module.css";
import { ReviewRecording } from "./ReviewRecording";

type Entry = {
  id: string; originalFileName: string; title?: string; description?: string; courseId: string; courseTitle?: string;
  batchId?: string; weekNumber: number; status: string; videoUrl?: string; tutorName?: string;
  job?: { state: string; progress: number; phase?: string; updatedAt?: string; failure?: string }; createdAt: string; completedAt?: string;
  deletion?: { error?: string };
  metadata?: { durationSeconds?: number };
  approvalRequired?: boolean;
  adaptive?: boolean;
};
type ClassRow = TutorClassSession & { published?: boolean };
type Catalog = { assignments: ClassAssignment[]; classes: ClassRow[]; };
const endpoint = "/api/admin/recordings";
const titleOf = (row: Entry) => row.title || row.originalFileName.replace(/\.(mp4|mov|webm|m4v)$/i, "");
const stateOf = (row: Entry) => row.status === "DELETING" ? "Deleting" : row.status === "READY" ? "Published" : row.status === "PENDING_REVIEW" ? "To review" : row.status === "REJECTED" ? "Changes requested" : row.status === "UNPUBLISHED" ? "Unpublished" : row.job?.state === "failed" ? "Processing failed" : row.job ? "Processing" : "Uploading";
const phases: Record<string, string> = {
  assembling: "Assembling uploaded chunks", encoding: "Compressing video",
  validating: "Validating video and audio", adaptive: "Preparing playback qualities", uploading: "Transferring to Azure",
};
const phaseOf = (row: Entry) => row.job?.state === "queued" ? "Waiting for a worker" :
  row.job?.phase ? phases[row.job.phase] || "Processing" : "Processing";

export default function PublishedRecordings() {
  const { date: formatDate } = useAdminFormat();
  const date = (value: string) => formatDate(value, { dateStyle: "long" });
  const { user } = useAuth();
  const [rows, setRows] = useState<Entry[]>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"list" | "details" | "audience" | "confirmation">("list");
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [courseId, setCourse] = useState("");
  const [batchId, setBatch] = useState("");
  const [classId, setClass] = useState("");
  const [jobId, setJob] = useState("");
  const [selected, select] = useState<Entry>();
  const [reviewId, setReviewId] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("All");
  const [unpublish, confirmUnpublish] = useState<Entry>();
  const [deletion, confirmDelete] = useState<Entry>();
  const [deleteNotice, setDeleteNotice] = useState("");
  const [localPreview, setLocalPreview] = useState("");
  useEffect(() => {
    if (!file) { setLocalPreview(""); return; }
    const url = URL.createObjectURL(file);
    setLocalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  useEffect(() => {
    if (reviewId || (stage !== "list" && stage !== "confirmation")) return;
    return startRecordingPoll(async (signal) => {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal });
        const data: { recordings: Entry[]; error?: string } = await response.json();
        if (!response.ok) throw Error(data.error);
        if (!signal.aborted) {
          setRows(data.recordings); setError("");
          select(previous => previous && data.recordings.find(row => row.id === previous.id && row.status === "READY"));
        }
        const hasActiveWork = data.recordings.some(row => row.status === "DELETING" ||
          (["UPLOADING", "STAGED", "APPROVED"].includes(row.status) && row.job?.state !== "failed"));
        return hasActiveWork ? ACTIVE_RECORDING_POLL_MS : IDLE_RECORDING_POLL_MS;
      } catch (err) {
        if (!signal.aborted) setError((err as Error).message || "Could not load recordings.");
        return IDLE_RECORDING_POLL_MS;
      }
    });
  }, [refresh, reviewId, stage]);

  useEffect(() => {
    if (stage !== "audience") return;
    const controller = new AbortController();
    setCatalogLoading(true);
    setCatalogError("");
    const query = new URLSearchParams({ view: "recording", ...(courseId && batchId ? { courseId, batchId } : {}) });
    void fetch("/api/tutor/class-sessions?" + query, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), cache: "no-store",
    }).then(async res => {
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      if (!controller.signal.aborted) setCatalog(previous => ({
        classes: data.classes,
        assignments: courseId && batchId ? previous?.assignments ?? data.assignments : data.assignments,
      }));
    }).catch(() => {
      if (!controller.signal.aborted) setCatalogError("Could not load recording classes.");
    }).finally(() => {
      if (!controller.signal.aborted) setCatalogLoading(false);
    });
    return () => controller.abort();
  }, [stage, courseId, batchId, refresh]);

  const job = rows?.find(row => row.id === jobId);
  const session = catalog?.classes.find(row => row.id === classId && row.courseId === courseId && row.batchId === batchId);
  const assignment = catalog?.assignments.find(row => row.courseId === courseId && row.batchId === batchId);
  const choices = [...new Map(catalog?.assignments.map(row => [row.courseId, row.courseTitle]) || []).entries()];
  const batches = catalog?.assignments.filter(row => row.courseId === courseId) || [];
  const filtered = rows?.filter(row => (status === "All" || stateOf(row) === status) &&
    [titleOf(row), row.courseTitle, row.courseId, row.batchId, row.tutorName].some(value => value?.toLowerCase().includes(search.toLowerCase().trim())));
  function reset() {
    setStage("list"); setFile(undefined); setTitle(""); setDescription(""); setCourse(""); setBatch(""); setClass(""); setCatalog(undefined); setJob(""); setMessage("");
  }
  function chooseFile(next?: File) {
    if (!next) return;
    setFile(next); if (!title) setTitle(next.name.replace(/\.[^.]+$/, "").replace(/[-_]/g, " "));
  }
  async function publish() {
    if (!user || !file || !session || !title.trim() || busy) return;
    setBusy(true); setError("");
    try {
      const result = await uploadSourceRecording({
        owner: user.id, file, classId: session.id, courseId, batchId, weekNumber: session.weekNumber,
        title: title.trim(), description: description.trim(),
        onProgress: percent => setMessage("Uploading " + percent + "%"),
      });
      setJob(result.videoId); setStage("confirmation"); setMessage(""); setRefresh(value => value + 1);
    } catch (err) { setError((err as Error).message || "Upload failed."); }
    finally { setBusy(false); }
  }
  async function retry(id: string) {
    setBusy(true); setError("");
    try { await queueRecording(id); setRefresh(value => value + 1); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!unpublish) return;
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "unpublish", id: unpublish.id }) });
      if (!response.ok) throw Error((await response.json()).error || "Unable to unpublish.");
      confirmUnpublish(undefined); setRefresh(value => value + 1);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function deleteSelected() {
    if (!deletion) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/azure/recording", {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: deletion.id, videoUrl: deletion.videoUrl || "/api/learning/videos/blob/" + deletion.id }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Unable to delete recording.");
      setDeleteNotice(data.status === "DELETED" ? "Recording permanently deleted." : "Recording access removed. Storage deletion is queued and will be verified.");
      if (jobId === deletion.id) reset();
      confirmDelete(undefined); setRefresh(value => value + 1);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  if (reviewId) return <AdminDashboard activePath="/admin/recordings" module={<main className={s.page} id="main">
    <ReviewRecording key={reviewId} id={reviewId} back={() => { setReviewId(""); reset(); }}
      onPublished={() => setRefresh(value => value + 1)} />
  </main>} />;
  const heading = stage === "list" ? "Class recordings" : stage === "details" ? "Add a recording" : stage === "audience" ? "Select course and batch" : job?.status === "READY" ? "Recording published" : job?.status === "PENDING_REVIEW" ? "Ready for review" : job?.status === "REJECTED" ? "Changes requested" : "Recording processing";
  const subtitle = stage === "list" ? "Upload completed class videos and manage published recordings." : stage === "details" ? "Attach the video and give it a title students will recognise." : stage === "audience" ? "Choose which students can access this recording." : job?.status === "READY" ? "The recording is now available to students in the selected audience." : job?.status === "PENDING_REVIEW" ? "Review the recording before it becomes available to learners." : job?.status === "REJECTED" ? "The tutor can submit a corrected recording." : "We are preparing the recording and verifying Azure storage.";
  return <AdminDashboard activePath="/admin/recordings" module={<main className={s.page} id="main">
    <header><div><div className={s.crumb}><button onClick={reset} disabled={busy}>Class recordings</button>{stage !== "list" && <> / <strong>{heading}</strong></>}</div><h1>{heading}</h1><p>{subtitle}</p></div>
      {stage === "list" ? <button className={s.primary} onClick={() => setStage("details")}><Upload size={17} /> Add recording</button> : <button aria-label="Close upload" onClick={reset} disabled={busy}><X /></button>}</header>
    {error && <p role="alert" className={s.notice}>{error} <button onClick={() => setRefresh(value => value + 1)}>Retry</button></p>}
    {deleteNotice && <p role="status" className={s.notice}>{deleteNotice}</p>}
    {stage === "list" && <section className={s.card}>
      <div className={s.filters}><input aria-label="Search recordings" placeholder="Search by recording, course, batch or tutor" value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label="Recording status" value={status} onChange={e => setStatus(e.target.value)}>{["All", "To review", "Changes requested", "Published", "Uploading", "Processing", "Processing failed", "Unpublished", "Deleting"].map(value => <option key={value}>{value}</option>)}</select></div>
      {!rows && !error && <p role="status">Loading recordings…</p>}{rows && !filtered?.length && <p>No recordings match your search.</p>}
      {filtered?.map(row => <article className={s.record} key={row.id}><span className={s.icon}><CirclePlay /></span>
        <div><strong>{titleOf(row)}</strong><p>{row.courseTitle || row.courseId} · {row.batchId || "Course-wide"} · Week {row.weekNumber} · {date(row.completedAt || row.createdAt)}</p></div>
        <span className={s.badge} data-ready={row.status === "READY"}>{stateOf(row)}{row.status !== "DELETING" && row.job?.state === "running" ? " · " + row.job.progress + "%" : ""}</span>
        {row.status === "READY" && <><button className={s.link} onClick={() => select(row)}>View recording →</button><button onClick={() => confirmUnpublish(row)}>Unpublish</button></>}
        {row.status === "READY" && row.approvalRequired && <button onClick={() => setReviewId(row.id)}>Review details</button>}
        {["PENDING_REVIEW", "REJECTED"].includes(row.status) && <button className={s.link} onClick={() => setReviewId(row.id)}>{row.status === "PENDING_REVIEW" ? "Review →" : "View review →"}</button>}
        {row.status !== "DELETING" && row.job?.state === "failed" && <><span className={s.muted}>{row.job.failure}</span><button onClick={() => void retry(row.id)} disabled={busy}>Retry processing</button></>}
        {row.status === "DELETING" ? <><span className={s.muted}>{row.deletion?.error || "Waiting for storage deletion"}</span>
          {row.deletion?.error && <button className={s.danger} onClick={() => confirmDelete(row)} disabled={busy}>Retry deletion</button>}</> :
          <button className={s.danger} onClick={() => confirmDelete(row)} disabled={busy}>Delete recording</button>}
      </article>)}
    </section>}
    {stage === "details" && <div className={s.columns}><section className={s.card}><h2>Video and details</h2>
      <div className={s.drop} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); chooseFile(e.dataTransfer.files[0]); }}>
        <Upload size={28} /><strong>{file?.name || "Drag and drop a recording"}</strong><p>{file ? Math.round(file.size / 1024 ** 2) + " MB" : "MP4 or MOV (up to 1 GB)"}</p>
        <label className={s.primary}>Choose video<input type="file" className="sr-only" accept=".mp4,.mov,.webm,.m4v" onChange={e => chooseFile(e.target.files?.[0])} /></label></div>
      <label>Recording title<input value={title} maxLength={200} onChange={e => setTitle(e.target.value)} /></label>
      <label>Description (optional)<textarea value={description} maxLength={1500} placeholder="Add a short summary for students" onChange={e => setDescription(e.target.value)} /></label>
      {localPreview && <video className={s.video} src={localPreview} controls preload="metadata" />}
      <div className={s.actions}><button onClick={reset}>Cancel</button><button className={s.primary} disabled={!file || !title.trim()} onClick={() => setStage("audience")}>Continue</button></div>
    </section><section className={s.card}><h2>Upload guidance</h2><p>Use MP4 or MOV. Give the recording the same title as the class. You’ll choose the audience in the next step.</p></section></div>}
    {stage === "audience" && <div className={s.columns}><section className={s.card}><h2>Recording access</h2><p>Only eligible learners in the selected batch can view this recording.</p>
      {catalogLoading && <p role="status">Loading recording classes…</p>}
      {catalogError && <p role="alert">{catalogError} <button onClick={() => setRefresh(value => value + 1)}>Retry</button></p>}
      {!catalogLoading && !catalogError && catalog && !choices.length && <p>No eligible completed classes. Check that the course and tutor assignment are active.</p>}
      {!catalogLoading && !catalogError && batchId && !catalog?.classes.length && <p>No eligible completed classes for this batch.</p>}
      <label>Course<select value={courseId} disabled={busy} onChange={e => { setCourse(e.target.value); setBatch(""); setClass(""); }}><option value="">Choose course</option>{choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Batch<select value={batchId} disabled={busy || !courseId} onChange={e => { setBatch(e.target.value); setClass(""); }}><option value="">Choose batch</option>{batches.map(row => <option key={row.batchId} value={row.batchId}>{row.batchCode}</option>)}</select></label>
      <label>Class session<select value={classId} disabled={busy || !batchId} onChange={e => setClass(e.target.value)}><option value="">Choose completed class</option>{catalog?.classes.filter(row => row.batchId === batchId && row.courseId === courseId).map(row => <option key={row.id} value={row.id}>{date(row.startsAt)} · {row.title}</option>)}</select></label>
      {message && <p role="status">{message}</p>}
      <div className={s.actions}><button disabled={busy} onClick={() => setStage("details")}>Back</button><button className={s.primary} disabled={busy || catalogLoading || !!catalogError || !session || !user} onClick={() => void publish()}>{busy ? "Uploading…" : "Upload and publish"}</button></div>
    </section><section className={s.card}><h2>Recording access</h2><p><strong>{title}</strong></p><p>Visibility · Batch only</p><p>{assignment?.courseTitle || "Select course"} · {assignment?.batchCode || "Select batch"}</p></section></div>}
    {stage === "confirmation" && <section className={s.card}><h2>{job?.status === "READY" ? <><CheckCircle2 size={24} /> Recording published</> : job?.job?.state === "failed" ? "Processing failed" : heading}</h2>
      <p>{title}</p><p>{assignment?.courseTitle} · {assignment?.batchCode}</p>
      {job?.status !== "READY" && <><p role="status">{job?.job?.progress ?? 0}% · {job?.status === "UPLOADING" || job?.status === "STAGED" ? phaseOf(job) : stateOf(job || { status: "UPLOADING" } as Entry)}</p>
        <progress className={s.progress} max={100} value={job?.job?.progress ?? 0} aria-label="Recording processing progress" />
        {job?.job?.updatedAt && <p className={s.muted}>Last progress update {formatDate(job.job.updatedAt, { timeStyle: "medium" })}</p>}</>}
      {job?.job?.failure && <p role="status">{job.job.failure}</p>}
      <div className={s.actions}>{job?.job?.state === "failed" && <button disabled={busy} onClick={() => void retry(job.id)}>Retry processing</button>}
        {job?.status === "READY" && <button onClick={() => select(job)}>View recording →</button>}
        {job?.status === "PENDING_REVIEW" && <button className={s.primary} onClick={() => setReviewId(job.id)}>Review recording →</button>}
        {job && job.status !== "DELETING" && <button className={s.danger} disabled={busy} onClick={() => confirmDelete(job)}>Delete recording</button>}
        <button onClick={reset}>Back to recordings</button></div></section>}
    {selected && <dialog className={s.modal} ref={node => { if (node && !node.open) node.showModal(); }} aria-label="Recording player" onCancel={e => { e.preventDefault(); select(undefined); }}>
      <header><div><h2>{titleOf(selected)}</h2><p>{selected.courseTitle || selected.courseId} · {selected.batchId || "Course-wide"}</p></div><button aria-label="Close recording" onClick={() => select(undefined)}><X /></button></header>
      <AdaptiveVideo src={selected.videoUrl || "/api/learning/videos/blob/" + selected.id} adaptive={selected.adaptive} controls playsInline preload="metadata" className={s.video} />
    </dialog>}
    {unpublish && <dialog className={s.modal} ref={node => { if (node && !node.open) node.showModal(); }} aria-label="Unpublish recording" onCancel={e => { e.preventDefault(); if (!busy) confirmUnpublish(undefined); }}>
      <h2>Unpublish {titleOf(unpublish)}?</h2><p>Students will lose access to this recording.</p><div className={s.actions}><button disabled={busy} onClick={() => confirmUnpublish(undefined)}>Cancel</button><button className={s.primary} disabled={busy} onClick={() => void remove()}>Unpublish</button></div>
    </dialog>}
    {deletion && <dialog className={s.reviewConfirm} ref={node => { if (node && !node.open) node.showModal(); }} aria-label="Delete recording" onCancel={e => { e.preventDefault(); if (!busy) confirmDelete(undefined); }}>
      <h2>Permanently delete this recording?</h2><p><strong>{titleOf(deletion)}</strong></p>
      <p className={s.muted}>Recording UUID: {deletion.id}</p>
      <p>This removes the recording and its playback qualities from Azure and revokes dashboard access. This action cannot be undone.</p>
      {error && <p role="alert">{error}</p>}
      <div className={s.actions}><button disabled={busy} onClick={() => confirmDelete(undefined)}>Cancel</button>
        <button className={s.dangerSolid} disabled={busy} onClick={() => void deleteSelected()}>{busy ? "Deleting…" : "Delete permanently"}</button></div>
    </dialog>}
  </main>} />;
}
