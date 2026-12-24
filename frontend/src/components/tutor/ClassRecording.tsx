"use client";
import { browserUUID } from "@/lib/browser-uuid";

import { openLocalRecording } from "@/lib/local-recording-file";
import { useEffect, useRef, useState } from "react";
import type { TutorClassSession } from "@shared/lib/class-session-schema";

type Capture = {
  recorder: MediaRecorder;
  stopMedia: () => void;
};

type Finished = {
  url: string;
  filename: string;
  bytes: number;
  event: { eventId: string; mimeType: string; sizeBytes: number; durationSeconds: number };
};

const MAX_DURATION_MS = (4 * 60 * 60 - 60) * 1000;
const formats = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

export function ClassRecording({ session, onClose }: { session: TutorClassSession; onClose: () => void }) {
  const [state, setState] = useState<"idle" | "starting" | "recording" | "paused" | "stopping">("idle");
  const [mic, setMic] = useState(true);
  const [noticeGiven, setNoticeGiven] = useState(false);
  const [message, setMessage] = useState("");
  const [automation, setAutomation] = useState("");
  const [finished, setFinished] = useState<Finished | null>(null);
  const capture = useRef<Capture | null>(null);
  const downloadUrl = useRef<string | null>(null);
  const releaseFile = useRef<(() => Promise<void>) | null>(null);
  const mounted = useRef(true);
  const status = useRef(session.status);
  const request = useRef(false);
  const terminal = session.status === "COMPLETED" || session.status === "CANCELLED";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const active = capture.current;
      if (active && active.recorder.state !== "inactive") active.recorder.stop();
      active?.stopMedia();
      if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
      if (releaseFile.current) void releaseFile.current();
    };
  }, []);

  useEffect(() => {
    status.current = session.status;
    if (terminal && capture.current && capture.current.recorder.state !== "inactive") capture.current.recorder.stop();
  }, [session.status, terminal]);

  useEffect(() => {
    if (state === "idle" && !finished) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state, finished]);

  async function report(item: Finished) {
    setAutomation("");
    try {
      const res = await fetch(`/api/tutor/class-sessions/${encodeURIComponent(session.id)}/capture`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(item.event),
      });
      const data = await res.json();
      if (!res.ok || data.automation === "pending") throw new Error("Capture status pending");
      if (mounted.current) setAutomation(data.automation === "reported"
        ? "Recording details sent to automation." : "Recording details saved.");
    } catch {
      if (mounted.current) setAutomation("Recording details could not be synced. Your download is ready.");
    }
  }

  async function start() {
    if (request.current || capture.current || finished || !noticeGiven || terminal) return;
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === "undefined") {
      setMessage("Screen recording requires a supported desktop browser over HTTPS or localhost.");
      return;
    }
    request.current = true;
    setState("starting");
    setMessage("");
    setAutomation("");
    let display: MediaStream | undefined;
    let microphone: MediaStream | undefined;
    let audio: AudioContext | undefined;
    let mixed: MediaStreamAudioDestinationNode | undefined;
    let timeout: number | undefined;
    let fileStore: Awaited<ReturnType<typeof openLocalRecording>> | undefined;
    const stopMedia = () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
      for (const stream of [display, microphone, mixed?.stream]) {
        stream?.getTracks().forEach((track) => track.stop());
      }
      if (audio && audio.state !== "closed") void audio.close().catch(() => undefined);
    };
    try {
      display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 24 } }, audio: true });
      if (mic) microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      const video = display.getVideoTracks()[0];
      if (!mounted.current || status.current === "COMPLETED" || status.current === "CANCELLED" || video?.readyState !== "live") {
        stopMedia();
        if (mounted.current) {
          setState("idle");
          setMessage("Screen sharing ended before the recording started.");
        }
        return;
      }
      const screenAudio = display.getAudioTracks();
      const micAudio = microphone?.getAudioTracks() ?? [];
      let combinedAudio = [...screenAudio, ...micAudio];
      if (screenAudio.length && micAudio.length) {
        audio = new AudioContext();
        mixed = audio.createMediaStreamDestination();
        audio.createMediaStreamSource(new MediaStream(screenAudio)).connect(mixed);
        audio.createMediaStreamSource(new MediaStream(micAudio)).connect(mixed);
        await audio.resume();
        combinedAudio = mixed.stream.getAudioTracks();
      }
      const mimeType = formats.find((type) => MediaRecorder.isTypeSupported(type));
      if (!mimeType) throw new Error("This browser cannot record MP4 or WebM.");
      const recorder = new MediaRecorder(new MediaStream([video, ...combinedAudio]), {
        mimeType, videoBitsPerSecond: 1200000,
      });
      const store = await openLocalRecording();
      fileStore = store;
      const startedAt = performance.now();
      let pauseStarted = 0;
      let pausedMs = 0;
      recorder.addEventListener("pause", () => { pauseStarted = performance.now(); });
      recorder.addEventListener("resume", () => { if (pauseStarted) pausedMs += performance.now() - pauseStarted; pauseStarted = 0; });
      let failed = false;
      let stopReason = "";
      const stop = (reason: string) => {
        if (recorder.state === "inactive") return;
        stopReason = reason;
        if (mounted.current) setState("stopping");
        recorder.stop();
      };
      recorder.ondataavailable = ({ data }) => {
        if (!data.size) return;
        if (!store.append(data)) {
          failed = true;
          stop("Local recording storage reached its limit.");
        } else if (store.nearLimit) {
          stop("This recording reached its file size limit.");
        }
      };
      recorder.onerror = () => {
        failed = true;
        stop("The browser reported a recording error.");
      };
      recorder.onstop = async () => {
        const durationSeconds = Math.min(14400, Math.round((performance.now() - startedAt - pausedMs - (pauseStarted ? performance.now() - pauseStarted : 0)) / 1000));
        stopMedia();
        capture.current = null;
        if (!mounted.current) { await store.dispose(); return; }
        setState("stopping");
        const format = mimeType.startsWith("video/mp4") ? "video/mp4" : "video/webm";
        let file: Blob;
        try { file = await store.finish(format); }
        catch {
          await store.dispose();
          if (mounted.current) { setState("idle"); setMessage("Local storage could not finish saving the recording."); }
          return;
        }
        if (!mounted.current) { await store.dispose(); return; }
        setState("idle");
        if (!file.size) {
          await store.dispose();
          setMessage("The browser did not produce a recording. Choose the meeting tab and try again.");
          return;
        }
        failed ||= store.failed;
        releaseFile.current = store.dispose;
        const url = URL.createObjectURL(file);
        downloadUrl.current = url;
        const safeTitle = session.title.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "class";
        const item = {
          url, filename: `${safeTitle}-${new Date().toISOString().slice(0, 10)}.${format.split("/")[1]}`,
          bytes: file.size,
          event: {
            mimeType: format, eventId: browserUUID(), sizeBytes: file.size,
            durationSeconds,
          },
        };
        setFinished(item);
        setMessage(failed ? "The recording may be incomplete. Download it and check playback." : stopReason);
        if (!failed) void report(item);
      };
      if (video.readyState !== "live" || !mounted.current || ["COMPLETED", "CANCELLED"].includes(status.current)) {
        throw new Error("The shared screen is no longer available.");
      }
      video.addEventListener("ended", () => stop("Screen sharing ended. The recording is ready."), { once: true });
      recorder.start(1000);
      capture.current = { recorder, stopMedia };
      timeout = window.setTimeout(() => stop("This recording reached the time limit."), MAX_DURATION_MS);
      setState("recording");
      const audioMessage = screenAudio.length ? "Recording screen and shared audio." : micAudio.length
        ? "Recording screen and microphone. The browser did not share meeting audio."
        : "Recording screen without audio.";
      setMessage(store.diskBacked ? audioMessage : audioMessage + " Browser storage unavailable. This recording is limited to 32 MiB.");
    } catch (error) {
      stopMedia();
      if (fileStore) await fileStore.dispose();
      if (!mounted.current) return;
      setState("idle");
      setMessage(error instanceof DOMException && ["NotAllowedError", "AbortError"].includes(error.name)
        ? "Screen or microphone permission was declined." : "Recording could not start. Check your browser permissions and selected source.");
    } finally {
      request.current = false;
    }
  }

  function clear() {
    if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
    downloadUrl.current = null;
    if (releaseFile.current) void releaseFile.current();
    releaseFile.current = null;
    setFinished(null);
    setAutomation("");
    setMessage("");
  }

  return (
    <section aria-label="Class recording" className="rounded-xl border border-orange-200 bg-orange-50/50 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">Record {session.title}</h3>
        {state === "idle" && !finished && <button type="button" className="text-sm underline" onClick={onClose}>Close recorder</button>}
      </div>
      {!finished && state === "idle" && !terminal && (
        <>
          <p className="text-sm text-stone-700">Open the meeting, then select its tab or a screen. Enable shared audio in the browser picker if available.</p>
          <label className="flex gap-2 items-start text-sm"><input type="checkbox" checked={noticeGiven} onChange={(e) => setNoticeGiven(e.target.checked)} />I’ve notified participants that I will record this class.</label>
          <label className="flex gap-2 items-start text-sm"><input type="checkbox" checked={mic} onChange={(e) => setMic(e.target.checked)} />Include my microphone</label>
          <button type="button" disabled={!noticeGiven} onClick={() => void start()} className="rounded-lg bg-orange-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Start recording</button>
        </>
      )}
      {state === "starting" && <p role="status" className="text-sm">Choose what to share in the browser picker.</p>}
      {(state === "recording" || state === "paused") && <div className="flex flex-wrap gap-2">
      <button type="button" className="rounded-lg border px-4 py-2 text-sm font-semibold" onClick={() => {
        const recorder = capture.current?.recorder;
        if (recorder?.state === "recording") { recorder.pause(); setState("paused"); }
        else if (recorder?.state === "paused") { recorder.resume(); setState("recording"); }
      }}>{state === "paused" ? "Resume recording" : "Pause recording"}</button>
      <button type="button" onClick={() => {
        if (!capture.current || capture.current.recorder.state === "inactive") return;
        setState("stopping");
        capture.current.recorder.stop();
      }} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white">Stop recording</button></div>}
      {state === "stopping" && <p role="status" className="text-sm">Preparing download…</p>}
      {message && <p role="status" className="text-sm text-stone-700">{message}</p>}
      {finished && (
        <>
          <p className="text-sm">Save the recording before leaving this page. File size: {(finished.bytes / 1048576).toFixed(1)} MiB.</p>
          <div className="flex flex-wrap gap-3">
            <a href={finished.url} download={finished.filename} className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-semibold text-white">Download recording</a>
            <button type="button" onClick={() => { clear(); onClose(); }} className="text-sm underline">Clear recording from this page</button>
          </div>
          {automation && <p role="status" className="text-sm">{automation}</p>}
          {automation.includes("could not") && <button type="button" className="text-sm underline" onClick={() => void report(finished)}>Retry sync</button>}
        </>
      )}
    </section>
  );
}
