"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowRight, Maximize, Minimize, Pause, Play, Search, X, Volume2, VolumeX } from "lucide-react";
import { AdaptiveVideo } from "../learning/AdaptiveVideo";
import s from "./RecordingLibrary.module.css";

type Recording = {
  id: string;
  title: string;
  date: string;
  batchCode: string;
  courseTitle: string;
  durationSeconds?: number;
  videoUrl: string;
};
function subscribe(sync: () => void) {
  window.addEventListener("hashchange", sync);
  return () => window.removeEventListener("hashchange", sync);
}
const getPath = () => location.hash;
const time = (n: number) => Math.floor(n / 60) + ":" + String(Math.floor(n % 60)).padStart(2, "0");
function details(r: Recording, full = false) {
  const date = new Date(r.date).toLocaleDateString("en-GB", {
    day: "numeric",
    month: full ? "long" : "short",
    year: full ? "numeric" : undefined,
    timeZone: "Asia/Kolkata",
  });
  return [
    ...(full ? [date, r.batchCode] : [r.courseTitle, r.batchCode, date]),
    r.durationSeconds ? Math.max(1, Math.round(r.durationSeconds / 60)) + " min" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function Player({ recording: r }: { recording: Recording }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [full, setFull] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [position, seek] = useState(0);
  const [duration, setDuration] = useState(r.durationSeconds || 0);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  function close() {
    location.replace("#recordings");
  }
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const sync = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener("fullscreenchange", sync);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      modal.close();
    };
  }, []);
  async function maximize() {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }
    if (full) {
      setFull(false);
      return;
    }
    try {
      await frame.current!.requestFullscreen();
    } catch {
      setFull(true);
    }
  }
  function toggle() {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => setPlaying(false));
    else v.pause();
  }
  const Icon = playing ? Pause : Play;
  return (
    <dialog
      ref={dialog}
      aria-labelledby="recording-title"
      className={s.modal}
      onCancel={(e) => {
        e.preventDefault();
        if (full) void maximize();
        else close();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className={s.frame} ref={frame} data-full={full}>
        <header>
          <div>
            <h2 id="recording-title">{r.title}</h2>
            <p>{details(r, full)}</p>
          </div>
          {full ? (
            <span>Fullscreen</span>
          ) : (
            <button aria-label="Close player" onClick={close}>
              <X size={20} />
            </button>
          )}
        </header>
        <div className={s.stage}>
          <AdaptiveVideo
            key={retry}
            ref={video}
            playsInline
            autoPlay
            preload="auto"
            muted={muted}
            src={r.videoUrl}
            onClick={toggle}
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
              if (retry) e.currentTarget.currentTime = position;
            }}
            onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
            onPlaying={() => {
              setLoading(false);
              setPlaying(true);
            }}
            onCanPlay={() => {
              setError(false);
              setLoading(false);
            }}
            onWaiting={() => setLoading(true)}
            onPause={() => setPlaying(false)}
            onError={() => setError(true)}
          />
          {error ? (
            <div role="alert">
              Recording unavailable. Check your connection and access.
              <button
                onClick={() => {
                  setError(false);
                  setLoading(true);
                  setRetry((n) => n + 1);
                }}
              >
                Retry
              </button>
            </div>
          ) : loading ? (
            <span role="status">Loading recording…</span>
          ) : (
            <button className={s.center} onClick={toggle} data-playing={playing}>
              <Icon size={22} />
              {playing ? "Pause" : "Play"}
            </button>
          )}
        </div>
        <footer>
          <input
            type="range"
            aria-label="Seek recording"
            min={0}
            max={duration || 1}
            step={0.1}
            value={position}
            disabled={!duration || error}
            style={{
              background:
                "linear-gradient(to right,#ff6c26 " + (100 * position) / (duration || 1) + "%,#454548 0)",
            }}
            onChange={(e) => {
              if (video.current) video.current.currentTime = Number(e.target.value);
              seek(Number(e.target.value));
            }}
          />
          <div>
            <button className={s.play} aria-label={playing ? "Pause video" : "Play video"} onClick={toggle}>
              <Icon size={10} fill="currentColor" />
            </button>
            <output>
              {time(position)} / {time(duration)}
            </output>
            <button aria-label={muted ? "Unmute" : "Mute"} onClick={() => setMuted(!muted)}>
              {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <button className={s.expand} onClick={() => void maximize()}>
              {full ? <Minimize size={20} /> : <Maximize size={20} />}
              {full ? "Exit fullscreen" : "Maximize"}
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  );
}

export function RecordingLibrary() {
  const hash = useSyncExternalStore(subscribe, getPath, () => "");
  const id = hash.split("/")[1];
  const [rows, setRows] = useState<Recording[]>();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(3);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    fetch("/api/tutor/recordings", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const body = await response.json();
        if (!controller.signal.aborted) setRows(body.recordings);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [refresh]);
  const selected = rows?.find((r) => r.id === id);
  const matches = (rows || []).filter((r) =>
    (r.title + " " + details(r)).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const recent = matches.slice(0, limit);
  return (
    <div className={s.library}>
      <nav>
        Tutor Portal <span>/</span> <strong>Class Recordings</strong>
      </nav>
      <h1>Class Recordings</h1>
      <p>Manage the class videos available to your students.</p>
      <section>
        <h2>My Recording library</h2>
        <label>
          <Search size={20} strokeWidth={3} />
          <input
            type="search"
            placeholder="Search recordings"
            aria-label="Search recordings"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(3);
            }}
          />
        </label>
        {error ? (
          <p role="alert">
            Could not load recordings. <button onClick={() => setRefresh((n) => n + 1)}>Retry</button>
          </p>
        ) : !rows ? (
          <p role="status">Loading recordings…</p>
        ) : (
          <>
            {id && !selected && (
              <p role="alert">
                This recording is unavailable. <a href="#recordings">Back to library</a>
              </p>
            )}
            {recent.map((r) => (
              <article key={r.id}>
                <span>
                  <Play size={20} fill="#ff6c26" strokeWidth={0} />
                </span>
                <div>
                  <strong>{r.title}</strong>
                  <p>{details(r)}</p>
                </div>
                <small>Published</small>
                <a href={"#recordings/" + r.id} aria-label={"View " + r.title}>
                  View <ArrowRight size={16} />
                </a>
              </article>
            ))}
            {!recent.length ? (
              <p>{query ? "No matching recordings." : "No recordings published yet."}</p>
            ) : (
              <p>
                Showing {recent.length} {query ? "matching" : "recent"}{" "}
                {recent.length === 1 ? "recording" : "recordings"} · {rows.length} published{" "}
                {matches.length > limit && <button onClick={() => setLimit((n) => n + 12)}>Show more</button>}
              </p>
            )}
          </>
        )}
      </section>
      {selected && <Player key={selected.id} recording={selected} />}
    </div>
  );
}
