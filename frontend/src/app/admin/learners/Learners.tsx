"use client";

import { useAdminRecordFormat } from "../AdminPreferences";
import { useState, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { Search, Plus, Download } from "lucide-react";
import { type Directory, type Profile, type Option } from "@shared/lib/admin-learners";
import { Details } from "./Details";
import { api, request, Avatar, Options, Bar, Badge, Modal } from "./Common";
import s from "./learners.module.css";

function Enroll({ courses }: { courses: Option[] }) {
  const [id, choose] = useState(courses[0]?.id || ""),
    [copied, mark] = useState(false);
  const url = location.origin + "/checkout?courseId=" + encodeURIComponent(id);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const field = e.currentTarget.querySelector("input");
        try {
          await navigator.clipboard.writeText(url);
          mark(true);
        } catch {
          field?.select();
        }
      }}
    >
      The parent signs in, selects the learner and completes checkout.
      <label>
        Course
        <select
          value={id}
          required
          onChange={(e) => {
            choose(e.target.value);
            mark(false);
          }}
        >
          <Options items={courses} />
        </select>
      </label>
      {id ? (
        <label>
          Parent checkout link
          <input readOnly value={url} onFocus={(e) => e.target.select()} />
        </label>
      ) : (
        "No courses available."
      )}
      <div className={s.actions}>
        <button disabled={!id} className={s.primary}>
          {copied ? "Link copied" : "Copy enrolment link"}
        </button>
      </div>
    </form>
  );
}
const tabs = ["All", "Active", "Completed", "Paused"];
const descriptions: Record<string, string> = {
  Profile: "Student details and progress. Payment details stay in Payments.",
  Enrolments: "Courses, batches and certificates for this learner.",
  Payments: "Fees, receipts and refunds for this learner.",
};
function recent(date: (value?: string, full?: boolean) => string, value?: string) {
  if (!value) return "—";
  const days = [0, 1].map((i) => date(new Date(Date.now() - 86400000 * i).toISOString(), true));
  return ["Today", "Yesterday"][days.indexOf(date(value, true))] || date(value);
}
export default function Learners() {
  const { date, money } = useAdminRecordFormat();
  const params = useSearchParams();
  const student = params.get("student") || "",
    tab = Object.hasOwn(descriptions, params.get("tab") || "") ? params.get("tab")! : "Profile";
  const [reviewing, setReviewing] = useState(false);
  const [list, setList] = useState<{ key: string; data: Directory }>(),
    [person, setPerson] = useState<Profile>(),
    [error, fail] = useState(""),
    [version, refresh] = useState(0),
    [enroll, open] = useState(false);
  const [q, search] = useState(""),
    [status, filter] = useState("All"),
    [course, setCourse] = useState(""),
    [batch, setBatch] = useState(""),
    [page, go] = useState(0);
  const query = "?" + new URLSearchParams({ q: q.trim(), status, course, batch, page: String(page) });
  const listKey = query + ":" + version;
  useEffect(() => {
    const a = new AbortController();
    fail("");
    setPerson((old) => (old?.id === student ? old : undefined));
    const t = setTimeout(
      () => {
        (student
          ? request<Profile>("?student=" + encodeURIComponent(student), a.signal).then((profile) => {
              if (!a.signal.aborted) setPerson(profile);
            })
          : request<Directory>(query, a.signal).then((d) => {
              if (a.signal.aborted) return;
              setList({ key: listKey, data: d });
              if (page && page * 8 >= d.total) go(0);
            })
        ).catch((e) => {
          if (!a.signal.aborted) fail(e.name === "TimeoutError" ? "The learner request timed out. Try again." : e.message);
        });
      },
      student ? 0 : 350,
    );
    return () => {
      clearTimeout(t);
      a.abort();
    };
  }, [student, query, page, listKey]);
  function select(id = "", section = "Profile") {
    history.pushState(
      null,
      "",
      id ? "?" + new URLSearchParams({ student: id, tab: section }) : "/admin/learners",
    );
    window.scrollTo(0, 0);
  }
  function change(value: string) {
    filter(value);
    go(0);
  }
  const d = list?.key === listKey ? list.data : undefined;
  return (
    <div id="main" role="main" className={s.page}>
      <div>
        <div className={s.crumb}>
          Learners　/　<strong>All learners</strong>
          {student && (
            <>
              　/　{person?.name}
              {tab !== "Profile" && "　/　" + tab}
            </>
          )}
        </div>
        <div className={s.row}>
          <h1>{student ? (tab === "Profile" ? "Learner profile" : tab) : "Learners"}</h1>
          {student ? (
            <button className={s.btn} onClick={() => select()}>
              Back to learners
            </button>
          ) : (
            <button className={s.primary} onClick={() => open(true)}>
              <Plus size={16} />
              Enroll learner
            </button>
          )}
        </div>
        <div className={s.sub}>
          {student ? descriptions[tab] : "Search, filter and export everyone enrolled on Thinkova."}
        </div>
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button className={s.link} onClick={() => refresh((v) => v + 1)}>
            Retry
          </button>
        </div>
      )}
      {!error &&
        student &&
        (person?.id === student ? (
          <Details key={student} p={person} tab={tab} select={select} refresh={() => refresh((v) => v + 1)} />
        ) : (
          <div>Loading profile…</div>
        ))}
      {!student && (
        <>
          {reviewing && (
            <Modal title="Awaiting owner approval" close={() => setReviewing(false)}>
              {d?.pendingReviews?.map((r) => (
                <p key={r.id}>
                  <button
                    className={s.link}
                    onClick={() => {
                      setReviewing(false);
                      select(r.studentId, "Payments");
                    }}
                  >
                    {r.name} · {money(r.amount)} · View refund requests →
                  </button>
                </p>
              ))}
            </Modal>
          )}
          <div className={s.stats}>
            {["Active learners", "Completed", "Paused", "Refund requests"].map((title, i) => (
              <div key={title} className={s.card}>
                <strong>{d ? (i === 3 ? d.refunds : d.counts[tabs[i + 1]!]) : "—"}</strong>
                {i === 3 && d?.pendingReviews?.length ? (
                  <button className={s.link} onClick={() => setReviewing(true)}>
                    {title} · {d.pendingReviews.length} pending
                  </button>
                ) : (
                  title
                )}
              </div>
            ))}
          </div>
          <div className={s.card}>
            <div className={s.tools}>
              <label>
                <Search size={16} />
                <input
                  type="search"
                  aria-label="Search learners"
                  placeholder="Search by name, learner ID or parent email"
                  value={q}
                  onChange={(e) => {
                    search(e.target.value);
                    go(0);
                  }}
                />
              </label>
              <select
                aria-label="Course"
                value={course}
                onChange={(e) => {
                  setCourse(e.target.value);
                  setBatch("");
                  go(0);
                }}
              >
                <option value="">Course</option>
                <Options items={list?.data.courses || []} />
              </select>
              <select
                aria-label="Batch"
                value={batch}
                onChange={(e) => {
                  setBatch(e.target.value);
                  go(0);
                }}
              >
                <option value="">Batch</option>
                <Options items={list?.data.batches || []} />
              </select>
              <select aria-label="Status" value={status} onChange={(e) => change(e.target.value)}>
                <option value="All">Status</option>
                {[...tabs.slice(1), "Payment pending", "Upcoming", "Dropped", "Refunded"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </div>
            <div className={s.tabs}>
              {tabs.map((x) => (
                <button key={x} aria-pressed={status === x} onClick={() => change(x)}>
                  {x} <span>{d?.counts[x]}</span>
                </button>
              ))}
            </div>
            <div className={s.scroll} aria-busy={!d && !error}>
              <table>
                <thead>
                  <tr>
                    {["Learner", "Grade", "Course", "Batch", "Progress", "Status", "Last active", ""].map(
                      (x) => (
                        <th key={x}>{x}</th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {!error &&
                    d?.rows.map((r) => (
                      <tr key={r.id}>
                        <td data-label="Learner" style={{ width: "23%" }}>
                          <div className={s.flex}>
                            <Avatar name={r.name} />
                            <div>
                              <b>{r.name}</b>
                              <small>{r.id}</small>
                            </div>
                          </div>
                        </td>
                        <td data-label="Grade">{r.grade || "—"}</td>
                        <td data-label="Course" style={{ width: "19%" }}>
                          {r.course}
                          {r.more > 0 && <small>+{r.more} more</small>}
                        </td>
                        <td data-label="Batch">{r.batch}</td>
                        <td data-label="Progress">
                          <div className={s.flex}>
                            <Bar value={r.percent} />
                            {r.percent == null ? "—" : r.percent + "%"}
                          </div>
                        </td>
                        <td data-label="Status">
                          <Badge value={r.status} />
                        </td>
                        <td data-label="Last active">{recent(date, r.last)}</td>
                        <td data-label="">
                          <button className={s.link} onClick={() => select(r.id)}>
                            View →
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {!error && !d?.rows.length && (
              <div className={s.empty} role="status">{d ? "No matching learners." : list ? "Updating learners…" : "Loading learners…"}</div>
            )}
            {!!d?.unlinked && (
              <div className={s.directoryNote}>
                Excluded from learner counts · {d.unlinked} enrolment{d.unlinked === 1 ? " has" : "s have"} no
                matching student record.
              </div>
            )}
            {d && !error && (
              <div className={`${s.row} ${s.directoryFooter}`}>
                <div className={s.flex}>
                  Showing {d.total ? page * 8 + 1 : 0}–{page * 8 + d.rows.length} of {d.total} learners{" "}
                  <a
                    aria-label="Export filtered learners as CSV"
                    title="Export CSV"
                    href={api + query + "&export=csv"}
                  >
                    <Download size={15} />
                  </a>
                </div>
                {(d.total > 8 || page > 0) && <div className={s.flex}>
                  <button className={s.btn} disabled={!page} onClick={() => go(page - 1)}>
                    Previous
                  </button>
                  <button
                    className={s.primary}
                    disabled={(page + 1) * 8 >= d.total}
                    onClick={() => go(page + 1)}
                  >
                    Next
                  </button>
                </div>}
              </div>
            )}
          </div>
        </>
      )}
      {enroll && (
        <Modal title="Enroll learner" close={() => open(false)}>
          <Enroll courses={d?.available || []} />
        </Modal>
      )}
    </div>
  );
}
