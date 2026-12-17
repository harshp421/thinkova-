"use client";

import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";

type Tutor = { id: string; userId?: string; invitePending?:boolean; fullName: string; email: string; phone: string; backgroundVerified: boolean; availability?: string };

export default function TutorReview() {
  const [active,setActive]=useState(false);
  const [rows, setRows] = useState<Tutor[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load(next?: string, signal?: AbortSignal) {
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({ status: active?"ACTIVE":"INACTIVE", limit: "25" });
      if (next) params.set("cursor", next);
      const res = await fetch("/api/admin/tutors?" + params, { cache: "no-store", signal });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.items)) throw new Error(data.error || "Unable to load tutor profiles.");
      if (signal?.aborted) return;
      setRows(previous => next ? [...previous, ...data.items] : data.items);
      setCursor(data.nextCursor);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "Unable to load tutors.");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    return () => controller.abort();
  }, [active]);

  async function approve(tutor: Tutor) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch("/api/admin/tutors", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: tutor.id, status: "ACTIVE", expectedStatus: "INACTIVE", backgroundVerified: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.success || data.id !== tutor.id) throw new Error(data.error || "Approval could not be confirmed.");
      setRows(previous => previous.filter(row => row.id !== tutor.id));
      setNotice(tutor.fullName + " can now sign in. Assign a batch and course to enable teaching.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh to confirm approval.");
    } finally { setBusy(false); }
  }

  return <main id="main" className="min-h-screen bg-[#f5f4ef] px-5 py-10 text-sm text-stone-900">
    <div className="mx-auto max-w-3xl space-y-5">
      <nav className="flex items-center justify-between font-medium">
        <a className="underline" href="/admin/schools">School approvals</a>
        <button disabled={busy} onClick={() => void load()}>Refresh</button>
      </nav>
      <h1 className="text-3xl font-semibold tracking-tight">Tutor verification</h1>
      <InviteTutor refresh={()=>void load()} />
      <p className="text-stone-600">Review applications and inactive accounts. Confirm identity and background checks before granting dashboard access.</p>
      {notice && <p className="rounded-lg bg-emerald-100 p-4" role="status">{notice}</p>}
      {error && <p className="rounded-lg bg-red-100 p-4" role="alert">{error}</p>}
      <button type="button" aria-pressed={active} onClick={()=>{setRows([]);setCursor(undefined);setActive(value=>!value);}}>{active?"Show tutors awaiting approval":"View active tutor availability"}</button>
      {rows.map(tutor => <form key={tutor.id} className="space-y-4 break-words rounded-2xl border bg-white p-6"
        onSubmit={event => { event.preventDefault(); void approve(tutor); }}>
        <h2 className="text-xl font-semibold">{tutor.fullName}</h2>
        <p>{tutor.email} · {tutor.phone}</p>
        {active ? <p>{tutor.availability || "Availability has not been set."}</p> : tutor.invitePending ? <p>Waiting for activation. Create another invitation for this email if the link expires.</p> : !tutor.userId ? <p>Link a tutor login before activation.</p> : <>
          <label className="flex items-start gap-2"><input type="checkbox" required className="mt-1 accent-orange-600"/>
            I verified this tutor’s identity, contact details and background.</label>
          <button disabled={busy} className="flex items-center gap-2 rounded-lg bg-stone-900 px-4 py-3 font-semibold text-white disabled:opacity-50">
            <ShieldCheck size={17}/> Approve tutor
          </button>
        </>}
      </form>)}
      {busy && <p role="status">Updating tutor list…</p>}
      {!busy && !error && !rows.length && !cursor && <p>{active?"No active tutors.":"No inactive tutors to review."}</p>}
      {cursor && <button disabled={busy} onClick={() => void load(cursor)}>Load more</button>}
    </div>
  </main>;
}

function InviteTutor({refresh}:{refresh:()=>void}) {
  const [link,setLink]=useState("");
  const [error,setError]=useState("");
  const [saving,setSaving]=useState(false);
  return <form className="grid gap-4 rounded-2xl bg-white p-6" onChange={()=>{setLink("");setError("")}}
    onSubmit={async event=>{
      event.preventDefault();
      const form=new FormData(event.currentTarget);
      setSaving(true);setLink("");setError("");
      try {
        const res=await fetch("/api/admin/tutor-invites",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({fullName:form.get("fullName"),email:form.get("email"),phone:form.get("phone"),backgroundVerified:form.has("verified")})});
        const data=await res.json();
        if(!res.ok || !data.code) throw Error(data.error || "Invitation failed.");
        setLink(location.origin+"/signup-tutor#invite="+data.code);
        refresh();
      } catch(e){setError(e instanceof Error?e.message:"Invitation failed.")}
      finally{setSaving(false)}
    }}>
    <h2 className="text-xl font-semibold">Invite a tutor</h2>
    <p>Share the single-use link privately with the tutor, together with the exact name and email entered here. A new link replaces any previous invitation for this email.</p>
    <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-3">
      <label>Full name<input required name="fullName" minLength={2} maxLength={100} className="mt-1 w-full rounded-lg border p-3"/></label>
      <label>Email<input required name="email" type="email" className="mt-1 w-full rounded-lg border p-3"/></label>
      <label>Mobile number<input required name="phone" type="tel" pattern="[0-9]{10}" placeholder="10 digits" className="mt-1 w-full rounded-lg border p-3"/></label>
      <label className="sm:col-span-3"><input required type="checkbox" name="verified"/> Identity and background checks completed</label>
    </fieldset>
    <button disabled={saving} className="justify-self-start rounded-full bg-black px-5 py-3 text-white">{saving?"Creating…":"Create invitation"}</button>
    {link && <label>Private invite link · Valid for 24 hours<input readOnly onFocus={e=>e.target.select()} className="mt-2 w-full rounded-lg border p-3" value={link}/></label>}
    {error && <p role="alert">{error}</p>}
  </form>
}
