import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACTIVE_RECORDING_POLL_MS, IDLE_RECORDING_POLL_MS, startRecordingPoll } from "../frontend/src/lib/recording-poll";

const page = Object.assign(new EventTarget(), { hidden: false });
const browser = new EventTarget();
const connection = { onLine: true };

beforeEach(() => {
  vi.useFakeTimers();
  page.hidden = false;
  connection.onLine = true;
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", browser);
  vi.stubGlobal("navigator", connection);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits for each request to finish and schedules the next based on recording activity", async () => {
  let resolveFirst!: (delay: number) => void;
  const poll = vi.fn().mockImplementationOnce(() => new Promise<number>(resolve => { resolveFirst = resolve; }))
    .mockResolvedValue(IDLE_RECORDING_POLL_MS);
  const stop = startRecordingPoll(poll);
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    browser.dispatchEvent(new Event("online"));
    expect(poll).toHaveBeenCalledTimes(1);
    resolveFirst(ACTIVE_RECORDING_POLL_MS);
    await vi.advanceTimersByTimeAsync(ACTIVE_RECORDING_POLL_MS - 1);
    expect(poll).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(IDLE_RECORDING_POLL_MS - 1);
    expect(poll).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
});

it("pauses while hidden or offline and coalesces wake-up events", async () => {
  const poll = vi.fn((_signal: AbortSignal) => Promise.resolve(IDLE_RECORDING_POLL_MS));
  const stop = startRecordingPoll(poll);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(1);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(IDLE_RECORDING_POLL_MS);
    expect(poll).toHaveBeenCalledTimes(1);
    connection.onLine = false;
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(IDLE_RECORDING_POLL_MS);
    expect(poll).toHaveBeenCalledTimes(1);
    connection.onLine = true;
    browser.dispatchEvent(new Event("online"));
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(2);
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
  expect(poll.mock.calls[1]?.[0].aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(IDLE_RECORDING_POLL_MS);
  expect(poll).toHaveBeenCalledTimes(2);
});
