"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, Building2, CheckCircle2, ChevronRight, Inbox, RefreshCw, ShieldCheck, Video } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { activateSchool, loadSchools, registerSchool, type Entry, type Queue } from "@/lib/school-approvals";

const tabs: Queue[] = ["Callbacks", "Pending approval", "Active"];
const empty = {
  Callbacks: "No new school callbacks.",
  "Pending approval": "No schools are waiting for approval.",
  Active: "No active schools yet.",
};
const input = "mt-2 block h-11 w-full rounded-lg border border-stone-300 bg-white px-3 font-normal";
const action = "inline-flex items-center justify-center gap-2 rounded-xl bg-[#191b20] px-5 py-3 font-semibold text-white hover:bg-stone-700 disabled:opacity-50";

export default function SchoolApprovals() {
  const [queue, setQueue] = useState<Queue>("Callbacks");
  const [rows, setRows] = useState<Entry[]>([]);
  const [selected, select] = useState<Entry>();
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const generation = useRef(0);

  const load = useCallback(async (tab: Queue, next?: string, focusId?: string) => {
    const version = ++generation.current;
    setLoading(true);
    setError("");
    setQueue(tab);
    if (!next) {
      select(undefined);
      setRows([]);
      setCursor(undefined);
    }
    try {
      const page = await loadSchools(tab, next);
      if (version !== generation.current) return;
      setRows(previous => next ? [...previous, ...page.items] : page.items);
      setCursor(page.nextCursor);
      if (!next) select(focusId ? page.items.find(item => item.id === focusId) : page.items[0]);
    } catch (err) {
      if (version === generation.current) setError(err instanceof Error ? err.message : "Could not load schools.");
    } finally {
      if (version === generation.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load("Callbacks");
    return () => { generation.current++; };
  }, [load]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || loading || saving || queue === "Active") return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      if ("schoolName" in selected) {
        const saved = await registerSchool(selected, new FormData(event.currentTarget));
        setNotice("Callback linked to school " + saved.schoolUid + ". Check its status before approval.");
        await load("Pending approval", undefined, saved.id);
      } else {
        await activateSchool(selected.id);
        setNotice(selected.officialName + " is active. School UID " + selected.schoolUid + ". Assign a batch and course before checkout.");
        await load("Active", undefined, selected.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save. Refresh and check the school status.");
    } finally {
      setSaving(false);
    }
  }

  const lead = selected && "schoolName" in selected ? selected : undefined;
  const school = selected && "schoolUid" in selected ? selected : undefined;
  return <div className="min-h-screen bg-[#f5f4ef] text-sm text-[#191b20]">
    <header className="bg-[#111217] text-white">
      <nav className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Logo href="/admin/schools" imageClassName="h-7 sm:h-8" />
        <a href="/admin/tutors" className="ml-auto mr-4 font-medium hover:underline">Tutors</a>
        <a href="/admin/course-reviews" className="mr-4 font-medium hover:underline">Course reviews</a>
        <a href="/admin/portfolios" className="mr-4 font-medium hover:underline">Portfolios</a>
        <a href="/admin/calendar" className="mr-4 font-medium hover:underline">Calendar</a>
        <a href="/admin/recordings" className="flex items-center gap-2 font-medium hover:underline"><Video size={17}/> Recordings</a>
      </nav>
    </header>
    <main id="main" className="mx-auto max-w-6xl px-5 py-8 sm:px-8 sm:py-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-stone-600"><ShieldCheck size={16}/> Administration</p>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">School approvals</h1>
        </div>
        <button disabled={loading || saving} onClick={() => { setNotice(""); void load(queue); }}
          className="flex items-center gap-2 rounded-lg border border-stone-300 bg-white px-4 py-2 font-medium">
          <RefreshCw size={15} className={loading ? "animate-spin" : ""}/> Refresh
        </button>
      </div>
      <div className="mb-6 mt-7 flex gap-4 border-b border-stone-300 sm:gap-8">
        {tabs.map(tab => <button key={tab} aria-pressed={queue === tab} disabled={saving}
          onClick={() => { setNotice(""); void load(tab); }}
          className={"border-b-[3px] pb-3 font-semibold " + (queue === tab ? "border-[#ff6026]" : "border-transparent text-stone-500")}>{tab}</button>)}
      </div>
      {notice && <p role="status" className="mb-5 flex gap-2 rounded-xl bg-emerald-100 p-4 text-emerald-950"><CheckCircle2 size={18} className="shrink-0"/>{notice}</p>}
      {error && <p role="alert" className="mb-5 rounded-xl bg-red-100 p-4 text-red-900">{error}</p>}
      <div className="grid items-start gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section aria-label="School queue" aria-busy={loading} className="max-h-72 divide-y divide-stone-200 overflow-y-auto rounded-2xl border border-stone-200 bg-white md:max-h-[70vh]">
          {rows.map(row => <button key={row.id} disabled={saving} aria-pressed={selected?.id === row.id}
            className={"flex w-full items-center gap-3 p-4 text-left hover:bg-stone-50 " + (selected?.id === row.id ? "bg-orange-50 shadow-[inset_4px_0_0_#ff6026]" : "")}
            onClick={() => { select(row); setError(""); setNotice(""); }}>
            <Building2 size={20} className="shrink-0 text-stone-500"/>
            <span className="min-w-0 flex-1 break-words"><strong className="block">{"schoolName" in row ? row.schoolName : row.officialName}</strong>
              <span className="mt-1 block text-xs text-stone-600">{row.city} · {"schoolName" in row ? row.name : row.schoolUid}</span>
            </span><ChevronRight size={16} className="shrink-0"/>
          </button>)}
          {loading ? <p className="p-6" role="status">Loading schools…</p> : !rows.length && !error ?
            <p className="flex items-center gap-3 p-6"><Inbox size={20}/>{empty[queue]}</p> : null}
          {cursor && <button className="w-full p-4 font-semibold underline" disabled={loading || saving} onClick={() => void load(queue, cursor)}>Load more</button>}
        </section>
        {selected && <section className="min-w-0 break-words rounded-2xl border border-stone-200 bg-white p-5 sm:p-7">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-500">{lead ? "Callback request" : queue}</p>
          <h2 className="text-2xl font-semibold tracking-tight">{lead?.schoolName ?? school?.officialName}</h2>
          <p className="mt-1 text-stone-600">{selected.city}{school && ", " + school.state}</p>
          <div className="my-5 rounded-xl bg-stone-100 p-4 leading-6">
            <p className="font-semibold">{lead ? lead.name + " · " + lead.role : school?.coordinatorName || "School contact"}</p>
            <p>{lead?.phone || school?.coordinatorPhone}</p>
            <p>{lead?.email || school?.coordinatorEmail}</p>
          </div>
          {school && <dl className="grid grid-cols-2 gap-4 border-t pt-5">
            <div className="col-span-2"><dt className="text-stone-600">School UID</dt><dd className="font-mono text-lg font-semibold">{school.schoolUid}</dd></div>
            <div><dt className="text-stone-600">Board</dt><dd className="font-semibold">{school.board}</dd></div>
            <div><dt className="text-stone-600">Lab capacity</dt><dd className="font-semibold">{school.labCapacity} students</dd></div>
          </dl>}
          {queue !== "Active" && <form key={selected.id} onSubmit={submit}>
            <fieldset disabled={saving || loading} className="mt-6 space-y-5">
              {lead ? <>
                <label className="block font-medium">State or union territory<input required name="state" maxLength={140} pattern=".*\S.*" className={input}/></label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="font-medium">Board<select required name="board" defaultValue="" className={input}>
                    <option disabled value="">Select board</option>
                    {["CBSE","ICSE","STATE","IB"].map(board => <option key={board}>{board}</option>)}
                  </select></label>
                  <label className="font-medium">Lab capacity<input required type="number" name="capacity" min={1} max={10000} className={input}/></label>
                </div>
                <p className="text-stone-600">Saving creates a pending school profile. A separate approval activates the school.</p>
              </> : <label className="flex items-start gap-3 border-t pt-5">
                <input required type="checkbox" className="mt-0.5 size-4 shrink-0 accent-orange-600"/>
                I verified the school identity and the details shown above.
              </label>}
              <button type="submit" className={action}>{saving ? "Saving…" : lead ? "Save for approval" : "Approve and activate"} <ArrowRight size={16}/></button>
            </fieldset>
          </form>}
        </section>}
      </div>
    </main>
  </div>;
}
