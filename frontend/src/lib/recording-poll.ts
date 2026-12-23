export const ACTIVE_RECORDING_POLL_MS = 15_000;
export const IDLE_RECORDING_POLL_MS = 60_000;

export function startRecordingPoll(poll: (signal: AbortSignal) => Promise<number>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dueAt = Date.now();
  let inFlight = false;

  const canPoll = () => !controller.signal.aborted && !document.hidden && navigator.onLine;

  function schedule() {
    clearTimeout(timer);
    if (!inFlight && canPoll()) {
      timer = setTimeout(run, Math.max(0, dueAt - Date.now()));
    }
  }

  async function run() {
    if (inFlight || !canPoll()) return;
    inFlight = true;
    let delay = IDLE_RECORDING_POLL_MS;
    try {
      delay = await poll(controller.signal);
    } finally {
      dueAt = Date.now() + delay;
      inFlight = false;
      schedule();
    }
  }

  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("online", schedule);
  window.addEventListener("offline", schedule);
  schedule();

  return () => {
    controller.abort();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
    window.removeEventListener("online", schedule);
    window.removeEventListener("offline", schedule);
  };
}
