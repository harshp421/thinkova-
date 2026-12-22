import { useState, useEffect, useRef } from "react";
import { ArrowRightLeft, Pause, RotateCcw, X, Check } from "lucide-react";
import { type Profile, indiaDay } from "@shared/lib/admin-learners";
import { useAdminRecordFormat } from "../AdminPreferences";
import { request } from "./Common";
import s from "./actions.module.css";
const controls = [
  {
    kind: "move",
    title: "Move to another batch",
    hint: "Same course, different batch",
    Icon: ArrowRightLeft,
  },
  { kind: "pause", title: "Pause course", hint: "Hold access and classes", Icon: Pause },
  { kind: "refund", title: "Refund", hint: "Start a refund request", Icon: RotateCcw },
] as const;
type Kind = (typeof controls)[number]["kind"];
export function Actions({
  p,
  initial,
  close,
  done,
}: {
  p: Profile;
  initial: { kind: Kind; id?: string };
  close: () => void;
  done: (message: string) => void;
}) {
  const { date, money } = useAdminRecordFormat();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  const [kind, change] = useState<Kind>(initial.kind),
    [term, select] = useState(initial.id),
    [batch, pick] = useState(""),
    [payment, choose] = useState(""),
    [partial, split] = useState(false),
    [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [from, start] = useState(indiaDay());
  const courses = p.courses.filter(
    (c) => !c.certificate && (["Upcoming", "Active"].includes(c.status) || !!c.pause),
  );
  const course = courses.find((c) => c.id === term) || courses[0];
  const target =
    course?.moves.find((m) => m.id === batch) ||
    course?.moves.find((m) => !m.clash && m.seats) ||
    course?.moves[0];
  const payments = p.entries.filter(
    (e) => e.refundable && !p.requests?.some((r) => r.paymentId === e.id && r.status === "PENDING_APPROVAL"),
  );
  const entry = payments.find((e) => e.id === payment) || payments[0];
  const pause = course?.pause;
  const resuming = !!pause && pause.from <= indiaDay();
  const resumeOptions = course?.resumeOptions ?? [];
  const resumeBatch = resumeOptions.find(option => option.id === batch && option.seats && !option.clash) ??
    resumeOptions.find(option => option.seats && !option.clash);
  const label =
    kind === "move"
      ? "Move learner"
      : kind === "refund"
        ? "Submit refund request"
        : pause
          ? pause.from > indiaDay()
            ? "Cancel scheduled pause"
            : "Resume enrolment"
          : "Pause enrolment";
  async function send(data: object) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      const response = await request<{ message: string }>("", undefined, { student: p.id, ...data });
      done(response.message);
    } catch (error) {
      fail((error as Error).message);
    } finally {
      wait(false);
    }
  }
  const selector = course && (
    <label>
      Enrolment
      <select
        value={course.id}
        onChange={(ev) => {
          select(ev.target.value);
          pick("");
          fail("");
        }}
      >
        {courses.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} · {c.batch}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <dialog
      className={s.drawer}
      ref={ref}
      aria-label="Learner actions"
      onCancel={(ev) => {
        ev.preventDefault();
        if (!busy) close();
      }}
    >
      <div className={s.heading}>
        <div>
          <h2>Learner actions</h2>
          {p.name} · {p.id}
        </div>
        <button disabled={busy} aria-label="Close" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {controls.map(({ kind: k, title, hint, Icon }) => (
        <button
          disabled={busy}
          key={k}
          className={s.choice}
          aria-pressed={kind === k}
          onClick={() => {
            change(k);
            pick("");
            fail("");
          }}
        >
          <span>
            <Icon size={18} />
          </span>
          <div>
            <b>{title}</b>
            {hint}
          </div>
        </button>
      ))}
      <form
        key={kind + course?.id}
        onSubmit={(ev) => {
          ev.preventDefault();
          const f = new FormData(ev.currentTarget);
          if (kind === "move" && target && course)
            send({ kind, id: course.id, batch: target.id, reason: f.get("reason") });
          if (kind === "pause" && course)
            if (!resuming || resumeBatch) send(
              pause
                ? { kind: "resume", id: course.id, pauseId: pause.id, batch: resumeBatch?.id }
                : {
                    kind,
                    id: course.id,
                    from,
                    resumeOn: f.get("resumeOn") || undefined,
                    holdLive: f.has("live"),
                    keepRecordings: f.has("recordings"),
                    notify: f.has("notify"),
                  },
            );
          if (kind === "refund" && entry)
            send({
              kind,
              id: entry.id,
              type: partial ? "partial" : "full",
              amount: partial ? Math.round(Number(f.get("amount")) * 100) : entry.amount,
              reason: f.get("reason"),
              removeAccess: f.has("remove"),
            });
        }}
      >
        {kind !== "refund" && !course ? (
          <div className={s.note}>No active or upcoming enrolment available.</div>
        ) : kind === "move" && course ? (
          <>
            <strong>MOVE TO ANOTHER BATCH</strong>
            {courses.length > 1 && selector}
            <div className={s.note}>
              <small>From</small>
              <div>{[course.batch, course.name, course.schedule].filter(Boolean).join(" · ")}</div>
            </div>
            {!target ? (
              <div className={s.note}>No other batch matches this school, course and grade.</div>
            ) : (
              <>
                <div className={s.caption}>Move to</div>
                {course.moves.map((m) => (
                  <label key={m.id} className={s.option}>
                    <input
                      type="radio"
                      name="destination"
                      checked={m.id === target.id}
                      onChange={() => pick(m.id)}
                    />
                    <span>
                      <b>{m.name}</b>
                      {m.detail}
                    </span>
                  </label>
                ))}
                <div className={!target.seats || target.clash ? s.warn : s.good}>
                  {!target.seats ? (
                    "Batch is full"
                  ) : target.clash ? (
                    "Timetable clash with another batch"
                  ) : (
                    <>
                      <Check size={16} /> No timetable clash with other batches
                    </>
                  )}
                </div>
                <label>
                  Reason for moving
                  <input
                    required
                    maxLength={400}
                    name="reason"
                    placeholder="Enter the reason for this change"
                  />
                </label>
                {pause && <div className={s.note}>Moving keeps the pause in place. Resume separately.</div>}
              </>
            )}
          </>
        ) : kind === "pause" && course ? (
          <>
            <h2>{pause ? "Manage pause" : "Pause enrolment"}</h2>
            <p>{p.name} keeps their progress and can resume in a later batch.</p>
            {selector}
            {pause ? (
              <>
              <div className={s.note}>
                From {pause.from} · {pause.resumeOn ? "Resume on " + pause.resumeOn : "Open-ended"}
                <br />
                {pause.holdLive ? "Live classes held" : "Live classes available"} ·{" "}
                {pause.keepRecordings ? "Recordings available" : "Recordings held"}
                {pause.resumeOn && pause.resumeOn <= indiaDay() && (
                  <div>Resume is due. Check batch availability before resuming.</div>
                )}
              </div>
              {resuming && (resumeOptions.length ? (
                <>
                  <label>
                    Resume in batch
                    <select value={resumeBatch?.id ?? ""} onChange={event => { pick(event.target.value); fail(""); }}>
                      {!resumeBatch && <option value="">No batch can accept this learner</option>}
                      {resumeOptions.map(option => (
                        <option key={option.id} value={option.id} disabled={!option.seats || option.clash}>
                          {option.name} · {option.clash ? "Timetable clash" : option.detail}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!resumeBatch && <div className={s.warn}>Matching batches are full or have timetable clashes.</div>}
                </>
              ) : <div className={s.warn}>No open batch matches the learner’s school, grade and course.</div>)}
              </>
            ) : (
              <>
                <div className={s.pair}>
                  <label>
                    Pause from
                    <input
                      type="date"
                      required
                      min={indiaDay()}
                      value={from}
                      onChange={(ev) => start(ev.target.value)}
                    />
                  </label>
                  <label>
                    Resume on (optional)
                    <input type="date" name="resumeOn" min={from} />
                  </label>
                </div>
                <label className={s.check}>
                  <input type="checkbox" name="live" defaultChecked />
                  Hold access to live classes
                </label>
                <label className={s.check}>
                  <input type="checkbox" name="recordings" />
                  Keep access to recordings
                </label>
                <label className={s.check}>
                  <input
                    type="checkbox"
                    name="notify"
                    disabled={!p.channels.includes("Email")}
                    defaultChecked={p.channels.includes("Email")}
                  />
                  Tell {p.parent || "parent"} by email
                </label>
                <div className={s.note}>
                  Paused learners do not count towards batch seats. Fees are not refunded. Dates use India
                  time.
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <h2>Request a refund</h2>
            <p>Refunds go back to the original payment method after owner approval.</p>
            {p.requests?.map((r) => {
              const item = p.entries.find((e) => e.id === r.paymentId);
              return (
                <div key={r.id} className={s.note}>
                  <b>
                    {item?.course} · {money(r.amount)}
                  </b>
                  {r.status.replaceAll("_", " ")} · {item?.reference || r.paymentId}
                  <br />
                  {r.reason === "CLIENT_WITHDRAWAL" ? "Parent request" : "Batch cancelled"} ·{" "}
                  {r.removeAccess ? "Remove" : "Keep"} access
                  <br />
                  Requested by {r.actor}
                  {r.reviewedBy && <> · Reviewed by {r.reviewedBy}</>}
                  {r.canReview && (
                    <div className={s.buttons}>
                      {(["reject", "approve"] as const).map((decision) => (
                        <button
                          key={decision}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                decision === "approve"
                                  ? "Send " +
                                      money(r.amount) +
                                      " to the original payment method via Cashfree?"
                                  : "Reject this request?",
                              )
                            )
                              send({ kind: "review", id: r.id, decision });
                          }}
                        >
                          {decision === "approve" ? "Approve refund" : "Reject"}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {entry ? (
              <>
                <div className={s.caption}>Payment to refund</div>
                {payments.map((e) => (
                  <label key={e.id} className={s.payment}>
                    <input
                      type="radio"
                      name="payment"
                      checked={entry.id === e.id}
                      onChange={() => {
                        choose(e.id);
                        split(false);
                      }}
                    />
                    <span>
                      <b>
                        {e.course}
                        {e.plan !== "Pay in full" && " · " + e.plan}
                      </b>
                      Paid {date(e.date)} {e.method && "by " + e.method} · {e.reference}
                    </span>
                    <b>{money(e.amount)}</b>
                  </label>
                ))}
                <div className={s.caption}>Refund type</div>
                <div className={s.types}>
                  {[false, true].map((x) => (
                    <button
                      type="button"
                      key={String(x)}
                      aria-pressed={partial === x}
                      onClick={() => split(x)}
                    >
                      {partial === x && <Check size={14} />}
                      {x ? "Partial" : "Full"}
                    </button>
                  ))}
                </div>
                <div className={s.pair}>
                  <label>
                    Amount
                    {partial ? (
                      <input
                        key="partial"
                        name="amount"
                        required
                        type="number"
                        min="0.01"
                        max={(entry.amount - 1) / 100}
                        step="0.01"
                        placeholder="₹0.00"
                      />
                    ) : (
                      <input key="full" readOnly value={money(entry.amount)} />
                    )}
                  </label>
                  <label>
                    Reason
                    <select name="reason">
                      <option value="CLIENT_WITHDRAWAL">Parent request</option>
                      <option value="BATCH_CANCELLED">Batch cancelled</option>
                    </select>
                  </label>
                </div>
                <label className={s.check}>
                  <input type="checkbox" name="remove" defaultChecked />
                  Remove access to the course after refund
                </label>
                <div className={s.warn}>Usually reaches the parent in 5–7 working days.</div>
              </>
            ) : (
              <div className={s.note}>No eligible Cashfree payments for a new refund.</div>
            )}
          </>
        )}
        {error && (
          <div role="alert" className={s.warn}>
            {error}
          </div>
        )}
        <div className={s.buttons}>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            disabled={
              busy ||
              (kind === "refund" ? !entry : !course ||
                (kind === "move" && (!target?.seats || target.clash)) ||
                (kind === "pause" && resuming && !resumeBatch))
            }
          >
            {busy ? "Saving…" : label}
          </button>
        </div>
      </form>
    </dialog>
  );
}
