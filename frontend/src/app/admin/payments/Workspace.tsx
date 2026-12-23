"use client";
import { useEffect, useState, useRef, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { Search, ArrowUpRight, RefreshCw, Download, Printer, X } from "lucide-react";
import { AdminDashboard } from "../AdminDashboard";
import { Avatar, Badge, Modal } from "../learners/Common";
import s from "../learners/learners.module.css";
import css from "../batches/batches.module.css";
import drawer from "../learners/actions.module.css";
import { money, date, indiaDay, type Profile } from "@shared/lib/admin-learners";
import {
  failedPayment,
  paidPayment,
  pendingPayment,
  type PaymentDirectory,
  type PaymentRow,
  type RefundRow,
} from "@shared/lib/admin-payments";

const endpoint = "/api/admin/payments";
const base = "/admin/payments";
const rowUrl = (row: PaymentRow, view: string) => base + "?" + new URLSearchParams({ view, key: row.key });
const learnerLink = (id: string) => "/admin/learners?student=" + encodeURIComponent(id) + "&tab=Payments";
const titleReason = (value: string) =>
  ({
    CLIENT_WITHDRAWAL: "Parent request",
    BATCH_CANCELLED: "Batch cancelled",
    DEMO_DAY_GUARANTEE: "Demo day guarantee",
  })[value] || value;
async function request<T>(path = "", body?: object): Promise<T> {
  const response = await fetch(endpoint + path, {
    cache: "no-store",
    ...(body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Payment service unavailable.");
  return data;
}
function Heading({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <header className={s.row}>
      <div>
        <div className={s.crumb}>
          <Link href={base}>Payments</Link> / <strong>{title === "Payments" ? "Students" : title}</strong>
        </div>
        <h1>{title}</h1>
        <p className={s.sub}>{subtitle}</p>
      </div>
      <div className={s.actions}>{children}</div>
    </header>
  );
}
function Back({ label = "Back to payments" }: { label?: string }) {
  return (
    <Link className={s.btn} href={base}>
      {label}
    </Link>
  );
}
function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className={css.facts}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
function Learner({ row }: { row: PaymentRow | RefundRow }) {
  return (
    <div className={s.flex}>
      <Avatar name={row.name} />
      <div>
        <b>
          <Link href={learnerLink(row.studentId)}>{row.name}</Link>
        </b>
        <small>Parent: {row.parent}</small>
      </div>
    </div>
  );
}
function Pager({
  total,
  page,
  setPage,
  size = 7,
}: {
  total: number;
  page: number;
  setPage: (page: number) => void;
  size?: number;
}) {
  return (
    <div className={s.row}>
      <span>
        Showing {total ? Math.min(page * size + 1, total) : 0}–{Math.min((page + 1) * size, total)} of {total}
      </span>
      <div className={s.actions}>
        <button className={s.btn} disabled={!page} onClick={() => setPage(page - 1)}>
          Previous
        </button>
        <button className={s.primary} disabled={(page + 1) * size >= total} onClick={() => setPage(page + 1)}>
          Next
        </button>
      </div>
    </div>
  );
}
type Save = (body: object) => Promise<boolean>;
function Overview({ data, save, busy }: { data: PaymentDirectory; save: Save; busy: boolean }) {
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") || ""),
    [course, setCourse] = useState(""),
    [period, setPeriod] = useState(""),
    [tab, setTab] = useState(params.get("status") === "Failed" ? "Failed" : "All"),
    [page, setPage] = useState(0);
  const tabs = ["All", "Paid", "Pending", "Failed", "Check payment"];
  const match = (row: PaymentRow, t: string) =>
    t === "All" ||
    (t === "Paid" && paidPayment(row)) ||
    (t === "Pending" && pendingPayment(row)) ||
    (t === "Failed" && failedPayment(row)) ||
    (t === "Check payment" && row.status.startsWith("Check"));
  const rows = data.rows.filter(
    (r) =>
      (!course || r.course === course) &&
      (!period || (!!r.date && indiaDay(new Date(r.date)).startsWith(period))) &&
      [r.name, r.parent, r.studentId, r.id, r.reference, r.orderId].some((v) =>
        v?.toLowerCase().includes(q.toLowerCase().trim()),
      ),
  );
  const filtered = rows.filter((r) => match(r, tab)),
    current = Math.min(page, Math.max(0, Math.ceil(filtered.length / 7) - 1));
  return (
    <>
      <Heading title="Payments" subtitle="Paid, pending and failed payments for every learner.">
        <button
          className={s.btn}
          disabled={busy || !data.gatewayConfigured}
          onClick={() => save({ kind: "sync" })}
        >
          <RefreshCw size={14} /> Sync Cashfree
        </button>
      </Heading>
      <div className={s.stats}>
        <div className={s.card}>
          <strong>{money(data.collected)}</strong>Collected this month
          <small>
            Refunds {money(data.refunded)} · Net {money(data.collected - data.refunded)}
          </small>
        </div>
        <Link href={base + "?view=pending"} className={s.card}>
          <div className={s.row}>
            <strong>{money(data.pending)}</strong>
            <ArrowUpRight size={15} />
          </div>
          Pending · {data.pendingLearners} learners
        </Link>
        <button
          className={s.card}
          style={{ textAlign: "left" }}
          onClick={() => {
            setTab("Failed");
            setPage(0);
          }}
        >
          <div className={s.row}>
            <strong>{data.failed}</strong>
            <ArrowUpRight size={15} />
          </div>
          Failed payments
        </button>
        <Link href={base + "?view=refunds"} className={s.card}>
          <div className={s.row}>
            <strong>{data.awaiting}</strong>
            <ArrowUpRight size={15} />
          </div>
          Refunds to approve
        </Link>
      </div>
      {data.unlinked > 0 && (
        <div className={css.note}>
          {data.unlinked} order or payment records have no verified learner link. Excluded from learner
          totals.
        </div>
      )}
      <section className={s.card}>
        <div className={s.tools}>
          <label>
            <Search size={16} />
            <input
              value={q}
              placeholder="Search by learner, parent, student ID or payment ID"
              onChange={(e) => {
                setQ(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <select
            aria-label="Course"
            value={course}
            onChange={(e) => {
              setCourse(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Course</option>
            {[...new Set(data.rows.map((r) => r.course))].sort().map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <select
            aria-label="Date"
            value={period}
            onChange={(e) => {
              setPeriod(e.target.value);
              setPage(0);
            }}
          >
            <option value="">Date</option>
            {[...new Set(data.rows.flatMap((r) => (r.date ? [indiaDay(new Date(r.date)).slice(0, 7)] : [])))]
              .sort()
              .reverse()
              .map((v) => (
                <option key={v}>{v}</option>
              ))}
          </select>
        </div>
        <div className={s.tabs}>
          {tabs.map((t) => (
            <button
              key={t}
              aria-pressed={t === tab}
              onClick={() => {
                setTab(t);
                setPage(0);
              }}
            >
              {t} <span>{rows.filter((r) => match(r, t)).length}</span>
            </button>
          ))}
        </div>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                {["Learner", "Course", "Amount", "Method", "Date", "Status", ""].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.slice(current * 7, current * 7 + 7).map((r) => (
                <tr key={r.key}>
                  <td>
                    <Learner row={r} />
                  </td>
                  <td>
                    <b>{r.course}</b>
                    <small>{r.plan}</small>
                  </td>
                  <td>
                    <b>{money(r.amount)}</b>
                  </td>
                  <td>{r.method || "—"}</td>
                  <td>
                    {pendingPayment(r) ? "Due " : ""}
                    {date(r.date)}
                  </td>
                  <td>
                    <Badge value={r.status} />
                  </td>
                  <td>
                    <Link
                      className={s.link}
                      href={rowUrl(r, r.receipt ? "receipt" : pendingPayment(r) ? "remind" : "failed")}
                    >
                      {r.receipt ? "Receipt" : pendingPayment(r) ? "Remind" : "View"} →
                    </Link>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={7}>No payments match these filters.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pager page={current} setPage={setPage} total={filtered.length} />
      </section>
      <small>
        MongoDB ledger · Updated {new Date(data.checkedAt).toLocaleTimeString("en-IN")} ·{" "}
        {data.gatewayConfigured ? "Cashfree configured" : "Cashfree unavailable"}
      </small>
    </>
  );
}
function ReminderControls({
  rows,
  save,
  busy,
  single = false,
  drafts = [],
}: {
  rows: PaymentRow[];
  save: Save;
  busy: boolean;
  single?: boolean;
  drafts?: { id: string; input: { channels: string[]; template: string } }[];
}) {
  const [channels, setChannels] = useState(["Email"]),
    [template, setTemplate] = useState("Friendly reminder"),
    [when, setWhen] = useState("now"),
    [scheduled, setScheduled] = useState(""),
    [draftId, setDraftId] = useState<string>();
  const parents = new Set(rows.map((r) => r.parentId)).size;
  const ready = rows.length > 0 && channels.length > 0 && rows.every((r) => !!r.preview);
  function submit(draft = false) {
    if (!ready) return;
    void save({
      kind: "remind",
      items: rows.map((r) => ({ studentId: r.studentId, id: r.id, preview: r.preview })),
      channels,
      template,
      draft,
      id: draftId,
      ...(!draft && when === "later" && scheduled ? { when: new Date(scheduled).toISOString() } : {}),
    });
  }
  return (
    <section className={s.card}>
      <h2>{single ? "Reminder" : "Send reminder"}</h2>
      <p className={s.sub}>
        To {parents} parent{parents === 1 ? "" : "s"}
      </p>
      <div className={css.fields}>
        <span>Send through</span>
        <div className={s.chips}>
          {["Email", "WhatsApp", "SMS"].map((ch) => (
            <button
              key={ch}
              className={css.chip}
              aria-pressed={channels.includes(ch)}
              onClick={() =>
                setChannels((list) => (list.includes(ch) ? list.filter((v) => v !== ch) : [...list, ch]))
              }
            >
              {channels.includes(ch) ? "✓ " : ""}
              {ch}
            </button>
          ))}
        </div>
        <label>
          Template
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option>Friendly reminder</option>
            <option>Payment due</option>
          </select>
        </label>
        {drafts.length > 0 && (
          <label>
            Saved drafts
            <select
              value={draftId || ""}
              onChange={(e) => {
                const draft = drafts.find((d) => d.id === e.target.value);
                setDraftId(draft?.id);
                if (draft) {
                  setChannels(draft.input.channels);
                  setTemplate(draft.input.template);
                }
              }}
            >
              <option value="">Choose draft</option>
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className={css.note}>
          <div className={css.eyebrow}>Message preview</div>
          {rows[0]?.preview || "Select pending payments to preview the verified payment details."}
        </div>
        <label>
          When
          <select value={when} onChange={(e) => setWhen(e.target.value)}>
            <option value="now">Send now</option>
            <option value="later">Schedule</option>
          </select>
        </label>
        {when === "later" && (
          <label>
            Send at (local time)
            <input type="datetime-local" value={scheduled} onChange={(e) => setScheduled(e.target.value)} />
          </label>
        )}
        <div className={css.note}>
          One reminder per parent every 48 hours. Delivery is recorded on each learner’s Payments tab.
        </div>
        <button
          className={s.primary}
          disabled={busy || !ready || (when === "later" && !scheduled)}
          onClick={() => submit()}
        >
          {when === "later" ? "Schedule reminder" : "Send reminder"}
          {single ? "" : " to " + parents + " parents"}
        </button>
        <button className={s.btn} disabled={busy || !ready} onClick={() => submit(true)}>
          Save as draft
        </button>
      </div>
    </section>
  );
}
function Pending({ data, save, busy }: { data: PaymentDirectory; save: Save; busy: boolean }) {
  const [tab, setTab] = useState("All pending"),
    [page, setPage] = useState(0),
    [ids, setIds] = useState<string[]>([]);
  const all = data.rows.filter(pendingPayment),
    today = indiaDay(),
    end = indiaDay(new Date(Date.now() + 7 * 86400000));
  const filter = (r: PaymentRow, t: string) =>
    t === "All pending" ||
    (!!r.date &&
      (t === "Overdue"
        ? indiaDay(new Date(r.date)) < today
        : indiaDay(new Date(r.date)) >= today && indiaDay(new Date(r.date)) <= end));
  const rows = all.filter((r) => filter(r, tab)),
    current = Math.min(page, Math.max(0, Math.ceil(rows.length / 5) - 1)),
    selected = all.filter((r) => ids.includes(r.key));
  return (
    <>
      <Heading
        title="Pending payments"
        subtitle="Pick parents to remind. Each parent gets one reminder every 48 hours."
      >
        <Back />
      </Heading>
      <div className={css.layout}>
        <section className={s.card}>
          <div className={s.tabs}>
            {["All pending", "Overdue", "Due this week"].map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  setPage(0);
                }}
              >
                {t} <span>{all.filter((r) => filter(r, t)).length}</span>
              </button>
            ))}
          </div>
          <div className={s.scroll}>
            <table className={css.roster}>
              <thead>
                <tr>
                  {["", "Learner", "Course", "Amount", "Due", "Last reminder"].map((t) => (
                    <th key={t}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(current * 5, current * 5 + 5).map((r) => (
                  <tr key={r.key}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={"Select " + r.name}
                        style={{ accentColor: "#ff682b" }}
                        checked={ids.includes(r.key)}
                        disabled={!r.preview}
                        onChange={(e) =>
                          setIds((prev) =>
                            e.target.checked ? [...prev, r.key] : prev.filter((id) => id !== r.key),
                          )
                        }
                      />
                    </td>
                    <td>
                      <Learner row={r} />
                    </td>
                    <td>
                      {r.course}
                      <small>{r.plan}</small>
                    </td>
                    <td>
                      <b>{money(r.amount)}</b>
                    </td>
                    <td>
                      {r.date && indiaDay(new Date(r.date)) < today ? "Overdue · " : ""}
                      {date(r.date)}
                    </td>
                    <td>{date(r.last)}</td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={6}>No pending payments.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <small>{selected.length} selected</small>
          <Pager page={current} setPage={setPage} total={rows.length} size={5} />
        </section>
        <ReminderControls rows={selected} save={save} busy={busy} />
      </div>
    </>
  );
}
function Review({
  row,
  close,
  save,
  busy,
}: {
  row: RefundRow;
  close: () => void;
  save: Save;
  busy: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    [decision, decide] = useState("approve"),
    [amount, setAmount] = useState(row.amount / 100),
    [note, setNote] = useState("");
  useEffect(() => {
    ref.current?.showModal();
    return () => ref.current?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={drawer.drawer}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label="Review refund"
    >
      <div className={s.row}>
        <h2>Review refund</h2>
        <button aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <p className={s.sub}>
        {row.name} · {row.course}
      </p>
      <div className={css.fields}>
        <div className={css.note}>
          <Facts
            items={[
              ["Paid", money(row.paid) + " · " + (row.method || "—")],
              ["Reference", row.reference],
              ["Requested by", row.actor],
              ["Requested", date(row.requested, true)],
              ["Reason", titleReason(row.reason)],
              ["Status", row.status],
            ]}
          />
        </div>
        {row.canReview ? (
          <>
            <span>Decision</span>
            {["approve", "reject"].map((d) => (
              <label key={d} className={css.choice} data-selected={decision === d}>
                <input type="radio" name="decision" checked={decision === d} onChange={() => decide(d)} />
                {d === "approve" ? "Approve refund" : "Reject request"}
              </label>
            ))}
            {decision === "approve" && (
              <div className={css.two}>
                <label>
                  Refund amount (₹)
                  <input
                    type="number"
                    min={0.01}
                    max={row.amount / 100}
                    step="0.01"
                    value={amount}
                    onChange={(e) => setAmount(+e.target.value)}
                  />
                </label>
                <label>
                  Refund to
                  <input readOnly value={(row.method || "Payment") + " · original"} />
                </label>
              </div>
            )}
            <label>
              Note to parent
              <textarea
                rows={4}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={decision === "reject" ? "Reason for rejection" : "Optional approval note"}
              />
            </label>
            <div className={css.footer}>
              <button className={s.btn} onClick={close}>
                Cancel
              </button>
              <button
                className={s.primary}
                disabled={
                  busy ||
                  (decision === "reject" && !note.trim()) ||
                  (decision === "approve" && (amount <= 0 || amount > row.amount / 100))
                }
                onClick={async () => {
                  if (
                    confirm(
                      decision === "approve"
                        ? "Approve this refund through Cashfree?"
                        : "Reject this request?",
                    ) &&
                    (await save({
                      kind: "review",
                      student: row.studentId,
                      id: row.id,
                      decision,
                      note,
                      ...(decision === "approve" ? { amount: Math.round(amount * 100) } : {}),
                    }))
                  )
                    close();
                }}
              >
                {decision === "approve" ? "Approve refund" : "Reject request"}
              </button>
            </div>
          </>
        ) : (
          <p className={css.note}>
            {row.decision === "Requests"
              ? "Configured owner approval required."
              : row.note || "Decision recorded."}
          </p>
        )}
      </div>
    </dialog>
  );
}
function Refunds({ data, save, busy }: { data: PaymentDirectory; save: Save; busy: boolean }) {
  const [tab, setTab] = useState("Requests"),
    [page, setPage] = useState(0),
    [row, setRow] = useState<RefundRow>();
  const rows = data.refunds.filter((r) => r.decision === tab),
    current = Math.min(page, Math.max(0, Math.ceil(rows.length / 7) - 1));
  return (
    <>
      <Heading
        title="Refunds"
        subtitle="Review refund requests. Approved refunds go back to the original payment method."
      >
        <Back />
      </Heading>
      <section className={s.card}>
        <div className={s.tabs}>
          {["Requests", "Approved", "Rejected"].map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setPage(0);
              }}
            >
              {t} <span>{data.refunds.filter((r) => r.decision === t).length}</span>
            </button>
          ))}
        </div>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                {["Learner", "Course", "Paid", "Refund", "Reason", "Requested", "Status", ""].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(current * 7, current * 7 + 7).map((r) => (
                <tr key={r.id}>
                  <td>
                    <Learner row={r} />
                  </td>
                  <td>{r.course}</td>
                  <td>{money(r.paid)}</td>
                  <td>
                    <b>{money(r.amount)}</b>
                  </td>
                  <td>{titleReason(r.reason)}</td>
                  <td>{date(r.requested)}</td>
                  <td>
                    <Badge value={r.status === "PENDING_APPROVAL" ? "Awaiting approval" : r.status} />
                  </td>
                  <td>
                    <button className={s.link} onClick={() => setRow(r)}>
                      {r.decision === "Requests" ? "Review" : "View"} →
                    </button>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={8}>No refund requests in this category.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pager page={current} setPage={setPage} total={rows.length} />
      </section>
      {row && <Review row={row} close={() => setRow(undefined)} save={save} busy={busy} />}
    </>
  );
}
type Detail = {
  profile: Profile;
  history: {
    id: string;
    kind: string;
    channel: string;
    status: string;
    createdAt: string;
    sentAt?: string;
  }[];
  drafts: { id: string; input: { channels: string[]; template: string } }[];
};
function PaymentDetail({
  row,
  view,
  save,
  busy,
  revision,
}: {
  row: PaymentRow;
  view: string;
  save: Save;
  busy: boolean;
  revision: number;
}) {
  const [detail, setDetail] = useState<Detail>(),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    request<Detail>("?student=" + encodeURIComponent(row.studentId))
      .then((v) => {
        if (active) setDetail(v);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [row.studentId, revision]);
  const p = detail?.profile;
  const docUrl =
    "/api/admin/learners?" + new URLSearchParams({ student: row.studentId, document: "receipt", id: row.id });
  const person = (
    <section className={s.card}>
      <h2>Learner</h2>
      <Learner row={row} />
      <Facts
        items={[
          ["Student ID", row.studentId],
          ["Grade", p?.grade],
          ["Email", p?.email],
          ["WhatsApp", p?.phone],
          ["School", p?.school],
          ["Paid so far", p && money(p.paid)],
          ["Due", p && money(p.due)],
        ]}
      />
      <Link className={s.link} href={learnerLink(row.studentId)}>
        Open learner profile →
      </Link>
    </section>
  );
  const history = (
    <section className={s.card}>
      <h2>{view === "receipt" ? "Activity" : "Reminder history"}</h2>
      {detail?.history
        .filter((h) => h.id === row.id)
        .map((h, i) => (
          <div className={css.classLine} key={i}>
            {h.channel} · {h.status}
            <small>{date(h.sentAt || h.createdAt, true)}</small>
          </div>
        ))}
      {!detail?.history.some((h) => h.id === row.id) && <p className={s.sub}>No activity recorded.</p>}
    </section>
  );
  if (view === "receipt" && row.receipt)
    return (
      <>
        <Heading title="Receipt" subtitle={row.receipt + " · Issued " + date(row.date, true)}>
          <Back />
        </Heading>
        {error && <p role="alert">{error}</p>}
        <div className={css.layout}>
          <section className={s.card}>
            <div className={s.row}>
              <h2>thinkova</h2>
              <div>
                <div className={css.eyebrow}>Receipt</div>
                <b>{row.receipt}</b>
              </div>
            </div>
            <p className={s.sub}>{p?.gstin ? "GSTIN " + p.gstin : "Thinkova Learning"}</p>
            <div className={css.two}>
              <Facts
                items={[
                  ["Billed to", row.parent],
                  ["Email", p?.email],
                  ["Learner", row.name + " · " + row.studentId],
                ]}
              />
              <Facts
                items={[
                  ["Paid via", row.method],
                  ["Reference", row.reference],
                  ["Date", date(row.date, true)],
                ]}
              />
            </div>
            <Facts
              items={[
                ["Course", row.course],
                ["Batch", row.batch],
                ...(row.tax != null
                  ? ([
                      ["Course fee", money(row.amount - row.tax)],
                      ["GST", money(row.tax)],
                    ] as [string, string][])
                  : []),
                ["Total paid", money(row.amount)],
                ...(row.refunded ? ([["Refunded", money(row.refunded)]] as [string, string][]) : []),
              ]}
            />
            <p className={css.note}>Computer-generated payment receipt.</p>
          </section>
          <div className={css.stack}>
            <section className={s.card}>
              <h2>Payment</h2>
              <Facts
                items={[
                  ["Status", row.status],
                  ["Method", row.method],
                  ["Payment ID", row.id],
                  ["Gateway reference", row.reference],
                  ["Order ID", row.orderId],
                  ["Course", row.course],
                ]}
              />
            </section>
            <section className={s.card}>
              <h2>Actions</h2>
              <div className={css.fields}>
                <a className={s.primary} href={docUrl}>
                  <Download size={15} /> Download PDF
                </a>
                <button
                  className={s.btn}
                  disabled={busy}
                  onClick={() => save({ kind: "receipt", student: row.studentId, id: row.id })}
                >
                  Email to parent
                </button>
                <a className={s.btn} href={docUrl + "&inline=1"} target="_blank" rel="noopener noreferrer">
                  <Printer size={15} /> Print
                </a>
              </div>
            </section>
            {history}
          </div>
        </div>
      </>
    );
  if (view === "remind" && pendingPayment(row))
    return (
      <>
        <Heading
          title="Send a payment reminder"
          subtitle={row.name + " · " + row.course + " · " + money(row.amount)}
        >
          <Back label="Cancel" />
        </Heading>
        {error && <p role="alert">{error}</p>}
        <div className={css.layout}>
          <div className={css.stack}>
            <section className={s.card}>
              <h2>Payment due</h2>
              <Facts
                items={[
                  ["Amount due", money(row.amount)],
                  ["Due date", date(row.date, true)],
                  ["Plan", row.plan],
                  ["Payment link", row.link],
                  ["Last reminder", date(row.last, true)],
                ]}
              />
            </section>
            <ReminderControls rows={[row]} save={save} busy={busy} single drafts={detail?.drafts} />
          </div>
          <div className={css.stack}>
            {person}
            {history}
          </div>
        </div>
      </>
    );
  return (
    <>
      <Heading
        title={failedPayment(row) ? "Failed payment" : "Payment details"}
        subtitle={row.name + " · " + row.course + " · " + money(row.amount)}
      >
        <Back />
      </Heading>
      <div className={css.layout}>
        <div className={css.stack}>
          <section className={s.card}>
            <h2>Payment</h2>
            <Facts
              items={[
                ["Amount", money(row.amount)],
                ["Course", row.course + " · " + row.batch],
                ["Method", row.method],
                ["Payment ID", row.id],
                ["Reference", row.reference],
                ["Order ID", row.orderId],
                ["Attempted", date(row.date, true)],
                ["Status", row.status],
              ]}
            />
          </section>
          <section className={s.card}>
            <h2>Why it failed</h2>
            <p className={css.note}>{row.reason || "No gateway failure reason has been recorded."}</p>
            <p className={s.sub}>Check the latest Cashfree status before retrying.</p>
          </section>
          <section className={s.card}>
            <h2>Attempts</h2>
            {(row.attempts || []).map((a) => (
              <div className={css.classLine} key={a.id}>
                <span>
                  {date(a.date, true)} · {a.method} · {a.reference}
                </span>
                <span>{a.reason || a.code || "—"}</span>
                <Badge value={a.status} />
              </div>
            ))}
            {!row.attempts?.length && <p>No individual attempts recorded.</p>}
          </section>
        </div>
        <div className={css.stack}>
          {person}
          <section className={s.card}>
            <h2>Actions</h2>
            <div className={css.fields}>
              <button
                className={s.primary}
                disabled={busy || !row.orderId || !failedPayment(row)}
                onClick={() => {
                  if (confirm("Email a secure checkout link to the linked parent?"))
                    save({ kind: "retry", studentId: row.studentId, orderId: row.orderId });
                }}
              >
                Send new payment link
              </button>
              <Link href={learnerLink(row.studentId)} className={s.btn}>
                Message parent / learner profile
              </Link>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
export default function Workspace() {
  const params = useSearchParams(),
    router = useRouter(),
    view = params.get("view") || "",
    key = params.get("key");
  const [data, setData] = useState<PaymentDirectory>(),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    let running = false;
    async function load() {
      if (running) return;
      running = true;
      try {
        const d = await request<PaymentDirectory>();
        if (active) setData(d);
      } catch (e) {
        if (active) setError((e as Error).message);
      } finally {
        running = false;
      }
    }
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [revision]);
  const row = data?.rows.find((r) => r.key === key);
  async function save(body: object) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ message: string }>("", body);
      setMessage(result.message);
      refresh((n) => n + 1);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <AdminDashboard
      activePath="/admin/payments"
      module={
        <main className={s.page} id="main">
          {error && (
            <p role="alert" className={css.note}>
              {error}
            </p>
          )}
          {message && (
            <p role="status" className={css.good}>
              {message}
            </p>
          )}
          {!data ? (
            <p>Loading payments…</p>
          ) : view === "pending" ? (
            <Pending data={data} save={save} busy={busy} />
          ) : view === "refunds" ? (
            <Refunds data={data} save={save} busy={busy} />
          ) : key ? (
            row ? (
              <PaymentDetail key={key} row={row} view={view} save={save} busy={busy} revision={revision} />
            ) : (
              <section className={s.card}>
                <p>Payment changed or is no longer available.</p>
                <button className={s.btn} onClick={() => router.push(base)}>
                  Back to payments
                </button>
              </section>
            )
          ) : (
            <Overview data={data} save={save} busy={busy} />
          )}
        </main>
      }
    />
  );
}
