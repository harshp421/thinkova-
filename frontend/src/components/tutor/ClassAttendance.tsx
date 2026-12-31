import { useEffect, useState } from "react";
import type { TutorClassSession } from "@shared/lib/class-session-schema";

type Report = {
  registered: number;
  linkOpened: number;
  present: number;
  recordings: number;
  students: { studentId: string; name: string; openedLink: boolean; status?: "PRESENT" | "ABSENT" }[];
};

export function ClassAttendance({ session }: { session: TutorClassSession }) {
  const endpoint = `/api/tutor/class-sessions/${encodeURIComponent(session.id)}/attendance`;
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [revision, refresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setReport(undefined);
    setError("");
    fetch(endpoint, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) }).then(async res => {
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not load attendance.");
      if (!controller.signal.aborted) setReport(data);
    }).catch(err => { if (!controller.signal.aborted) setError(err.name === "TimeoutError" ? "Attendance took too long to load." : err.message); });
    return () => controller.abort();
  }, [endpoint, revision]);

  async function mark(studentId: string, status: string) {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(endpoint, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ studentId, status }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      refresh(n => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save attendance.");
    } finally { setSaving(false); }
  }

  return <div className="space-y-3 rounded-xl bg-stone-50 p-4">
    <button type="button" className="text-sm underline" onClick={() => { setError(""); refresh(n => n + 1); }}>Refresh attendance</button>
    {error && <p role="alert">{error}</p>}
    {report ? <>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {([["Currently enrolled", report.registered], ["Requested meeting link", report.linkOpened], ["Confirmed present", report.present], ["Recording events", report.recordings]]).map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd className="font-semibold">{value}</dd></div>)}
      </dl>
      <ul className="divide-y">{report.students.map(student => <li key={student.studentId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <span>{student.name}{student.openedLink && " · Requested link"}</span>
        <select aria-label={`Attendance for ${student.name}`} className="rounded border bg-white p-1"
          value={student.status ?? ""} disabled={saving || !["ONGOING", "COMPLETED"].includes(session.status)}
          onChange={event => void mark(student.studentId, event.target.value)}>
          <option value="" disabled>Unmarked</option><option value="PRESENT">Present</option><option value="ABSENT">Absent</option>
        </select>
      </li>)}</ul>
    </> : !error && <p role="status">Loading attendance…</p>}
  </div>;
}
