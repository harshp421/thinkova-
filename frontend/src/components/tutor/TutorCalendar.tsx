"use client";
import { useEffect, useState, useRef } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import type { ClassAssignment, TutorClassSession as Session } from "@shared/lib/class-session-schema";
import { onClassCompletion } from "@/lib/class-completion-events";
import { ClassAttendance } from "./ClassAttendance";
import s from "./Calendar.module.css";
const path = "/api/tutor/class-sessions";
const ist = "Asia/Kolkata";
const dateKey = new Intl.DateTimeFormat("sv-SE", { timeZone: ist });
const timeKey = new Intl.DateTimeFormat("en-GB", {
  timeZone: ist,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const key = (date: string | number) => dateKey.format(new Date(date));
const clock24 = (date: string | number) => timeKey.format(new Date(date));

type RescheduleRequest = {
  id: string;
  classId?: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  requestedDay?: string;
  requestedTime?: string;
  reason?: string;
  decisionNote?: string;
  createdAt?: string;
};
const format = (date: string | number, options: Intl.DateTimeFormatOptions) =>
  new Date(date).toLocaleString("en-IN", { timeZone: ist, ...options });
const time = (c: Session) =>
  new Intl.DateTimeFormat("en-IN", {
    timeZone: ist,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatRange(new Date(c.startsAt), new Date(c.endsAt)) + " IST";
const day = 86400000;
const full = (date: string | number) =>
  format(date, { day: "numeric", month: "long", weekday: "long", year: "numeric" });
function DeviceCheck({ name }: { name: string }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [camera, setCamera] = useState("");
  const [mic, setMic] = useState("");
  const [online, setOnline] = useState(navigator.onLine);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const network = () => setOnline(navigator.onLine);
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    return () => {
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
    };
  }, []);
  useEffect(() => {
    let closed = false,
      frame = 0;
    let stream: MediaStream | undefined, ctx: AudioContext | undefined;
    setError("");
    setLevel(0);
    async function start() {
      if (!navigator.mediaDevices) throw new Error("Use HTTPS to test your devices.");
      const input = (id: string) => (id === "default" ? true : id ? { deviceId: { exact: id } } : false);
      if (camera || mic) {
        const media = await navigator.mediaDevices.getUserMedia({ audio: input(mic), video: input(camera) });
        if (closed) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        if (video.current) video.current.srcObject = media;
        if (mic) {
          ctx = new AudioContext();
          const analyser = ctx.createAnalyser();
          ctx.createMediaStreamSource(media).connect(analyser);
          const buffer = new Uint8Array(256);
          const tick = () => {
            analyser.getByteTimeDomainData(buffer);
            setLevel(Math.max(...buffer) - 128);
            frame = requestAnimationFrame(tick);
          };
          tick();
        }
      }
      const list = await navigator.mediaDevices.enumerateDevices();
      if (!closed) setDevices(list);
    }
    start().catch(() => {
      if (!closed) {
        setError(
          "Could not access the selected devices. Check browser permissions or choose a different input.",
        );
        stream?.getTracks().forEach((t) => t.stop());
      }
    });
    return () => {
      closed = true;
      cancelAnimationFrame(frame);
      void ctx?.close();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [camera, mic]);
  return (
    <>
      <section className={s.card}>
        <h2>Camera and microphone</h2>
        <p>Preview your setup here. Choose your devices again in the meeting.</p>
        <div className={s.preview}>
          <video hidden={!camera || !!error} autoPlay muted playsInline ref={video} />
          {(!camera || error) && (
            <>
              <i>{name[0]}</i>
              <h2>{name}</h2>
            </>
          )}
          <label>
            Mic level <meter min="0" max="80" value={Math.max(0, level)} />
          </label>
          <div className={s.buttons}>
            <button aria-pressed={!!camera} onClick={() => setCamera(camera ? "" : "default")}>
              Camera {camera ? "on" : "off"}
            </button>
            <button aria-pressed={!!mic} onClick={() => setMic(mic ? "" : "default")}>
              Mic {mic ? "on" : "off"}
            </button>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className={s.inputs}>
          {["videoinput", "audioinput"].map((kind, i) => (
            <label key={kind}>
              {i ? "Microphone" : "Camera"}
              <select value={i ? mic : camera} onChange={(e) => (i ? setMic : setCamera)(e.target.value)}>
                <option value="">Off</option>
                <option value="default">System default</option>
                {devices
                  .filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default")
                  .map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || "Device"}
                    </option>
                  ))}
              </select>
            </label>
          ))}
        </div>
      </section>
      <section className={s.card}>
        <h2>System check</h2>
        <dl>
          <dt>Network</dt>
          <dd>{online ? "Online" : "Offline"}</dd>
          <dt>Screen sharing</dt>
          <dd>
            {typeof navigator.mediaDevices?.getDisplayMedia === "function" ? "Supported" : "Unavailable"}
          </dd>
          <dt>Recording</dt>
          <dd>Managed by admin</dd>
        </dl>
      </section>
    </>
  );
}
export function TutorCalendar({ name, history }: { name: string; history: boolean }) {
  const [items, setItems] = useState<Session[]>([]);
  const [assignments, setAssignments] = useState<ClassAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() => key(Date.now()));
  const [id, setId] = useState("");
  const [stage, setStage] = useState<"details" | "check" | "live">("details");
  const [stats, setStats] = useState<{ registered: number; present: number }>();
  const [joining, setJoining] = useState(false);
  const [notice, setNotice] = useState("");
  const [rescheduleRequests, setRescheduleRequests] = useState<RescheduleRequest[]>([]);
  const [editingTiming, setEditingTiming] = useState(false);
  const [reqDay, setReqDay] = useState("");
  const [reqTime, setReqTime] = useState("");
  const [reqReason, setReqReason] = useState("");
  const [submittingReq, setSubmittingReq] = useState(false);
  const [reqError, setReqError] = useState("");
  const openTabsRef = useRef<Map<string, Window>>(new Map());
  useEffect(() => {
    function sync() {
      setId(location.hash.startsWith("#calendar/") ? location.hash.slice(10) : "");
      setStage("details");
      setStats(undefined);
      setEditingTiming(false);
      setReqError("");
      window.scrollTo(0, 0);
    }
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const loadRequests = async (signal?: AbortSignal) => {
    try {
      const res = await fetch("/api/tutor/requests?kind=RESCHEDULE&limit=50", {
        cache: "no-store",
        signal,
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!signal?.aborted && Array.isArray(data.items)) {
        setRescheduleRequests(data.items);
      }
    } catch {
      // Non-fatal
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void loadRequests(controller.signal);
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    let refreshQueued = false;
    let hasLiveClass = false;
    let initialized = false;
    let lastLoad = 0;
    async function load() {
      const hasOpenMeeting = openTabsRef.current.size > 0;
      if (controller.signal.aborted || (!hasOpenMeeting && document.hidden) || pending) return;
      pending = true;
      lastLoad = Date.now();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      try {
        const all: Session[] = [];
        for (let offset = 0; ; offset += 50) {
          const query = new URLSearchParams({ offset: String(offset) });
          if (!history) query.set("month", selected.slice(0, 7));
          if (id) query.set("selected", decodeURIComponent(id));
          if (initialized) query.set("refresh", "1");
          const res = await fetch(path + "?" + query, {
            cache: "no-store",
            signal,
          });
          const data = await res.json();
          if (!res.ok || !Array.isArray(data.assignments) || !Array.isArray(data.classes))
            throw Error(data.error || "Unable to load the calendar.");
          if (controller.signal.aborted) return;
          if (!offset) setAssignments(data.assignments);
          all.push(...data.classes);
          if (!data.hasMore) break;
        }
        initialized = true;
        hasLiveClass = all.some((item) => item.status === "ONGOING");
        const nowMs = Date.now();
        let closedAny = false;
        for (const [classIdKey, win] of Array.from(openTabsRef.current.entries())) {
          if (win.closed) {
            openTabsRef.current.delete(classIdKey);
            continue;
          }
          const match = all.find((c) => c.id === classIdKey);
          const stillLive = match && match.status === "ONGOING" && Date.parse(match.endsAt) > nowMs;
          if (!stillLive) {
            try { win.close(); } catch { /* ignore cross-origin close restrictions */ }
            openTabsRef.current.delete(classIdKey);
            closedAny = true;
          }
        }
        if (closedAny) {
          setStage("details");
          setNotice("The host ended this class. The meeting link is no longer active.");
        }
        setItems(all.sort((a, b) => a.startsAt.localeCompare(b.startsAt)));
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error && e.name !== "TimeoutError" ? e.message : "Unable to load the calendar.");
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
        if (refreshQueued) {
          refreshQueued = false;
          void load();
        }
      }
    }
    void load();
    const timer = setInterval(() => {
      if (openTabsRef.current.size > 0 || hasLiveClass || Date.now() - lastLoad >= (history ? 120000 : 30000)) void load();
    }, 5000);
    const unsubscribe = onClassCompletion(() => {
      if (pending) refreshQueued = true;
      else void load();
    });
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", load);
    };
  }, [retry, history, selected, id]);
  const item = items.find((c) => encodeURIComponent(c.id) === id);
  useEffect(() => {
    if (!item) return;
    const controller = new AbortController();
    fetch(path + "/" + encodeURIComponent(item.id) + "/attendance", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        if (r.ok) setStats(await r.json());
      })
      .catch(() => {});
    return () => controller.abort();
  }, [item?.id, item?.status]);
  const assignment = (c: Session) =>
    assignments.find((a) => a.batchId === c.batchId && a.courseId === c.courseId);
  const code = (c: Session) => assignment(c)?.batchCode || c.batchId;
  const today = key(Date.now());
  const base = Date.parse(selected);
  const month = new Date(base);
  month.setUTCDate(1);
  const first = month.getTime() - ((month.getUTCDay() + 6) % 7) * day;
  const nextMonth = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1);
  const days = Math.ceil((nextMonth - first) / day / 7) * 7;
  function move(n: number) {
    setSelected(key(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + n, 1)));
  }
  const show = history
    ? items.filter((c) => c.status === "COMPLETED").reverse()
    : items.filter((c) => key(c.startsAt) >= selected && key(c.startsAt) < key(base + 3 * day));
  const back = () => {
    location.hash = "calendar";
    setStage("details");
  };
  async function join(c: Session) {
    const tab = window.open("about:blank", "_blank");
    if (!tab) {
      setError("Allow pop-ups to join the class.");
      return;
    }
    tab.opener = null;
    setJoining(true);
    setNotice("");
    try {
      const res = await fetch(path + "/" + encodeURIComponent(c.id), { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      tab.location.replace(data.joinUrl);
      openTabsRef.current.set(c.id, tab);
      setStage("live");
      window.scrollTo(0, 0);
    } catch (e) {
      tab.close();
      setError(e instanceof Error ? e.message : "Could not join class.");
    } finally {
      setJoining(false);
    }
  }
  const done = item?.status === "COMPLETED";
  const live = item?.status === "ONGOING";
  const check = stage === "check" && !done && item?.status !== "CANCELLED";
  const room = stage === "live" && live;
  const classRequests = item
    ? rescheduleRequests.filter((r) => r.classId === item.id)
    : [];
  const pendingReschedule = classRequests.find((r) => r.status === "PENDING");
  const latestReschedule = pendingReschedule || classRequests[0];

  function openEditTiming(sessionItem: Session) {
    setReqDay(key(sessionItem.startsAt));
    setReqTime(clock24(sessionItem.startsAt));
    setReqReason("");
    setReqError("");
    setEditingTiming(true);
  }

  async function submitReschedule(e: React.FormEvent) {
    e.preventDefault();
    if (!item || submittingReq) return;
    if (!reqDay || !reqTime || !reqReason.trim()) {
      setReqError("Choose a new date, start time, and reason.");
      return;
    }
    setSubmittingReq(true);
    setReqError("");
    try {
      const res = await fetch("/api/tutor/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "RESCHEDULE",
          classId: item.id,
          requestedDay: reqDay,
          requestedTime: reqTime,
          reason: reqReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Could not submit reschedule request.");
      setEditingTiming(false);
      setNotice("Reschedule request submitted for admin approval.");
      await loadRequests();
    } catch (err) {
      setReqError(err instanceof Error ? err.message : "Could not submit reschedule request.");
    } finally {
      setSubmittingReq(false);
    }
  }
  const status = (c: Session) =>
    c.status === "SCHEDULED"
      ? Date.parse(c.endsAt) <= Date.now()
        ? "Ended without starting"
        : key(c.startsAt) === today
        ? "Today"
        : "Scheduled"
      : c.status === "ONGOING"
        ? "Live"
        : c.status === "CANCELLED"
          ? "Cancelled"
          : c.published
            ? "Published"
            : "Completed";
  return (
    <div className={s.wrap}>
      {!history && (
        <header>
          <p>
            Tutor Portal　/　<button onClick={back}>Calendar</button>
            {id && (
              <>
                　/　
                <b>
                  {done ? "Complete Class" : check ? "Pre-join check" : room ? "Live class" : "Class details"}
                </b>
              </>
            )}
          </p>
          <h1>
            {!id
              ? "Calendar"
              : done
                ? "Class completed"
                : check
                  ? "Ready to go live?"
                  : room
                    ? "Live class"
                    : "Class details"}
          </h1>
          <p>
            {!id
              ? "See your scheduled classes and open a session to get started."
              : item && full(item.startsAt) + " · " + time(item)}
          </p>
        </header>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error} <button onClick={() => { setError(""); setLoading(true); setRetry(value => value + 1); }}>Retry</button></p>}
      {loading ? (
        <p role="status">Loading classes…</p>
      ) : error && !items.length ? null : !id ? (
        <>
          {!history && (
            <section className={s.card}>
              <div className={s.month}>
                <h2>{format(base, { month: "long", year: "numeric" })}</h2>
                <span>IST</span>
                <button aria-label="Previous month" onClick={() => move(-1)}>
                  <ChevronLeft size={16} />
                </button>
                <button aria-label="Next month" onClick={() => move(1)}>
                  <ChevronRight size={16} />
                </button>
              </div>
              <div className={s.grid}>
                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
                  <span key={d}>{d}</span>
                ))}
                {Array.from({ length: days }, (_, i) => {
                  const date = key(first + i * day),
                    list = items.filter((c) => key(c.startsAt) === date && c.status !== "CANCELLED");
                  return (
                    <button
                      key={date}
                      aria-label={full(date) + ", " + list.length + (list.length === 1 ? " class" : " classes")}
                      aria-pressed={date === selected}
                      className={date.slice(0, 7) !== selected.slice(0, 7) ? s.outside : ""}
                      onClick={() => setSelected(date)}
                    >
                      <div>
                        {Number(date.slice(-2))}
                        <span data-active={!!list.length}>
                          {list.length}
                          <em> {list.length === 1 ? "class" : "classes"}</em>
                        </span>
                      </div>
                      {list.slice(0, 2).map((c) => (
                        <small key={c.id}>{c.title}</small>
                      ))}
                    </button>
                  );
                })}
              </div>
              <p>Selected · {full(selected)}</p>
            </section>
          )}
          <section className={s.card}>
            <h2>{history ? "Completed classes" : selected < today ? "Classes" : "Upcoming classes"}</h2>
            <p>
              {history
                ? "Recording and publication are managed by the administrator."
                : show.length +
                  (show.length === 1 ? " session · " : " sessions · ") +
                  format(base, { day: "numeric", month: "short" }) +
                  " – " +
                  format(base + 2 * day, { day: "numeric", month: "short" })}
            </p>
            {show.map((c) => (
              <div key={c.id} className={s.row}>
                <div>
                  <b>{c.title}</b>
                  <p>
                    {format(c.startsAt, { weekday: "short", day: "numeric", month: "short" })} · {time(c)} ·{" "}
                    {code(c)}
                  </p>
                </div>
                <span>{status(c)}</span>
                <button
                  onClick={() => {
                    location.hash = "calendar/" + encodeURIComponent(c.id);
                  }}
                >
                  View class　→
                </button>
              </div>
            ))}
            {!show.length && <p>No classes here.</p>}
          </section>
        </>
      ) : !item ? (
        <button onClick={back}>Class unavailable. Back to calendar</button>
      ) : (
        <>
          {check && <DeviceCheck name={name} />}
          {room && (
            <section className={s.preview}>
              <h2>Live class · {item.provider}</h2>
              <p>Hosted by {item.hostName || "Admin"}</p>
              <h2>{item.title}</h2>
              <p>
                Use the meeting tab for video, chat and screen sharing. Leave the meeting there when you
                finish.
              </p>
              <button onClick={() => join(item)}>Rejoin meeting →</button>
            </section>
          )}
          <section className={s.card}>
            {done ? (
              <div className={s.month}>
                <Check color="green" size={40} />
                <h2>Session completed</h2>
              </div>
            ) : (
              <span className={s.badge}>{status(item)}</span>
            )}
            <h2>{item.title}</h2>
            <p>
              {assignment(item)?.courseTitle} · {code(item)} · Week {item.weekNumber}
            </p>
            <dl>
              <dt>Host</dt>
              <dd>{item.hostName || "Administrator"}</dd>
              <dt>Class time</dt>
              <dd>{time(item)}</dd>
              {done && item.startedAt && item.completedAt ? (
                <>
                  <dt>Actual duration</dt>
                  <dd>
                    {Math.round((Date.parse(item.completedAt) - Date.parse(item.startedAt)) / 60000)} min
                  </dd>
                </>
              ) : (
                <>
                  <dt>Scheduled duration</dt>
                  <dd>{Math.round((Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 60000)} min</dd>
                </>
              )}
              <dt>{done ? "Attendance" : "Enrolled"}</dt>
              <dd>
                {stats
                  ? (done ? stats.present + " of " : "") + stats.registered + (stats.registered === 1 ? " student" : " students")
                  : "Unavailable"}
              </dd>
            </dl>
            {item.prepNotes && (
              <>
                <hr />
                <b>Session plan</b>
                <p>{item.prepNotes}</p>
              </>
            )}
            {latestReschedule && (
              <div className={s.requestBanner} role="status">
                <strong>
                  Reschedule request ({latestReschedule.status.toLowerCase()})
                </strong>
                {latestReschedule.requestedDay && latestReschedule.requestedTime
                  ? ` · Requested ${latestReschedule.requestedDay} at ${latestReschedule.requestedTime} IST`
                  : ""}
                {latestReschedule.decisionNote ? ` · Admin note: ${latestReschedule.decisionNote}` : ""}
              </div>
            )}
            <hr />
            <div className={s.buttons}>
              <button onClick={back}>Back to calendar</button>
              {item.status === "SCHEDULED" && !check && !room && !pendingReschedule && (
                <button
                  type="button"
                  onClick={() => openEditTiming(item)}
                >
                  Edit timing
                </button>
              )}
              {!done && !room && item.status !== "CANCELLED" && (
                <button
                  className={s.primary}
                  disabled={joining || (check && !live)}
                  onClick={() => {
                    if (check) void join(item);
                    else {
                      setStage("check");
                      window.scrollTo(0, 0);
                    }
                  }}
                >
                  {check ? (live ? "Join class →" : "Waiting for host") : "Pre-join check →"}
                </button>
              )}
            </div>
          </section>
          {editingTiming && item.status === "SCHEDULED" && !check && !room && (
            <section className={s.card}>
              <h2>Request timing change</h2>
              <p>
                Choose a new date and start time in IST. An administrator will review and apply the reschedule.
              </p>
              <form className={s.rescheduleForm} onSubmit={(e) => void submitReschedule(e)}>
                <div className={s.inputs}>
                  <label>
                    New date (IST)
                    <input
                      type="date"
                      required
                      min={today}
                      value={reqDay}
                      onChange={(e) => setReqDay(e.target.value)}
                    />
                  </label>
                  <label>
                    New start time (IST)
                    <input
                      type="time"
                      required
                      value={reqTime}
                      onChange={(e) => setReqTime(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Reason for rescheduling
                  <textarea
                    required
                    maxLength={1500}
                    placeholder="Share why you need to move this session..."
                    value={reqReason}
                    onChange={(e) => setReqReason(e.target.value)}
                  />
                </label>
                {reqError && <p role="alert">{reqError}</p>}
                <div className={s.buttons}>
                  <button type="button" onClick={() => setEditingTiming(false)} disabled={submittingReq}>
                    Cancel
                  </button>
                  <button type="submit" className={s.primary} disabled={submittingReq}>
                    {submittingReq ? "Submitting…" : "Submit request"}
                  </button>
                </div>
              </form>
            </section>
          )}
          {(live || done) && (
            <section className={s.card}>
              <h2>Class attendance</h2>
              <p>Mark attending students as Present so they can submit class feedback once the session ends.</p>
              <ClassAttendance key={item.id} session={item} />
            </section>
          )}
          {!room && !check && (
            <section className={s.card}>
              <h2>{done ? "After class" : "Before class"}</h2>
              <p>
                {done
                  ? item.published
                    ? "The recording has been published to this batch."
                    : "The administrator handles the recording and publishes it for students."
                  : "Check your camera and microphone. The administrator hosts and records this class."}
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
