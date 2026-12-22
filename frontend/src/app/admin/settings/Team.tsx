"use client";

import { ArrowRight, Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { adminRoles, type AdminDirectoryEntry } from "@shared/lib/admin-settings";
import { useAdminFormat } from "../AdminPreferences";
import { Avatar, endpoint, request, Status } from "./Profile";
import s from "./settings.module.css";

type StatusFilter = "All" | AdminDirectoryEntry["status"];
const filters: StatusFilter[] = ["All", "Active", "Invited", "Disabled"];
const pageSize = 8;
type Directory = { members: AdminDirectoryEntry[]; manageable: boolean; actor: string };

export default function Team({ invite, close, ownProfile }: { invite: boolean; close: () => void; ownProfile: () => void }) {
  const { date } = useAdminFormat();
  const [directory, setDirectory] = useState<Directory>();
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("");
  const [status, setStatus] = useState<StatusFilter>("All");
  const [page, setPage] = useState(0);
  const [member, setMember] = useState<AdminDirectoryEntry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modalError, setModalError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const open = invite || !!member;
  const directoryUrl = endpoint + "?view=team";
  useEffect(() => {
    const controller = new AbortController();
    void request<Directory>(directoryUrl, undefined, controller.signal).then(setDirectory)
      .catch(problem => { if (!controller.signal.aborted) setError(problem.message); });
    return () => controller.abort();
  }, [directoryUrl]);
  useEffect(() => { if (open && !dialog.current?.open) dialog.current?.showModal(); }, [open, directory]);

  function dismiss() { setMember(undefined); close(); setModalError(""); }
  async function mutate(url: string, body: object, message: string, inDialog = false) {
    setBusy(true); setError(""); setModalError(""); setNotice("");
    try {
      await request(url, body);
      if (inDialog) dismiss();
      setNotice(message);
      setDirectory(await request<Directory>(directoryUrl));
    } catch (problem) { (inDialog ? setModalError : setError)((problem as Error).message); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (member) void mutate(endpoint, { action: "member", id: member.id, role: data.get("role"), disabled: data.has("disabled") }, "Admin updated.", true);
    else void mutate("/api/admin/admin-invites", { email: data.get("email") }, "Admin invitation sent.", true);
  }

  const members = directory?.members ?? [];
  const visible = members.filter(item => (status === "All" || item.status === status) && (!role || item.role === role) &&
    [item.fullName, item.username, item.email].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())));
  const current = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1));
  const start = current * pageSize;
  const count = visible.slice(start, start + pageSize);
  const canManage = directory?.manageable;

  return <section className={s.card + " " + s.team}>
    <div className={s.filters}>
      <label className={s.search}><Search size={18} /><input type="search" aria-label="Search by name or email" placeholder="Search by name or email" value={query}
        onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
      <select className={s.pill} aria-label="Role" value={role} onChange={event => { setRole(event.target.value); setPage(0); }}>
        <option value="">Role</option>{["Full administrator", ...adminRoles].map(value => <option key={value}>{value}</option>)}
      </select>
      <select className={s.pill} aria-label="Status" value={status} onChange={event => { setStatus(event.target.value as StatusFilter); setPage(0); }}>
        {filters.map(value => <option key={value} value={value}>{value === "All" ? "Status" : value}</option>)}
      </select>
    </div>
    <nav className={s.tabs + " " + s.teamTabs} aria-label="Admin status">{filters.map(value => <button key={value} type="button"
      aria-current={status === value ? "page" : undefined} onClick={() => { setStatus(value); setPage(0); }}>
      {value} <span>{value === "All" ? members.length : members.filter(item => item.status === value).length}</span></button>)}</nav>
    <Status notice={notice} error={error} />
    <div className={s.table}><table><thead><tr>
      {["Admin", "Role", "Areas", "2-step", "Last active", "Added", "Status", ""].map(label => <th key={label}>{label || <span className={s.visuallyHidden}>Actions</span>}</th>)}
    </tr></thead><tbody>
      {count.map(item => <tr key={item.id}>
        <td><div className={s.identity}><Avatar name={item.fullName || item.username} /><span><strong>{item.fullName || item.username}</strong><small>{item.email}</small></span></div></td>
        <td>{item.role}</td><td>{item.status === "Invited" ? "—" : item.areas.length}</td>
        <td>{item.status === "Invited" ? "—" : "On"}</td>
        <td><strong>{item.lastActive ? Date.now() - Date.parse(item.lastActive) < 86400_000 ? "Today" :
          date(item.lastActive, { day: "numeric", month: "short" }) : "—"}</strong></td>
        <td>{item.createdAt ? (item.status === "Invited" ? "Invited " + date(item.createdAt, { day: "numeric", month: "short" }) :
          date(item.createdAt, { month: "short", year: "numeric" })) : "—"}</td>
        <td><span className={s.badge} data-status={item.status}>{item.status}</span></td>
        <td>{(canManage || item.id === directory?.actor) && <button className={s.textButton} disabled={busy} onClick={() => {
          if (item.id === directory?.actor) ownProfile();
          else if (item.status === "Invited") void mutate("/api/admin/admin-invites", { email: item.email }, "Invitation resent.");
          else setMember(item);
        }}>{item.status === "Invited" ? "Resend" : "Manage"} <ArrowRight size={15} /></button>}</td>
      </tr>)}
      {!count.length && <tr><td colSpan={8}>{directory ? "No administrators match these filters." : error ? "Directory unavailable." : "Loading administrators…"}</td></tr>}
    </tbody></table></div>
    <div className={s.tableFoot}><p>{count.length ? "Showing " + (start + 1) + "–" + (start + count.length) : "Showing 0"} of {visible.length} admins</p>
      <div className={s.inline}><button className={s.pill} disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button>
        <button className={s.primary} disabled={start + pageSize >= visible.length} onClick={() => setPage(current + 1)}>Next</button></div>
    </div>
    {open && directory && <dialog ref={dialog} className={s.dialog} onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
      <form onSubmit={submit}><h2>{member ? "Manage administrator" : "Invite admin"}</h2>
        {canManage ? member ? <>
          <p>{member.fullName || member.email}</p>
          <label className={s.field}>Role<select name="role" defaultValue={member.role === "Full administrator" ? adminRoles[0] : member.role}>
            {adminRoles.map(value => <option key={value}>{value}</option>)}</select></label>
          <label className={s.inline}><input type="checkbox" name="disabled" defaultChecked={member.status === "Disabled"} /> Disable portal access</label>
        </> : <>
          <p>A 24-hour setup link grants Full administrator access.</p>
          <label className={s.field}>Work email<input name="email" type="email" maxLength={254} required /></label>
        </> : <p>Your role cannot manage administrators.</p>}
        <Status error={modalError} />
        <div className={s.actions}><button type="button" className={s.pill} disabled={busy} onClick={dismiss}>Cancel</button>
          {canManage && <button className={s.primary} disabled={busy}>{member ? "Save changes" : "Send invitation"}</button>}</div>
      </form>
    </dialog>}
  </section>;
}
