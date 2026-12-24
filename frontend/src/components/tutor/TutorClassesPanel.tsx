"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AdminUpload } from "./AdminUpload";
import { ClassRecording } from "./ClassRecording";
import { RecordingHistory } from "./RecordingHistory";
import { ClassAttendance } from "./ClassAttendance";
import { announceClassCompletion } from "@/lib/class-completion-events";
import type { ClassAssignment, ClassStatus, TutorClassSession } from "@shared/lib/class-session-schema";

const path = "/api/tutor/class-sessions";
const empty = { scope: "", weekNumber: 1, title: "", startsAt: "", endsAt: "", meetingUrl: "", managedGoogleMeet: false, prepNotes: "" };
const fieldClass = "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm";
const buttonClass = "rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const labels: Record<ClassStatus, string> = { SCHEDULED: "Scheduled", ONGOING: "Ongoing", COMPLETED: "Completed", CANCELLED: "Cancelled" };
type Payload = {
  success: boolean; error?: string; assignments?: ClassAssignment[];
  classes?: TutorClassSession[]; class?: TutorClassSession; hasMore?: boolean;
  googleMeetConfigured?: boolean;
  tutorTotals?: { activeProfiles: number; loginAccounts: number; activeLastSevenDays: number };
};

function dateInput(iso: string) {
  const date = new Date(iso);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

async function request(url: string, init?: RequestInit): Promise<Payload> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const data = await res.json() as Payload;
  if (!res.ok || !data.success) throw new Error(data.error || "Could not load classes.");
  return data;
}

export function TutorClassesPanel({ active, history }: { active: boolean; history: boolean }) {
  const [assignments, setAssignments] = useState<ClassAssignment[]>([]);
  const [classes, setClasses] = useState<TutorClassSession[]>([]);
  const [googleMeetConfigured, setGoogleMeetConfigured] = useState(false);
  const [openAttendance, setOpenAttendance] = useState("");
  const [totals, setTotals] = useState<Payload["tutorTotals"]>();
  const [form, setForm] = useState(empty);
  const [editing, setEditing] = useState<TutorClassSession | null>(null);
  const [recording, setRecording] = useState<TutorClassSession | null>(null);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scopeKey = (item: ClassAssignment | TutorClassSession) => `${item.batchId}:${item.courseId}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (filter) {
      const [batchId, courseId] = filter.split(":");
      if (batchId && courseId) {
        params.set("batchId", batchId);
        params.set("courseId", courseId);
      }
    }
    setLoading(true);
    setError("");
    try {
      const data = await request(`${path}?${params}`, { signal });
      if (signal?.aborted) return;
      const next = data.classes ?? [];
      if (!filter) setAssignments(data.assignments ?? []);
      setClasses(next);
      setGoogleMeetConfigured(Boolean(data.googleMeetConfigured));
      setTotals(data.tutorTotals);
      setHasMore(Boolean(data.hasMore));
      setRecording((current) => next.find((item) => item.id === current?.id) ?? current);
    } catch (err) {
      if (!signal?.aborted) {
        setClasses([]);
        setHasMore(false);
        setError(err instanceof Error ? err.message : "Could not load classes.");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [filter, offset]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [active, load]);

  function setField<K extends keyof typeof empty>(key: K, value: (typeof empty)[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function selectEdit(item: TutorClassSession) {
    setForm({
      scope: scopeKey(item), weekNumber: item.weekNumber, title: item.title,
      startsAt: dateInput(item.startsAt), endsAt: dateInput(item.endsAt),
      meetingUrl: item.meetingUrl, prepNotes: item.prepNotes, managedGoogleMeet: Boolean(item.managedGoogleMeet),
    });
    setFeedback("");
    setEditing(item);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    setFeedback("");
    try {
      const [batchId, courseId] = form.scope.split(":");
      const fields = {
        title: form.title, weekNumber: form.weekNumber, meetingUrl: form.managedGoogleMeet ? "" : form.meetingUrl,
        managedGoogleMeet: form.managedGoogleMeet, prepNotes: form.prepNotes,
        startsAt: new Date(form.startsAt).toISOString(), endsAt: new Date(form.endsAt).toISOString(), timezone: timeZone,
      };
      await request(editing ? `${path}/${editing.id}` : path, {
        method: editing ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editing ? { ...fields, action: "edit", expectedRevision: editing.revision } : { ...fields, batchId, courseId }),
      });
      setFeedback(editing ? "Class updated." : "Class scheduled.");
      setEditing(null);
      setForm({ ...empty, scope: form.scope });
      if (offset) setOffset(0);
      else await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Class could not be saved.");
    } finally {
      setPending(false);
    }
  }

  async function changeStatus(item: TutorClassSession, status: Exclude<ClassStatus, "SCHEDULED">) {
    if (status === "COMPLETED" && !window.confirm(item.managedGoogleMeet
      ? "End Google Meet for everyone and close the public join link? This stops the ThinkOva recorder. Download the file before leaving."
      : "End this class? End the meeting for everyone in " + item.provider + " first. This stops the ThinkOva recorder. Download the file before leaving.")) return;
    setPending(true);
    setError("");
    setFeedback("");
    try {
      const data = await request(`${path}/${item.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "status", expectedRevision: item.revision, status }),
      });
      if (data.class) {
        setClasses((current) => current.map((entry) => entry.id === item.id ? data.class! : entry));
        setRecording((current) => current?.id === item.id || (!current && data.class?.status === "ONGOING") ? data.class! : current);
        if (data.class.status === "COMPLETED") announceClassCompletion();
      }
      setFeedback(`Class marked ${labels[status].toLowerCase()}.`);
    } catch (err) {
      if (item.managedGoogleMeet) await load();
      setError(err instanceof Error ? err.message : "Could not update the class.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section hidden={!active} className="bg-white rounded-2xl border border-[#E3E0D9] p-5 sm:p-8 shadow-sm space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h2 className="text-lg font-bold">{history ? "Recording events by class" : "Class sessions"}</h2>
        <div className="flex gap-2">

          <button type="button" className={buttonClass} disabled={loading || pending} onClick={() => void load()}>Refresh</button>
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-900">{error}</p>}
      {!history && totals && <p className="text-sm">Active tutor profiles {totals.activeProfiles} · Tutor accounts {totals.loginAccounts} · Tutors who opened classes or recordings in the last 7 UTC days {totals.activeLastSevenDays}</p>}
      {feedback && <p role="status" className="text-sm text-emerald-800">{feedback}</p>}
      {recording && <div hidden={history}><ClassRecording key={recording.id} session={recording} onClose={() => setRecording(null)} /></div>}
      {!history && !!assignments.length && (
        <form onSubmit={(event) => void save(event)} className="space-y-4 rounded-xl bg-stone-50 p-4">
          <h3 className="font-semibold">{editing ? "Edit class" : "Schedule a class"}</h3>
          <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">Course and batch<select className={fieldClass} required disabled={Boolean(editing)}
              value={form.scope} onChange={(e) => setField("scope", e.target.value)}>
              <option value="">Select an assignment</option>
              {assignments.map((item) => <option value={scopeKey(item)} key={scopeKey(item)}>{item.courseTitle} · {item.batchCode}</option>)}
            </select></label>
            <label className="text-sm">Class title<input className={fieldClass} required maxLength={120}
              value={form.title} onChange={(e) => setField("title", e.target.value)} /></label>
            <label className="text-sm">Start ({timeZone})<input type="datetime-local" className={fieldClass} required
              value={form.startsAt} onChange={(e) => setField("startsAt", e.target.value)} /></label>
            <label className="text-sm">End ({timeZone})<input type="datetime-local" className={fieldClass} required
              value={form.endsAt} onChange={(e) => setField("endsAt", e.target.value)} /></label>
            {(googleMeetConfigured || form.managedGoogleMeet) && <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.managedGoogleMeet} onChange={(e) => setField("managedGoogleMeet", e.target.checked)} />
              Create a managed Google Meet at class start
            </label>}
            {!form.managedGoogleMeet && <label className="text-sm">Meeting link<input type="url" className={fieldClass} required maxLength={2048}
              value={form.meetingUrl} onChange={(e) => setField("meetingUrl", e.target.value)}
              placeholder="https://meet.google.com/abc-defg-hij" /></label>}
            <label className="text-sm">Lesson week<input type="number" className={fieldClass} required min={1} max={16}
              value={form.weekNumber || ""} onChange={(e) => setField("weekNumber", Number(e.target.value))} /></label>
            <label className="text-sm sm:col-span-2">Preparation or Q&A notes<textarea className={fieldClass} maxLength={2000}
              rows={2} value={form.prepNotes} onChange={(e) => setField("prepNotes", e.target.value)} /></label>
          </fieldset>
          <button type="submit" disabled={pending} className="rounded-lg bg-orange-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{editing ? "Save changes" : "Schedule class"}</button>
          {editing && <button type="button" className="ml-3 text-sm underline" onClick={() => { setEditing(null); setForm(empty); }}>Cancel edit</button>}
        </form>
      )}
      {!loading && !error && !assignments.length && <p className="text-sm text-stone-700">No course and batch assignments are available for this account.</p>}
      {!!assignments.length && (
        <label className="block max-w-sm text-sm">Filter classes<select className={fieldClass} value={filter}
          onChange={(e) => { setFilter(e.target.value); setOffset(0); }}>
          <option value="">All assigned classes</option>
          {assignments.map((item) => <option value={scopeKey(item)} key={scopeKey(item)}>{item.courseTitle} · {item.batchCode}</option>)}
        </select></label>
      )}
      {loading ? <p role="status" className="text-sm">Loading classes…</p> : history ? <RecordingHistory classes={classes} /> : (
        <ul className="space-y-3">
          {classes.map((item) => {
            const assignment = assignments.find((entry) => scopeKey(entry) === scopeKey(item));
            const format = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: item.timezone });
            const activeClass = item.status === "SCHEDULED" || item.status === "ONGOING";
            return (
              <li key={item.id} className="rounded-xl border border-stone-200 p-4 space-y-2">
                <h3 className="font-semibold">{item.title}</h3>
                <p className="text-sm text-stone-700">{assignment?.courseTitle} · {assignment?.batchCode} · Week {item.weekNumber}</p>
                <p className="text-sm text-stone-700">{format.formatRange(new Date(item.startsAt), new Date(item.endsAt))} ({item.timezone}) · {labels[item.status]}</p>
                {item.prepNotes && <p className="whitespace-pre-wrap text-sm">{item.prepNotes}</p>}
                <button type="button" className={buttonClass} aria-expanded={openAttendance === item.id}
                  onClick={() => setOpenAttendance(openAttendance === item.id ? "" : item.id)}>Attendance</button>
                {openAttendance === item.id && <ClassAttendance key={item.id} session={item} />}
                {activeClass && <div className="flex flex-wrap gap-2">
                  {item.meetingUrl && <a className={buttonClass} href={item.meetingUrl} target="_blank" rel="noopener noreferrer">Open {item.provider}</a>}
                  {item.status==="ONGOING"&&!item.googleMeetClosing&&<button className={buttonClass} type="button" disabled={Boolean(recording)} onClick={() => {setRecording(item);window.scrollTo(0,0)}}>Recording controls</button>}
                  {item.status === "SCHEDULED" && <button className={buttonClass} type="button" disabled={pending} onClick={() => selectEdit(item)}>Edit</button>}
                  <button className={buttonClass} type="button" disabled={pending} onClick={() => void changeStatus(item, item.googleMeetClosing ?? (item.status === "SCHEDULED" ? "ONGOING" : "COMPLETED"))}>
                    {item.googleMeetClosing ? "Retry Google Meet closure" : item.status === "SCHEDULED" ? "Start class" : "End class"}
                  </button>
                  {!item.googleMeetClosing && <button className={buttonClass} type="button" disabled={pending} onClick={() => void changeStatus(item, "CANCELLED")}>Cancel class</button>}
                </div>}
                {item.status==="COMPLETED"&&(item.published?<a className="underline" href="/admin/recordings">Published recording</a>:<AdminUpload session={item}/>)}
              </li>
            );
          })}
        </ul>
      )}
      {!loading && !error && assignments.length > 0 && !classes.length && <p className="text-sm text-stone-700">There are no scheduled classes in this view.</p>}
      {(offset > 0 || hasMore) && <nav aria-label="Class pages" className="flex gap-2">
        <button className={buttonClass} type="button" disabled={loading || offset === 0} onClick={() => setOffset((value) => value - 50)}>Previous</button>
        <button className={buttonClass} type="button" disabled={loading || !hasMore} onClick={() => setOffset((value) => value + 50)}>Next</button>
      </nav>}
    </section>
  );
}
