"use client";

import { useAdminFormat } from "../AdminPreferences";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Award, Check, Clock, Download, Search } from "lucide-react";
import { certificationStatuses, type CertificationDirectory, type CertificationRow } from "@shared/lib/admin-certification";
import { AdminDashboard } from "../AdminDashboard";
import styles from "./certification.module.css";

const base = "/admin/certification";
const api = "/api/admin/certification";
const learners = "/api/admin/learners";

function recordQuery(row: CertificationRow) {
  return new URLSearchParams({ studentId: row.studentId, id: row.id });
}
function recordLink(row: CertificationRow, issue = false) {
  return base + "?" + recordQuery(row) + (issue ? "&view=issue" : "");
}
async function request<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store", ...(body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : {}) });
  if (response.status === 401) window.location.assign("/login-admin?redirect=" + encodeURIComponent(window.location.pathname + window.location.search));
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Certification unavailable.");
  return data;
}
function Card({ children }: { children: ReactNode }) {
  return <section className={styles.card}>{children}</section>;
}
function Status({ status }: { status: CertificationRow["status"] }) {
  return <span className={styles.badge} data-status={status}>{status}</span>;
}
function Checklist({ row }: { row: CertificationRow }) {
  const { date } = useAdminFormat();
  const displayDate = (value: string) => date(value, { dateStyle: "medium" });
  const checks = [
    { label: "Modules completed", detail: row.modules.total ? row.modules.done + " of " + row.modules.total : "No module progress recorded", pass: row.modules.passed },
    { label: "Portfolio approved by teacher", detail: [row.portfolio.state, row.portfolio.reviewer, row.portfolio.reviewedAt && displayDate(row.portfolio.reviewedAt)].filter(Boolean).join(" · "), pass: row.portfolio.state === "Approved" },
    { label: "Attendance", detail: (row.attendance.percent === null ? "No completed classes recorded" : row.attendance.percent + "%") + " · minimum " + (row.attendance.minimum ?? 75) + "%", pass: row.attendance.passed },
    { label: "Fees", detail: row.fees.label, pass: row.fees.passed },
  ];
  return <Card><h2>Completion check</h2>
    <ul className={styles.checks}>{checks.map(({ label, detail, pass }) => <li key={label}>
      <span className={styles.checkIcon} data-pass={pass}>{pass ? <Check size={19} /> : <Clock size={19} />}</span>
      <div><strong>{label}</strong><small>{detail}</small></div>
    </li>)}</ul>
    {row.status === "Ready to issue" && <p className={styles.success}>All four checks passed. The learner is ready for a certificate.</p>}
  </Card>;
}
function Preview({ row, title, issued }: { row: CertificationRow; title: string; issued: boolean }) {
  const { date } = useAdminFormat();
  const displayDate = (value: string) => date(value, { dateStyle: "medium" });
  return <div className={styles.preview}>
    <Award size={35} aria-hidden="true" />
    <span>{title || "Certificate of completion"}</span>
    <h3>{row.name}</h3><p>has completed</p><strong>{row.course}</strong>
    {row.tutor && <small>Tutor · {row.tutor}</small>}
    {issued && row.certificate && <small>{displayDate(row.certificate.issuedAt)} · {row.certificate.id}</small>}
  </div>;
}

function Details({ row, issue, refresh }: { row: CertificationRow; issue: boolean; refresh: () => void }) {
  const { date } = useAdminFormat();
  const displayDate = (value: string) => date(value, { dateStyle: "medium" });
  const router = useRouter();
  const [title, setTitle] = useState(row.draft?.title || row.certificate?.title || "Certificate of completion");
  const [showOnProfile, setVisibility] = useState(row.draft?.showOnProfile ?? true);
  const [email, setEmail] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [revoke, setRevoke] = useState(false);
  const [parentMessage, setParentMessage] = useState(false);
  const [body, setBody] = useState("");
  const isIssued = row.status === "Issued";
  const isReady = row.status === "Ready to issue";
  const editing = issue && isReady;
  const route = { student: row.studentId, id: row.id };
  const pdf = learners + "?" + new URLSearchParams({ ...route, document: "certificate" });
  async function act(action: "issue" | "draft" | "revoke" | "remind" | "certificate" | "message") {
    setPending(true);
    setMessage("");
    try {
      const result = action === "certificate" || action === "message" ? await request<{ message: string }>(learners,
        action === "certificate" ? { ...route, kind: action } : {
          ...route, kind: action, id: "", subject: "Thinkova certificate update", text: body, channels: ["Email"], save: true,
        })
        : await request<{ message: string }>(api, { id: row.id, studentId: row.studentId, action, title, showOnProfile });
      setMessage(result.message);
      if (action === "issue" && email) {
        try {
          await request(learners, { ...route, kind: "certificate" });
          setMessage("Certificate issued and emailed.");
        } catch (error) {
          setMessage("Certificate issued. " + (error instanceof Error ? error.message : "Email could not be confirmed."));
        }
      }
      if (action === "issue") router.replace(recordLink(row));
      if (action === "message") { setParentMessage(false); setBody(""); }
      setRevoke(false);
      refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Action unavailable.");
    } finally { setPending(false); }
  }
  return <>
    <header className={styles.heading}><div>
      <div className={styles.crumb}><Link href={base}>Certification</Link> / {editing ? "Issue" : "Completion check"}</div>
      <h1>{editing ? "Issue certificate" : row.name} {!editing && <Status status={row.status} />}</h1>
      <p>{[row.studentId, row.course, row.batch].filter(Boolean).join(" · ")}</p>
    </div><div className={styles.actions}>
      <Link className={styles.button} href={base + "?status=" + encodeURIComponent(row.status)}>Back to certification</Link>
      {isIssued && <><button disabled={pending} onClick={() => void act("certificate")}>Resend to parent</button>
        <a className={styles.primary} href={pdf}><Download size={16} /> Download PDF</a></>}
    </div></header>
    {message && <p role="status" className={styles.notice}>{message}</p>}
    <div className={styles.columns}>
      <div>
        {isIssued && <Card><h2>Certificate</h2><Preview row={row} title={row.certificate?.title || title} issued /></Card>}
        <Checklist row={row} />
        {editing ? <Card><h2>Certificate details</h2>
          <div className={styles.fields}>
            <label>Title<input maxLength={180} value={title} onChange={event => setTitle(event.target.value)} /></label>
            <label>Certificate ID<input value="Assigned on issue" readOnly /></label>
            <label>Issue date<input value="Set on issue" readOnly /></label>
            <label>Signed by<input value="Signed-in administrator" readOnly /></label>
          </div>
          <label className={styles.option}><input type="checkbox" checked={email} onChange={event => setEmail(event.target.checked)} /> Email the certificate to the parent</label>
          <label className={styles.option}><input type="checkbox" checked={showOnProfile} onChange={event => setVisibility(event.target.checked)} /> Show it on the learner’s profile</label>
        </Card> : !isIssued && <Card><h2>Portfolio</h2>
          <dl className={styles.details}>
            <div><dt>Project</dt><dd>{row.portfolio.title || "—"}</dd></div>
            <div><dt>Status</dt><dd>{row.portfolio.state}</dd></div>
            <div><dt>Submitted</dt><dd>{row.portfolio.submittedAt ? displayDate(row.portfolio.submittedAt) + " · Version " + row.portfolio.version : "—"}</dd></div>
            <div><dt>Reviewer</dt><dd>{row.portfolio.reviewer || row.tutor || "—"}</dd></div>
            <div><dt>Teacher feedback</dt><dd>{row.portfolio.feedback || "—"}</dd></div>
          </dl>
        </Card>}
      </div>
      <aside>
        {editing ? <Card><h2>Preview</h2><Preview row={row} title={title} issued={false} />
          <div className={styles.stack}>
            <button className={styles.primary} disabled={pending || !title.trim()} onClick={() => void act("issue")}>Issue certificate</button>
            <button disabled={pending || !title.trim()} onClick={() => void act("draft")}>Save as draft</button>
          </div>
        </Card> : <>
          <Card><h2>{isIssued ? "Issued details" : "Learner"}</h2><dl className={styles.details}>
            {row.certificate ? <>
              <div><dt>Certificate ID</dt><dd>{row.certificate.id}</dd></div>
              <div><dt>Issued on</dt><dd>{displayDate(row.certificate.issuedAt)}</dd></div>
              <div><dt>Issued by</dt><dd>{row.certificate.issuedBy || "—"}</dd></div>
              <div><dt>Learner profile</dt><dd>{isIssued && row.certificate.showOnProfile ? "Visible" : "Hidden"}</dd></div>
              {isIssued && <div><dt>Verification</dt><dd><Link href={"/verify-certificate?" + new URLSearchParams({ id: row.certificate.id })}>Verify certificate</Link></dd></div>}
            </> : <>
              <div><dt>Learner</dt><dd><Link href={"/admin/learners?" + new URLSearchParams({ student: row.studentId, tab: "Enrolments" })}>{row.name}</Link></dd></div>
              <div><dt>Grade</dt><dd>{row.grade || "—"}</dd></div>
              <div><dt>Batch</dt><dd>{row.batch || "—"}</dd></div>
              <div><dt>Tutor</dt><dd>{row.tutor || "—"}</dd></div>
              <div><dt>Enrolled</dt><dd>{row.enrolledAt ? displayDate(row.enrolledAt) : "—"}</dd></div>
            </>}
          </dl></Card>
          {!isIssued && row.status !== "Revoked" && <Card><h2>Actions</h2><div className={styles.stack}>
            {row.status === "Waiting for teacher" && row.portfolio.state === "Under review" && <button className={styles.primary} disabled={pending} onClick={() => void act("remind")}>Remind teacher</button>}
            <button disabled={pending} onClick={() => setParentMessage(!parentMessage)}>Message parent</button>
            {parentMessage && <form onSubmit={event => { event.preventDefault(); void act("message"); }}>
              <label>Message to parent<textarea required maxLength={2000} value={body} onChange={event => setBody(event.target.value)} /></label>
              <button disabled={pending || !body.trim()} type="submit">Send email</button>
            </form>}
            {isReady ? <Link className={styles.primary} href={recordLink(row, true)}>Issue certificate</Link> : <button disabled>Issue certificate</button>}
          </div></Card>}
          <Card><h2>Activity</h2>{row.activity.length ? <ul className={styles.activity}>{row.activity.map((event, index) =>
            <li key={index}><strong>{event.label}</strong><small>{displayDate(event.at)}</small></li>)}</ul> : <p>No activity recorded.</p>}</Card>
          {isIssued && <Card><h2>Revoke certificate</h2><p>Revoking removes the certificate from the learner’s profile and disables downloads.</p>
            {revoke ? <div className={styles.actions}><button disabled={pending} onClick={() => setRevoke(false)}>Cancel</button>
              <button disabled={pending} className={styles.primary} onClick={() => void act("revoke")}>Confirm revocation</button></div>
              : <button disabled={pending} onClick={() => setRevoke(true)}>Revoke certificate</button>}
          </Card>}
        </>}
      </aside>
    </div>
  </>;
}

function Directory({ data, query, course, status, page, update }: {
  data?: CertificationDirectory; query: string; course: string; status: string; page: number;
  update: (values: Record<string, string>) => void;
}) {
  return <>
    <header className={styles.heading}><div><div className={styles.crumb}>Certification / Completion check</div><h1>Certification</h1>
      <p>Check course completion and tutor approvals before issuing certificates.</p></div></header>
    {data && <div className={styles.stats}>
      {([["Ready to issue", data.counts["Ready to issue"]], ["Waiting for teacher", data.counts["Waiting for teacher"]], ["Issued this month", data.issuedThisMonth]]).map(([label, value]) =>
        <Card key={label}><strong>{value}</strong><small>{label}</small></Card>)}
    </div>}
    <Card><div className={styles.filters}>
      <label><Search size={18} /><input aria-label="Search by learner or course" placeholder="Search by learner, ID or course" value={query}
        onChange={event => update({ q: event.target.value, page: "0" })} /></label>
      <select aria-label="Filter by course" value={course} onChange={event => update({ course: event.target.value, page: "0" })}>
        <option value="">All courses</option>{data?.courses.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </div>
    <nav className={styles.tabs} aria-label="Certification status">{certificationStatuses.map(value => <button key={value}
      aria-pressed={status === value} onClick={() => update({ status: value, page: "0" })}>{value} <small>{data?.counts[value]}</small></button>)}</nav>
    {!data ? <p role="status">Loading certification records…</p> : data.rows.length ? <div className={styles.tableWrap}><table>
      <thead><tr>{["Learner", "Course", "Modules", "Portfolio", "Attendance", "Status", "Action"].map(value => <th key={value}>{value}</th>)}</tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.id}>
        <td><strong>{row.name}</strong><small>{row.studentId}</small></td><td>{row.course}</td>
        <td>{row.modules.total ? row.modules.done + " of " + row.modules.total : "—"}</td><td>{row.portfolio.state}<small>{row.portfolio.reviewer}</small></td>
        <td>{row.attendance.percent === null ? "—" : row.attendance.percent + "%"}</td><td><Status status={row.status} /></td>
        <td><Link href={recordLink(row, row.status === "Ready to issue")}>{row.status === "Ready to issue" ? "Issue →" : "View →"}</Link></td>
      </tr>)}</tbody>
    </table></div> : <p>No learners match this view.</p>}
    {!!data && <footer className={styles.footer}><small>{data.total ? "Showing " + (page * 8 + 1) + "–" + (page * 8 + data.rows.length) + " of " + data.total + " enrolments" : "0 enrolments"}</small>
      <div className={styles.actions}><button disabled={!page} onClick={() => update({ page: String(page - 1) })}>Previous</button>
        <button className={styles.primary} disabled={(page + 1) * 8 >= data.total} onClick={() => update({ page: String(page + 1) })}>Next</button></div></footer>}
    </Card>
  </>;
}

export default function Certification() {
  const params = useSearchParams();
  const id = params.get("id"), studentId = params.get("studentId");
  const status = params.get("status") || "Ready to issue";
  const course = params.get("course") || "", query = params.get("q") || "";
  const page = Number(params.get("page")) || 0;
  const path = id && studentId ? new URLSearchParams({ id, studentId }) : new URLSearchParams({ q: query, course, status, page: String(page) });
  const apiUrl = api + "?" + path;
  const [directory, setDirectory] = useState<CertificationDirectory>();
  const [row, setRow] = useState<CertificationRow>();
  const [error, fail] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    const timeout = setTimeout(() => {
      const load = id ? request<CertificationRow>(apiUrl, undefined, controller.signal).then(setRow)
        : request<CertificationDirectory>(apiUrl, undefined, controller.signal).then(setDirectory);
      void load.catch(error => { if (!controller.signal.aborted) fail(error.message); });
    }, id ? 0 : 180);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [apiUrl, id, version]);
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") setVersion(value => value + 1); }, 120000);
    return () => clearInterval(timer);
  }, []);
  function update(values: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) next.set(key, value);
    window.history.replaceState(null, "", base + "?" + next);
  }
  return <AdminDashboard activePath={base} module={<main className={styles.page} id="main">
    {error && <p role="alert" className={styles.notice}>{error} <button onClick={refresh}>Retry</button> {id && <Link href={base}>Back to certification</Link>}</p>}
    {id ? row?.id === id && row.studentId === studentId ? <Details key={id} row={row} issue={params.get("view") === "issue"} refresh={refresh} />
      : !error && <p role="status">Loading completion check…</p>
      : <Directory data={directory} query={query} course={course} status={status} page={page} update={update} />}
  </main>} />;
}
