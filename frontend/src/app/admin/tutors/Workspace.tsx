"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, Search } from "lucide-react";
import { AdminDashboard } from "../AdminDashboard";
import { Avatar, Modal, Badge } from "../learners/Common";
import s from "../learners/learners.module.css";
import css from "../batches/batches.module.css";
type Tutor = {
  id: string;
  name: string;
  email: string;
  phone: string;
  city?: string;
  joined?: string;
  status: string;
  tracks: string[];
  grades: number[];
  availability: string;
  windows: { day: number; start: string; end: string }[];
  batches: number;
  learners: number;
  rating: number | null;
  attendance: number | null;
  verified: boolean;
  linked: boolean;
};
type Batch = {
  id: string;
  code: string;
  course: string;
  tutorId: string;
  tracks: string[];
  grades: number[];
  schedule: string;
  seats: number;
  capacity: number;
  hours: number;
};
type Directory = { rows: Tutor[]; batches: Batch[]; tracks: string[] };
const endpoint = "/api/admin/tutor-management";
const url = (id: string, mode = "") =>
  "/admin/tutors?id=" + encodeURIComponent(id) + (mode ? "&view=" + mode : "");
const tabs = ["All", "Active", "Invited", "On leave", "Inactive"];
function Head({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <header className={s.row}>
      <div>
        <div className={s.crumb}>
          <Link href="/admin/tutors">Tutors</Link> / <strong>{title}</strong>
        </div>
        <h1>{title}</h1>
        <p className={s.sub}>{subtitle}</p>
      </div>
      {children}
    </header>
  );
}
function Stats({ items }: { items: [string | number, string][] }) {
  return (
    <div className={s.stats}>
      {items.map(([n, label]) => (
        <div key={label} className={s.card}>
          <strong>{n}</strong>
          {label}
        </div>
      ))}
    </div>
  );
}
async function call(path: string, body?: object) {
  const response = await fetch(
    path,
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : { cache: "no-store" },
  );
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Request failed.");
  return data;
}
function List({ data }: { data: Directory }) {
  const [search, setSearch] = useState(""),
    [tab, setTab] = useState("All"),
    [availability, setAvailability] = useState(""),
    [page, setPage] = useState(0);
  const rows = data.rows.filter(
    (t) =>
      [t.name, t.email, ...t.tracks].join(" ").toLowerCase().includes(search.toLowerCase()) &&
      (!availability ||
        (availability === "Set"
          ? !!(t.availability || t.windows.length)
          : !(t.availability || t.windows.length))),
  );
  const filtered = rows.filter((t) => tab === "All" || t.status === tab);
  const offset = Math.min(page, Math.max(0, Math.ceil(filtered.length / 8) - 1)) * 8;
  const ratings = data.rows.flatMap((t) => (t.rating == null ? [] : [t.rating]));
  return (
    <>
      <Head title="Tutors" subtitle="Workload, ratings and availability for every tutor.">
        <Link className={s.primary} href="/admin/tutors?view=invite">
          <Plus size={16} /> Invite tutor
        </Link>
      </Head>
      <Stats
        items={[
          [data.rows.filter((t) => t.status === "Active").length, "Active tutors"],
          [
            ratings.length ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1) : "—",
            "Average rating",
          ],
          [data.batches.filter((b) => !b.tutorId).length, "Batches need a tutor"],
          [data.rows.filter((t) => t.status === "Invited").length, "Invites pending"],
        ]}
      />
      <section className={s.card}>
        <div className={s.tools}>
          <label>
            <Search size={16} />
            <input
              placeholder="Search by name, email or track"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(0);
              }}
            />
          </label>
          <select
            aria-label="Availability"
            value={availability}
            onChange={(e) => setAvailability(e.target.value)}
          >
            <option value="">Availability</option>
            <option>Set</option>
            <option>Not set</option>
          </select>
          <select aria-label="Status" value={tab} onChange={(e) => setTab(e.target.value)}>
            {tabs.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
        <div className={s.tabs}>
          {tabs.map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              onClick={() => {
                setTab(t);
                setPage(0);
              }}
            >
              {t} <span>{rows.filter((r) => t === "All" || r.status === t).length}</span>
            </button>
          ))}
        </div>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                {["Tutor", "Tracks", "Batches", "Learners", "Rating", "Availability", "Status", ""].map(
                  (x) => (
                    <th key={x}>{x}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {filtered.slice(offset, offset + 8).map((t) => (
                <tr key={t.id}>
                  <td data-label="Tutor">
                    <div className={s.flex}>
                      <Avatar name={t.name} />
                      <div>
                        <b>{t.name}</b>
                        <small>{t.email}</small>
                      </div>
                    </div>
                  </td>
                  <td data-label="Tracks">{t.tracks.join(", ") || "—"}</td>
                  <td data-label="Batches">{t.batches}</td>
                  <td data-label="Learners">{t.learners}</td>
                  <td data-label="Rating">{t.rating ?? "—"}</td>
                  <td data-label="Availability">
                    {t.windows.length
                      ? [...new Set(t.windows.map((w) => days[w.day]))].join(", ")
                      : t.availability || "Not set"}
                  </td>
                  <td data-label="Status">
                    <Badge value={t.status} />
                  </td>
                  <td data-label="Action">
                    <Link className={s.link} href={url(t.id, t.status === "Invited" ? "invite" : "")}>
                      {t.status === "Invited" ? "Resend" : "Open"} →
                    </Link>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr>
                  <td colSpan={8}>No tutors found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className={s.row}>
          <span>
            Showing {filtered.length ? offset + 1 : 0}–{Math.min(offset + 8, filtered.length)} of{" "}
            {filtered.length} tutors
          </span>
          <div className={s.actions}>
            <button className={s.btn} disabled={!offset} onClick={() => setPage(offset / 8 - 1)}>
              Previous
            </button>
            <button
              className={s.primary}
              disabled={offset + 8 >= filtered.length}
              onClick={() => setPage(offset / 8 + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function Profile({
  t,
  data,
  save,
  busy,
}: {
  t: Tutor;
  data: Directory;
  save: (body: object) => void;
  busy: boolean;
}) {
  const [replacement, setReplacement] = useState(""),
    [verified, setVerified] = useState(false);
  const own = data.batches.filter((b) => b.tutorId === t.id);
  return (
    <>
      <Head title="Tutor profile" subtitle="Batches, availability and ratings.">
        <Link className={s.btn} href="/admin/tutors">
          Back to tutors
        </Link>
      </Head>
      <section className={s.card}>
        <div className={s.row}>
          <div className={s.identity}>
            <Avatar name={t.name} />
            <div>
              <h2>
                {t.name} <Badge value={t.status} />
              </h2>
              <p className={s.sub}>{[t.email, t.phone, t.tracks.join(", ")].filter(Boolean).join(" · ")}</p>
            </div>
          </div>
          {["Active", "On leave"].includes(t.status) && (
            <Link className={s.primary} href={url(t.id, "assign")}>
              Assign batches
            </Link>
          )}
        </div>
        {["Active", "On leave"].includes(t.status) ? (
          <div className={css.fields}>
            <h2>Reassign or deactivate</h2>
            <p className={s.sub}>Move all active batches to another tutor before deactivation.</p>
            <label>
              Reassign batches to
              <select value={replacement} onChange={(e) => setReplacement(e.target.value)}>
                <option value="">Choose replacement</option>
                {data.rows
                  .filter((r) => r.id !== t.id && r.status === "Active" && r.verified && r.linked)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </label>
            <button
              className={s.primary}
              disabled={busy || (!!own.length && !replacement)}
              onClick={() => {
                if (confirm("Deactivate " + t.name + " and transfer their active batches?"))
                  save({
                    kind: "deactivate",
                    id: t.id,
                    expected: own.map((b) => b.id),
                    replacement: replacement || undefined,
                  });
              }}
            >
              Deactivate tutor
            </button>
          </div>
        ) : t.status === "Inactive" && t.linked ? (
          <div className={css.fields}>
            <label className={css.checkbox}>
              <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />{" "}
              Identity and background checks completed
            </label>
            <button
              disabled={!verified || busy}
              className={s.primary}
              onClick={() => save({ kind: "activate", id: t.id })}
            >
              Approve tutor
            </button>
          </div>
        ) : null}
      </section>
      <Stats
        items={[
          [t.batches, "Batches"],
          [t.learners, "Learners"],
          [t.rating ?? "—", "Rating"],
          [t.attendance == null ? "—" : t.attendance + "%", "Class attendance"],
        ]}
      />
      <div className={css.layout}>
        <section className={s.card}>
          <h2>Current batches</h2>
          <div className={s.scroll}>
            <table className={css.roster}>
              <thead>
                <tr>
                  {["Batch", "Course", "Schedule", "Seats"].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {own.map((b) => (
                  <tr key={b.id}>
                    <td data-label="Batch">
                      <Link className={s.link} href={"/admin/batches?id=" + b.id}>
                        {b.code}
                      </Link>
                    </td>
                    <td data-label="Course">{b.course}</td>
                    <td data-label="Schedule">{b.schedule}</td>
                    <td data-label="Seats">
                      {b.seats}/{b.capacity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!own.length && <p>No current batches.</p>}
        </section>
        <section className={s.card}>
          <h2>Weekly availability</h2>
          <dl className={css.facts}>
            {days.map((day, i) => (
              <div key={day}>
                <dt>{day}</dt>
                <dd>
                  {t.windows
                    .filter((w) => w.day === i)
                    .map((w) => w.start + "–" + w.end)
                    .join(", ") || (t.windows.length ? "Unavailable" : "Not set")}
                </dd>
              </div>
            ))}
          </dl>
          {t.availability && !t.windows.length && <p>{t.availability}</p>}
        </section>
      </div>
    </>
  );
}
function Assign({
  t,
  data,
  save,
  busy,
}: {
  t: Tutor;
  data: Directory;
  save: (body: object) => void;
  busy: boolean;
}) {
  const own = data.batches.filter((b) => b.tutorId === t.id);
  const [ids, setIds] = useState(own.map((b) => b.id)),
    [modal, setModal] = useState(false),
    [notify, setNotify] = useState(true),
    [approve, setApprove] = useState(false);
  const selected = data.batches.filter((b) => ids.includes(b.id)),
    added = selected.filter((b) => b.tutorId !== t.id);
  const hours = (rows: Batch[]) => rows.reduce((n, b) => n + b.hours, 0),
    learners = (rows: Batch[]) => rows.reduce((n, b) => n + b.seats, 0);
  const exception = added.some((b) => t.tracks.length && b.tracks.some((x) => !t.tracks.includes(x)));
  const summary = (
    <dl className={css.facts}>
      {[
        ["Batches", own.length + " → " + selected.length],
        ["Learner seats", learners(own) + " → " + learners(selected)],
        ["Weekly hours", hours(own) + " → " + hours(selected)],
      ].map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
  const checklist = (rows: Batch[]) =>
    rows.map((b) => (
      <label className={css.checkbox} key={b.id}>
        <input
          type="checkbox"
          checked={ids.includes(b.id)}
          onChange={(e) =>
            setIds((list) => (e.target.checked ? [...list, b.id] : list.filter((id) => id !== b.id)))
          }
        />
        <span>
          <b>
            {b.code} · {b.course}
          </b>
          <small>
            {b.schedule} · {b.seats} learners
          </small>
        </span>
      </label>
    ));
  return (
    <>
      <Head title="Assign batches" subtitle={"Select batches " + t.name + " should teach."}>
        <Link href={url(t.id)} className={s.btn}>
          Back
        </Link>
      </Head>
      <div className={css.layout}>
        <section className={s.card}>
          <h2>Batches</h2>
          <div className={css.fields}>
            <b>Assigned now</b>
            {checklist(own)}
            <b>Needs a tutor</b>
            {checklist(data.batches.filter((b) => !b.tutorId))}
            {exception && (
              <div className={css.note}>
                A selected batch is outside the listed tracks. Explicit approval is required.
              </div>
            )}
          </div>
        </section>
        <section className={s.card}>
          <h2>Workload after change</h2>
          {summary}
          <p className={hours(selected) <= 8 ? css.good : css.note}>
            {hours(selected) <= 8
              ? "Within the 8 hour weekly limit. Availability checked on confirm."
              : "Exceeds eight weekly hours."}
          </p>
          <div className={css.stack}>
            <button
              className={s.primary}
              disabled={busy || hours(selected) > 8}
              onClick={() => setModal(true)}
            >
              Confirm
            </button>
            <Link className={s.btn} href={url(t.id)}>
              Cancel
            </Link>
          </div>
        </section>
      </div>
      {modal && (
        <Modal title="Confirm batch assignment" close={() => setModal(false)}>
          <div className={css.fields}>
            {added.map((b) => (
              <div className={css.note} key={b.id}>
                {b.code} · {b.course}
              </div>
            ))}
            {summary}
            {exception && (
              <label className={css.checkbox}>
                <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />{" "}
                Approve track exception
              </label>
            )}
            <label className={css.checkbox}>
              <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Notify
              tutor and learners’ parents
            </label>
            <div className={css.footer}>
              <button className={s.btn} onClick={() => setModal(false)}>
                Go back
              </button>
              <button
                className={s.primary}
                disabled={busy || (exception && !approve)}
                onClick={() => {
                  setModal(false);
                  save({
                    kind: "assign",
                    id: t.id,
                    expected: own.map((b) => b.id),
                    selected: ids,
                    approveTracks: approve,
                    notify,
                  });
                }}
              >
                Approve &amp; confirm
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
function Invite({
  data,
  t,
  save,
  busy,
  link,
}: {
  data: Directory;
  t?: Tutor;
  save: (body: object) => void;
  busy: boolean;
  link: string;
}) {
  const [name, setName] = useState(t?.name || ""),
    [email, setEmail] = useState(t?.email || ""),
    [phone, setPhone] = useState(t?.phone || ""),
    [city, setCity] = useState(t?.city || ""),
    [tracks, setTracks] = useState(t?.tracks || []),
    [grades, setGrades] = useState(t?.grades || []),
    [selectedDays, setDays] = useState<number[]>(
      t?.windows.length ? [...new Set(t.windows.map((w) => w.day))] : [5, 6],
    ),
    [periods, setPeriods] = useState<string[]>(
      t?.windows.length
        ? [
            ...new Set(
              t.windows.map((w) =>
                w.start < "12:00" ? "Mornings" : w.start < "17:00" ? "Afternoons" : "Evenings",
              ),
            ),
          ]
        : ["Mornings", "Afternoons"],
    ),
    [note, setNote] = useState(""),
    [whatsapp, setWhatsapp] = useState(false),
    [verified, setVerified] = useState(t?.verified || false),
    [modal, setModal] = useState(false);
  function picker<T extends string | number>(
    options: T[],
    values: T[],
    update: (v: T[]) => void,
    label: (v: T) => ReactNode,
  ) {
    return (
      <div className={s.chips}>
        {options.map((v) => (
          <button
            key={v}
            type="button"
            className={css.chip}
            aria-pressed={values.includes(v)}
            onClick={() => update(values.includes(v) ? values.filter((x) => x !== v) : [...values, v])}
          >
            {values.includes(v) ? "✓ " : ""}
            {label(v)}
          </button>
        ))}
      </div>
    );
  }
  return (
    <>
      <Head title="Invite a tutor" subtitle="Send a private onboarding invitation.">
        <Link href="/admin/tutors" className={s.btn}>
          Cancel
        </Link>
      </Head>
      <form
        className={css.layout}
        onSubmit={(e) => {
          e.preventDefault();
          setModal(true);
        }}
      >
        <div className={css.stack}>
          <section className={s.card}>
            <h2>Details</h2>
            <div className={css.fields}>
              <div className={css.two}>
                <label>
                  Full name
                  <input required value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  Work email
                  <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <label>
                  Mobile number
                  <input
                    required
                    pattern="[0-9]{10}"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="10 digits"
                  />
                </label>
                <label>
                  City
                  <input value={city} onChange={(e) => setCity(e.target.value)} />
                </label>
              </div>
              <label className={css.checkbox}>
                <input
                  required
                  type="checkbox"
                  checked={verified}
                  onChange={(e) => setVerified(e.target.checked)}
                />{" "}
                Identity and background checks completed
              </label>
            </div>
          </section>
          <section className={s.card}>
            <h2>Subjects and grades</h2>
            <div className={css.fields}>
              <span>Tracks</span>
              {picker(data.tracks, tracks, setTracks, (v) => v)}
              <span>Grades</span>
              {picker([5, 6, 7, 8, 9, 10, 11], grades, setGrades, (v) => v)}
            </div>
          </section>
          <section className={s.card}>
            <h2>Availability</h2>
            <div className={css.fields}>
              <span>Days</span>
              {picker([0, 1, 2, 3, 4, 5, 6], selectedDays, setDays, (v) => days[v])}
              <span>Time of day</span>
              {picker(["Mornings", "Afternoons", "Evenings"], periods, setPeriods, (v) => v)}
              <label>
                Note in the invite
                <input value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <label className={css.checkbox}>
                <input type="checkbox" checked={whatsapp} onChange={(e) => setWhatsapp(e.target.checked)} />{" "}
                Also send on WhatsApp
              </label>
            </div>
          </section>
        </div>
        <section className={s.card}>
          <div className={css.eyebrow}>What the tutor gets</div>
          <h2>Join Thinkova as a tutor</h2>
          <p className={s.sub}>
            Set up your account and accept the child safety code. The private link works for seven days.
          </p>
          <div className={css.fields}>
            <button
              className={s.primary}
              disabled={busy || !tracks.length || !grades.length || !periods.length || !selectedDays.length}
            >
              Send invite
            </button>
            {link && (
              <label>
                Private invite link
                <input readOnly value={link} onFocus={(e) => e.target.select()} />
              </label>
            )}
          </div>
        </section>
      </form>
      {modal && (
        <Modal title="Send tutor invite?" close={() => setModal(false)}>
          <div className={css.fields}>
            <div className={css.note}>
              <b>Email invite</b>
              <p>{email}</p>
              {whatsapp && <p>WhatsApp · {phone}</p>}
              <p>
                {tracks.join(", ")} · Grades {grades.join(", ")}
              </p>
              <p>
                {selectedDays.map((d) => days[d]).join(", ")} · {periods.join(", ")}
              </p>
            </div>
            <div className={css.footer}>
              <button className={s.btn} onClick={() => setModal(false)}>
                Edit details
              </button>
              <button
                className={s.primary}
                disabled={busy}
                onClick={() => {
                  setModal(false);
                  save({
                    fullName: name,
                    email,
                    phone,
                    city,
                    tracks,
                    grades,
                    days: selectedDays,
                    periods,
                    note,
                    whatsapp,
                    backgroundVerified: verified,
                  });
                }}
              >
                Send invite
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
export default function Workspace() {
  const params = useSearchParams(),
    router = useRouter(),
    id = params.get("id"),
    mode = params.get("view");
  const [data, setData] = useState<Directory>(),
    [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [link, setLink] = useState(""),
    [busy, setBusy] = useState(false),
    [rev, refresh] = useState(0);
  useEffect(() => {
    let live = true;
    call(endpoint)
      .then((v) => {
        if (live) setData(v);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [rev]);
  const t = data?.rows.find((r) => r.id === id);
  async function save(body: object) {
    setBusy(true);
    setError("");
    try {
      let result;
      if ((body as { kind?: string }).kind === "activate") {
        const r = await fetch("/api/admin/tutors", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id,
            status: "ACTIVE",
            expectedStatus: "INACTIVE",
            backgroundVerified: true,
          }),
        });
        result = await r.json();
        if (!r.ok) throw Error(result.error);
        result.message = "Tutor approved.";
      } else result = await call(endpoint + (mode === "invite" ? "?invite" : ""), body);
      setMessage(result.message);
      setLink(result.link || "");
      refresh((n) => n + 1);
      if (mode === "assign" && id) router.push(url(id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AdminDashboard
      activePath="/admin/tutors"
      module={
        <main className={s.page}>
          {error && <p role="alert">{error}</p>}
          {message && (
            <p role="status" className={css.note}>
              {message}
            </p>
          )}
          {!data ? (
            <p>Loading tutors…</p>
          ) : mode === "invite" ? (
            <Invite key={id || "new"} t={t} data={data} save={save} busy={busy} link={link} />
          ) : t ? (
            mode === "assign" ? (
              <Assign key={t.id} t={t} data={data} save={save} busy={busy} />
            ) : (
              <Profile key={t.id} t={t} data={data} save={save} busy={busy} />
            )
          ) : (
            <List data={data} />
          )}
        </main>
      }
    />
  );
}
