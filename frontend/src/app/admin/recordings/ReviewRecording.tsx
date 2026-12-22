"use client";

import { useAdminFormat } from "../AdminPreferences";

import { useEffect, useState } from "react";
import { Check, CirclePlay, Download, X } from "lucide-react";
import { recordingChecklist, type RecordingCheck, type RecordingReview } from "@shared/lib/recording-review";
import { AdaptiveVideo } from "@/components/learning/AdaptiveVideo";
import s from "./recordings.module.css";

type Detail = {
  id: string; title?: string; originalFileName: string; description?: string; courseId: string; courseTitle?: string;
  batchId?: string; batchCode?: string; tutorName?: string; weekNumber: number; status: string; videoUrl?: string;
  uploadedAt?: string; createdAt: string; metadata?: { durationSeconds?: number }; sizeBytes?: number; storedSizeBytes?: number;
  session?: { title: string; startsAt: string; endsAt: string }; attendance: number; audience: number;
  materials: { id: string; name: string; url: string; bytes?: number }[]; review?: RecordingReview;
  adaptive?: boolean;
};
const runtime = (seconds?: number) => seconds ? Math.floor(seconds / 60) + ":" + String(Math.round(seconds % 60)).padStart(2, "0") : "—";
const endpoint = "/api/admin/recordings";

export function ReviewRecording({ id, back, onPublished }: { id: string; back: () => void; onPublished: () => void }) {
  const { date: formatDate } = useAdminFormat();
  const date = (value: string) => formatDate(value, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const [row, setRow] = useState<Detail>();
  const [checks, setChecks] = useState<RecordingCheck[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState<"approve" | "changes">();
  const [decisionStatus, setDecisionStatus] = useState<"READY" | "REJECTED">();
  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint + "?" + new URLSearchParams({ id }), { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        if (!controller.signal.aborted) {
          setRow(data); setChecks(data.review?.checks || []); setNote(data.review?.note || "");
        }
      }).catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [id]);

  async function decide(action: "approve" | "changes") {
    setBusy(true); setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, checks, note }) });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Recording review could not be saved.");
      setConfirm(undefined);
      setDecisionStatus(action === "approve" ? "READY" : "REJECTED");
      onPublished();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  if (!row) return <><button className={s.link} onClick={back}>← Class recordings</button><p role={error ? "alert" : "status"}>{error || "Loading recording review…"}</p></>;
  const title = row.title || row.originalFileName.replace(/\.[^.]+$/, "");
  const pending = row.status === "PENDING_REVIEW";
  const firstName = row.tutorName?.split(" ")[0] || "tutor";
  const video = row.videoUrl || "/api/learning/videos/blob/" + row.id;
  const batch = row.batchCode || row.batchId || "Course-wide";
  const classTitle = "Level " + row.weekNumber + (row.session ? " · " + row.session.title : "");
  const materials = row.materials || [];
  if (decisionStatus) return <>
    <header><div><div className={s.crumb}><button onClick={back}>Class recordings</button> / <strong>{decisionStatus === "READY" ? "Publish recording" : "Request changes"}</strong></div>
      <h1>{decisionStatus === "READY" ? "Recording published" : "Changes requested"}</h1>
      <p>{decisionStatus === "READY" ? "The recording is now available to eligible learners in " + batch + "." : "The tutor can view your note and submit an updated recording."}</p></div></header>
    <section className={s.card}><div className={s.checkHeading}><h2>{decisionStatus === "READY" ? "Recording published" : "Changes requested"}</h2><Check size={24} className={s.confirmCheck}/></div>
      <p>{title}</p><dl className={s.reviewDetails}><div><dt>Course</dt><dd>{row.courseTitle || row.courseId}</dd></div><div><dt>Batch</dt><dd>{batch}</dd></div>
        {decisionStatus === "READY" ? <><div><dt>Audience</dt><dd>{row.audience} enrolled learners</dd></div><div><dt>Duration</dt><dd>{runtime(row.metadata?.durationSeconds)}</dd></div></>
          : <div><dt>Note to {firstName}</dt><dd>{note}</dd></div>}</dl>
      <div className={s.actions}><button className={s.primary} onClick={back}>Back to recordings</button></div>
    </section>
    {decisionStatus === "READY" && <section className={s.card}><h2>Published recording</h2><AdaptiveVideo src={video} adaptive={row.adaptive} controls playsInline preload="metadata" className={s.video}/></section>}
  </>;

  return <>
    <header className={s.reviewHeading}><div><div className={s.crumb}><button onClick={back}>Class recordings</button> / <strong>{title}</strong></div>
      <h1>{title}</h1><p>Uploaded by {row.tutorName || "Admin"} · {date(row.uploadedAt || row.createdAt)} · {row.courseTitle || row.courseId} · {batch}</p></div>
      <button className={s.outline} onClick={() => setPreview(true)}><CirclePlay size={17} /> Preview as learner</button></header>
    {error && <p className={s.notice} role="alert">{error}</p>}
    <div className={s.reviewColumns}>
      <section className={s.card + " " + s.reviewContent}>
        <AdaptiveVideo src={video} adaptive={row.adaptive} controls playsInline preload="metadata" className={s.reviewVideo} />
        <div className={s.fileLine}><CirclePlay size={17}/><strong>{row.originalFileName}</strong><span>{runtime(row.metadata?.durationSeconds)} · {Math.round((row.storedSizeBytes || row.sizeBytes || 0) / 1024 ** 2)} MB · uploaded {date(row.uploadedAt || row.createdAt)}</span></div>
        <dl className={s.reviewDetails}>
          <div><dt>Class</dt><dd>{classTitle}</dd></div>
          <div><dt>Live class</dt><dd>{row.session ? date(row.session.startsAt) + " · " + Math.round((Date.parse(row.session.endsAt) - Date.parse(row.session.startsAt)) / 60000) + " min" : "—"}</dd></div>
          <div><dt>Tutor</dt><dd>{row.tutorName || "—"}</dd></div>
          <div><dt>Attendance</dt><dd>{row.attendance} learners attended</dd></div>
          <div><dt>Recording visible to</dt><dd>{row.audience} learners{row.batchId ? " in " + batch : ""}</dd></div>
        </dl>
        {row.description && <p className={s.reviewDescription}>{row.description}</p>}
        <h3>Materials shared with this recording</h3>
        {materials.length ? materials.map(material => <a className={s.material} href={material.url} key={material.id} target="_blank" rel="noreferrer">
          <Download size={17}/><span><strong>{material.name}</strong><small>{material.name.split(".").at(-1)?.toUpperCase()}{material.bytes ? " · " + Math.round(material.bytes / 1024) + " KB" : ""}</small></span><span className={s.link}>Open →</span></a>)
          : <p className={s.muted}>No published course materials linked to this level.</p>}
      </section>
      <section className={s.card + " " + s.checklist}><div className={s.checkHeading}><h2>Review checklist</h2><small>{checks.length} of 5 checked</small></div>
        {recordingChecklist.map(item => <label className={s.checkRow} key={item.key}>
          <input type="checkbox" checked={checks.includes(item.key)} disabled={!pending || busy}
            onChange={() => setChecks(previous => previous.includes(item.key) ? previous.filter(value => value !== item.key) : [...previous, item.key])}/>
          <span className={s.checkCircle} aria-hidden="true">{checks.includes(item.key) && <Check size={13} strokeWidth={3}/>}</span>
          <span><strong>{item.title}</strong><small>{item.key === "topic" ? classTitle : item.key === "materials" ? materials.length ? materials.length + " files linked to this level" : "Confirm required materials are present or none are needed" : item.detail}</small></span>
        </label>)}
        <label className={s.note}>Note for {firstName}<textarea maxLength={1500} value={note} disabled={!pending || busy} onChange={event => setNote(event.target.value)}
          placeholder="Tell the tutor what to fix. Notes appear in their recording status." /></label>
        <div className={s.approvalNotice}><Check size={18}/>Approved recordings go live in the Library for {row.audience} learners.</div>
        {pending ? <div className={s.reviewActions}><button className={s.outline} disabled={busy || !note.trim()} onClick={() => setConfirm("changes")}>Request changes</button>
          <button className={s.primary} disabled={busy || checks.length !== recordingChecklist.length} onClick={() => setConfirm("approve")}><Check size={16}/> Approve and publish</button></div>
          : <p role="status">{row.status === "REJECTED" ? "Changes requested. The tutor can upload a corrected recording." : row.status === "READY" ? "Recording published." : row.status}</p>}
      </section>
    </div>
    {preview && <dialog ref={node => { if (node && !node.open) node.showModal(); }} className={s.modal} aria-label="Preview as learner" onCancel={event => { event.preventDefault(); setPreview(false); }}>
      <header><div><h2>{title}</h2><p>{row.courseTitle || row.courseId} · {batch} · {runtime(row.metadata?.durationSeconds)}</p></div><button onClick={() => setPreview(false)} aria-label="Close preview"><X /></button></header>
      <AdaptiveVideo src={video} adaptive={row.adaptive} controls playsInline preload="metadata" className={s.video}/>{row.description && <p>{row.description}</p>}
    </dialog>}
    {confirm && <dialog ref={node => { if (node && !node.open) node.showModal(); }} className={s.reviewConfirm} aria-label={confirm === "approve" ? "Publish recording" : "Request changes"} onCancel={event => { event.preventDefault(); if (!busy) setConfirm(undefined); }}>
      <h2>{confirm === "approve" ? "Approve and publish this recording?" : "Request changes from " + firstName + "?"}</h2>
      <p>{confirm === "approve" ? "The recording will become available to eligible learners in " + batch + "." : "The tutor will see this note in their recording status and can submit an updated recording."}</p>
      {confirm === "changes" && <p className={s.reviewDetails}>{note}</p>}
      {error && <p role="alert">{error}</p>}
      <div className={s.actions}><button disabled={busy} onClick={() => setConfirm(undefined)}>Cancel</button>
        <button className={s.primary} disabled={busy} onClick={() => void decide(confirm)}>{confirm === "approve" ? "Approve and publish" : "Send to tutor"}</button></div>
    </dialog>}
  </>;
}
