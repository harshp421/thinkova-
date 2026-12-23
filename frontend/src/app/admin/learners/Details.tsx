import { Actions } from "./Actions";
import { useState, type ReactNode } from "react";
import { ChevronDown, Mail, MessageSquare, Send, Trophy } from "lucide-react";
import { date, money, type Profile, type Course, type Entry } from "@shared/lib/admin-learners";
import { api, request, Avatar, Badge, Bar, Modal } from "./Common";
import s from "./learners.module.css";

function fields(values: Record<string, ReactNode>) {
  return Object.entries(values).map(([label, v]) => (
    <div className={s.field} key={label}>
      <span>{label}</span>
      <div>{v || "—"}</div>
    </div>
  ));
}
type Popup =
  | { kind: "message" | "notes" }
  | { kind: "issue" | "certificate"; course: Course }
  | { kind: "receipt" | "reminder"; entry: Entry };
export function Details({
  p,
  tab,
  select,
  refresh,
}: {
  p: Profile;
  tab: string;
  select: (id: string, tab: string) => void;
  refresh: () => void;
}) {
  const [drawer, open] = useState<{ kind: "move" | "refund" | "pause"; id?: string }>();
  const [popup, show] = useState<Popup>(),
    [notice, tell] = useState("");
  return (
    <>
      <div className={s.card}>
        <div className={s.identity}>
          <Avatar name={p.name} />
          <div>
            <div className={s.flex}>
              <h2>{p.name}</h2>
              <Badge value={p.status} />
            </div>
            {p.id} · Grade {p.grade || "—"} · Joined {date(p.joined, true)} · Parent: {p.parent || "—"}
          </div>
          <button className={s.btn} onClick={() => show({ kind: "message" })}>
            Message parent
          </button>
          <button className={s.primary} onClick={() => open({ kind: "move" })}>
            Actions <ChevronDown size={14} />
          </button>
        </div>
        <div className={s.tabs}>
          {["Profile", "Enrolments", "Payments"].map((x) => (
            <button key={x} aria-pressed={tab === x} onClick={() => select(p.id, x)}>
              {x}
            </button>
          ))}
        </div>
      </div>
      {drawer && (
        <Actions
          p={p}
          initial={drawer}
          close={() => open(undefined)}
          done={(message) => {
            open(undefined);
            tell(message);
            refresh();
          }}
        />
      )}
      {notice && <div role="status">{notice}</div>}
      {tab === "Profile" && (
        <div className={s.split}>
          <div className={s.card}>
            <h2>
              Student details{" "}
              <button
                className={s.link}
                style={{ float: "right", fontSize: 13 }}
                onClick={() => show({ kind: "notes" })}
              >
                Learner notes
              </button>
            </h2>
            {fields({
              "Full name": p.name,
              "Learner ID": p.id,
              Grade: p.grade,
              School: p.school,
              "Parent / guardian": p.parent,
              "Parent email": p.email,
              WhatsApp: p.phone,
              Joined: date(p.joined, true),
            })}
          </div>
          <div className={s.card}>
            <h2>Progress</h2>
            {!p.courses.length && "No enrolments yet."}
            {p.courses.map((c) => (
              <div key={c.id} className={s.metrics}>
                {c.metrics.map((m) => (
                  <div key={m.label}>
                    <div className={s.row}>
                      <b>{m.label}</b>
                      {m.percent == null ? "—" : m.percent + "%"}
                    </div>
                    <small>{m.detail}</small>
                    <Bar value={m.percent} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      {tab === "Enrolments" && (
        <div className={s.card}>
          <h2>
            {p.courses.length} enrolment{p.courses.length !== 1 ? "s" : ""}
          </h2>
          <div className={s.scroll}>
            <table>
              <thead>
                <tr>
                  {["Course", "Batch · Tutor", "Starts", "Status", "Certificate", "Actions"].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.courses.map((c) => (
                  <tr key={c.id}>
                    <td data-label="Course">
                      <b>{c.name}</b>
                      <small>{[c.info, c.plan].filter(Boolean).join(" · ")}</small>
                    </td>
                    <td data-label="Batch · Tutor">
                      {c.batch}
                      <small>{c.tutor || "No tutor yet"}</small>
                    </td>
                    <td data-label="Starts">{date(c.start)}</td>
                    <td data-label="Status">
                      <Badge value={c.status} />
                      {c.pause && (
                        <small>
                          {c.status === "Paused"
                            ? c.pause.resumeOn
                              ? "Resume " + c.pause.resumeOn
                              : "Open-ended"
                            : "Pause " + c.pause.from}
                        </small>
                      )}
                    </td>
                    <td data-label="Certificate">
                      {c.certificate
                        ? "Issued · " + date(c.certificate.date)
                        : c.status === "Active"
                          ? "In progress"
                          : "Not issued"}
                    </td>
                    <td data-label="">
                      {c.certificate ? (
                        <button className={s.link} onClick={() => show({ kind: "certificate", course: c })}>
                          View →
                        </button>
                      ) : c.canIssue ? (
                        <button className={s.link} onClick={() => show({ kind: "issue", course: c })}>
                          Issue certificate →
                        </button>
                      ) : c.moves.length ? (
                        <button className={s.link} onClick={() => open({ kind: "move", id: c.id })}>
                          Move batch →
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {tab === "Payments" && (
        <div className={s.card}>
          <div className={s.row}>
            <h2>Payments</h2>
            <button className={s.link} onClick={() => open({ kind: "refund" })}>
              Refund requests ({p.requests?.length || 0}) →
            </button>
          </div>
          <div className={s.totals}>
            <div>
              <b>{money(p.paid)}</b>Total paid
            </div>
            <div>
              <b>{money(p.due)}</b>
              {p.entries.filter((e) => e.status === "Due").length === 1 &&
              p.entries.find((e) => e.status === "Due")?.date
                ? "Due on " + date(p.entries.find((e) => e.status === "Due")?.date)
                : "Total due"}
            </div>
            <div>
              <b>{money(p.refunded)}</b>Refunded
            </div>
          </div>
          <div className={s.scroll}>
            <table>
              <thead>
                <tr>
                  {["Date", "Course", "Method", "Reference", "Amount", "Status", "Actions"].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.entries.map((e) => (
                  <tr key={e.id}>
                    <td data-label="Date">{date(e.date)}</td>
                    <td data-label="Course">
                      <b>{e.course}</b>
                      <small>{e.plan}</small>
                    </td>
                    <td data-label="Method">{e.method || "—"}</td>
                    <td data-label="Reference">{e.reference || "—"}</td>
                    <td data-label="Amount">
                      <b>{money(e.amount)}</b>
                    </td>
                    <td data-label="Status">
                      <Badge value={e.status} />
                    </td>
                    <td data-label="">
                      {e.receipt ? (
                        <button className={s.link} onClick={() => show({ kind: "receipt", entry: e })}>
                          Receipt →
                        </button>
                      ) : e.preview ? (
                        <button className={s.link} onClick={() => show({ kind: "reminder", entry: e })}>
                          Send reminder →
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={s.note}>
            {p.entries.length
              ? "Totals include confirmed payments and recorded refunds. Failed attempts are excluded."
              : "No payment records for this learner."}
            {p.warnings?.map((line, i) => <div key={i}>{line}</div>)}
          </div>
        </div>
      )}
      {popup && (
        <Action
          p={p}
          popup={popup}
          close={() => show(undefined)}
          done={(message) => {
            show(undefined);
            tell(message);
            refresh();
          }}
        />
      )}
    </>
  );
}

function Action({
  p,
  popup,
  close,
  done,
}: {
  p: Profile;
  popup: Popup;
  close: () => void;
  done: (message: string) => void;
}) {
  const kind = popup.kind,
    c = "course" in popup ? popup.course : undefined,
    e = "entry" in popup ? popup.entry : undefined;
  const [busy, setBusy] = useState(false),
    [error, fail] = useState(""),
    [channels, set] = useState(p.channels.filter((x) => kind === "reminder" || x !== "SMS").slice(0, 1));
  const id = c?.id || e?.id || "";
  async function submit(data: object = {}) {
    setBusy(true);
    fail("");
    try {
      const result = await request<{ message: string }>("", undefined, { student: p.id, kind, id, ...data });
      done(result.message);
    } catch (err) {
      fail((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const cancel = (
    <button className={s.btn} type="button" disabled={busy} onClick={close}>
      Cancel
    </button>
  );
  const warning = <div role="alert">{error}</div>;
  const modal = (title: string, body: ReactNode) => (
    <Modal
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      {body}
      {warning}
    </Modal>
  );
  if (kind === "notes")
    return modal(
      "Learner notes",
      p.notes.length
        ? p.notes.map((n, i) => (
            <div className={s.note} key={i}>
              {n}
            </div>
          ))
        : "No saved messages.",
    );
  if (kind === "issue" && c)
    return modal(
      "Issue certificate",
      <>
        Confirm that {p.name} has completed {c.name} in {c.batch}. This creates a permanent certificate
        record.
        <div className={s.actions}>
          {cancel}
          <button className={s.primary} disabled={busy} onClick={() => submit()}>
            Issue certificate
          </button>
        </div>
      </>,
    );
  const buttons = (
    <div className={s.actions}>
      <button disabled={busy || !p.channels.includes("Email")} className={s.btn} onClick={() => submit()}>
        {c ? "Send to parent" : "Email to parent"}
      </button>
      <a className={s.primary} href={api + "?" + new URLSearchParams({ student: p.id, document: kind, id })}>
        Download PDF
      </a>
    </div>
  );
  if (kind === "certificate" && c?.certificate)
    return modal(
      "Certificate",
      <>
        Issued {date(c.certificate.date, true)} · {c.certificate.id}
        <div className={s.cert}>
          <Trophy size={28} />
          CERTIFICATE OF COMPLETION<h2>{p.name}</h2>has completed<b>{c.name}</b>
          {c.info} {c.tutor && " · Tutor: " + c.tutor}
        </div>
        {buttons}
      </>,
    );
  if (kind === "receipt" && e)
    return modal(
      "Receipt " + e.receipt,
      <>
        Issued {date(e.date, true)} {e.method && " · Paid by " + e.method}
        <div className={s.receipt}>
          <h2>thinkova</h2>Thinkova Learning {p.gstin && " · GSTIN " + p.gstin}
          <hr />
          {fields({
            "Billed to": p.parent,
            Learner: p.name + " · " + p.id,
            Course: e.course + " · " + e.batch,
            Plan: e.plan,
          })}
          <hr />
          {e.tax != null && fields({ "Course fee": money(e.amount - e.tax), GST: money(e.tax) })}
          {fields({
            "Total paid": <b>{money(e.amount)}</b>,
            ...(e.refunded ? { Refunded: money(e.refunded) } : {}),
            Reference: e.reference,
            "Payment ID": e.id,
          })}
        </div>
        {buttons}
      </>,
    );
  const reminder = kind === "reminder";
  return modal(
    reminder ? "Send a payment reminder" : "Message parent",
    <>
      {reminder && e
        ? money(e.amount) +
          (e.status === "Pending" ? " pending" : " due" + (e.date ? " on " + date(e.date, true) : "")) +
          " for " +
          e.course +
          " (" +
          e.plan +
          ")."
        : "Messages are sent through Thinkova."}
      <form
        onSubmit={(ev) => {
          ev.preventDefault();
          const f = new FormData(ev.currentTarget);
          submit({
            channels,
            ...(reminder
              ? { preview: e?.preview }
              : { subject: f.get("subject"), text: f.get("text"), save: f.has("save") }),
          });
        }}
      >
        {!reminder && (
          <>
            <label>To</label>
            <div className={s.note}>
              <b>{p.parent}</b>　{channels[0] === "Email" ? p.email : p.phone} · parent of {p.name}
            </div>
          </>
        )}
        <label>Send through</label>
        <div className={reminder ? s.chips : s.channels}>
          {(reminder ? ["Email", "WhatsApp", "SMS"] : ["WhatsApp", "Email"]).map((x) => (
            <button
              key={x}
              type="button"
              className={s.btn}
              disabled={!p.channels.includes(x)}
              aria-pressed={channels.includes(x)}
              onClick={() =>
                set(
                  reminder
                    ? channels.includes(x)
                      ? channels.filter((y) => x !== y)
                      : [...channels, x]
                    : [x],
                )
              }
            >
              {reminder ? (
                channels.includes(x) ? (
                  "✓ "
                ) : (
                  ""
                )
              ) : x === "Email" ? (
                <Mail size={15} />
              ) : (
                <MessageSquare size={15} />
              )}
              {x}
            </button>
          ))}
        </div>
        {!p.channels.some((x) => reminder || x !== "SMS") && (
          <div role="alert">No configured channel for this parent.</div>
        )}
        {reminder ? (
          <>
            <div className={s.note}>
              <strong>MESSAGE PREVIEW</strong>
              {e?.preview}
            </div>
            <div className={s.note}>Last reminder: {e?.last ? date(e.last, true) : "none recorded"}</div>
          </>
        ) : (
          <>
            <label>
              Subject
              <input name="subject" required maxLength={140} defaultValue={p.name + " · Thinkova"} />
            </label>
            <label>
              Message
              <textarea name="text" required maxLength={2000} rows={3} />
            </label>
            <label className={s.flex}>
              <input type="checkbox" name="save" defaultChecked /> Save this message in {p.name}’s notes
            </label>
          </>
        )}
        <div className={s.actions}>
          {cancel}
          <button className={s.primary} disabled={!channels.length || busy}>
            {busy ? (
              "Sending…"
            ) : reminder ? (
              "Send reminder"
            ) : (
              <>
                <Send size={14} />
                {channels[0] === "WhatsApp" ? "Send via WhatsApp" : "Send Email"}
              </>
            )}
          </button>
        </div>
      </form>
    </>,
  );
}
