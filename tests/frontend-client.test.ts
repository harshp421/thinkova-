import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browserUUID } from "@/lib/browser-uuid";
import { notifySessionChange } from "@/lib/session-change";
import { announceClassCompletion, onClassCompletion } from "../frontend/src/lib/class-completion-events";
import { checkoutParentSignIn, portalDestination } from "../frontend/src/lib/auth-redirect";
import { readCheckout } from "../frontend/src/lib/registration-client";
import { uploadTutorVideo } from "../frontend/src/lib/upload-video-client";
import { uploadSourceRecording } from "../frontend/src/lib/chunked-video-client";
import { ACTIVE_RECORDING_POLL_MS, IDLE_RECORDING_POLL_MS, startRecordingPoll } from "../frontend/src/lib/recording-poll";

describe("Browser UUID & cross-tab session change", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("generates distinct UUIDs for HTTP clients and notifies other tabs", () => {
    const webCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: webCrypto.getRandomValues.bind(webCrypto) });
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem });
    notifySessionChange();
    notifySessionChange();
    expect(setItem).toHaveBeenCalledTimes(2);
    for (const [key, value] of setItem.mock.calls) {
      expect(key).toBe("thinkova_session_change");
      expect(value).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    }
    expect(setItem.mock.calls[0]?.[1]).not.toBe(setItem.mock.calls[1]?.[1]);
  });

  it("uses native UUIDs and tolerates disabled storage", () => {
    vi.stubGlobal("crypto", { randomUUID: () => "native" });
    expect(browserUUID()).toBe("native");
    vi.stubGlobal("localStorage", { setItem() { throw new Error("blocked"); } });
    expect(notifySessionChange).not.toThrow();
  });
});

describe("Class completion events", () => {
  it("asks both dashboard listeners to refresh after completion", async () => {
    const tutorRefresh = vi.fn();
    const learnerRefresh = vi.fn();
    const stopTutor = onClassCompletion(tutorRefresh);
    const stopLearner = onClassCompletion(learnerRefresh);

    try {
      expect(tutorRefresh).not.toHaveBeenCalled();
      expect(learnerRefresh).not.toHaveBeenCalled();

      announceClassCompletion();

      await vi.waitFor(() => {
        expect(tutorRefresh).toHaveBeenCalledTimes(1);
        expect(learnerRefresh).toHaveBeenCalledTimes(1);
      });

      stopTutor();
      announceClassCompletion();

      await vi.waitFor(() => expect(learnerRefresh).toHaveBeenCalledTimes(2));
      expect(tutorRefresh).toHaveBeenCalledTimes(1);
    } finally {
      stopTutor();
      stopLearner();
    }
  });
});

describe("Parent checkout navigation", () => {
  it("preserves the learner, course and renewal options through parent sign-in", () => {
    const checkout = "/checkout?courseId=robotics-starter&studentId=child&enrolPlan=yearly";
    const signIn = new URL(checkoutParentSignIn(checkout), "https://example.test");
    expect(signIn.pathname).toBe("/login-student");
    expect(signIn.searchParams.get("redirect")).toBe(checkout);
    expect(portalDestination("/who-is-learning", signIn.searchParams.get("redirect"))).toBe(checkout);
  });

  it("uses the hosted Cashfree payment URL for the selected environment", async () => {
    const result = await readCheckout(Response.json({
      ok: true, success: true, status: "success", paymentSessionId: "fixture-session",
      environment: "SANDBOX", checkoutUrl: "/admin",
    }), () => {});
    expect(result.checkoutUrl).toBe("https://payments-test.cashfree.com/order/#fixture-session");
  });

  it("opens the matching learner course for an included enrolment", async () => {
    const result = await readCheckout(Response.json({
      ok: true, success: true, status: "success", covered: true, studentId: "learner", courseId: "ai-study-helper",
    }), () => {});
    expect(result).toMatchObject({ learningUrl: "/learning/learner?courseId=ai-study-helper", paymentSessionId: undefined });
  });
});

describe("Browser video upload clients", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])("uses one backend-issued ID throughout the browser upload (lost response %s)", async lostResponse => {
    const id = "33f07d7e-4697-470b-b935-c5a31986f442";
    const path = "/api/tutor/videos/upload";
    const complete = { success: true, videoId: id, videoUrl: "/api/learning/videos/blob/" + id, storage: "azure_blob" };
    const file = new File(["test-video"], "lesson.mp4", { type: "video/mp4" });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(init.method + " " + url);
      if (url === path) {
        expect(JSON.parse(String(init.body))).toMatchObject({ transfer: "backend", fileName: file.name, sizeBytes: file.size });
        return Response.json({ success: true, videoId: id, headers: { "Content-Type": "video/mp4" } });
      }
      return Response.json(complete);
    });
    vi.stubGlobal("XMLHttpRequest", class {
      upload = {};
      onload?: () => void;
      onerror?: () => void;
      status = 200;
      responseText = JSON.stringify(complete);
      open(method: string, url: string) { calls.push(method + " " + url); }
      setRequestHeader() {}
      send(body: File) {
        expect(body).toBe(file);
        if (lostResponse) this.onerror?.(); else this.onload?.();
      }
    });
    const progress = vi.fn();
    expect(await uploadTutorVideo({ file, courseId: "robotics", weekNumber: 1, onProgress: progress })).toEqual(complete);
    const expected = ["POST " + path, "PUT " + path + "/" + id];
    if (lostResponse) expected.push("POST " + path + "/" + id);
    expect(calls).toEqual(expected);
    expect(progress).toHaveBeenLastCalledWith(100);
  });

  it("recovers the saved UUID, skips an acknowledged chunk and sends two missing chunks concurrently", async () => {
    const id = "33f07d7e-4697-470b-b935-c5a31986f442";
    const storage = new Map<string, string>();
    const sent: number[] = [];
    const received: Record<string, { bytes: number; sha256: string }> = {};
    let reservations = 0;
    let active = 0;
    let peak = 0;
    let interrupt = true;
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
    vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
      if (url.endsWith("/upload")) {
        reservations++;
        return Response.json({ videoId: id, chunkSize: 4, status: "UPLOADING" });
      }
      if (url.endsWith("?status=1")) return Response.json({ videoId: id, chunkSize: 4, status: "UPLOADING", chunks: received });
      if (options?.method === "POST") return Response.json({ videoId: id, status: "queued" });
      const index = Number(url.split("chunk=")[1]);
      sent.push(index);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, index === 0 ? 1 : 10));
      active--;
      if (interrupt && index !== 0) return Response.json({ error: "Interrupted" }, { status: 409 });
      received[index] = { bytes: (options?.body as Blob).size, sha256: new Headers(options?.headers).get("x-chunk-sha256")! };
      return Response.json({ success: true });
    });
    const input = { owner: "tutor", file: new File(["abcdefghijkl"], "fixture.mp4"), courseId: "robotics", weekNumber: 1, onProgress: vi.fn() };
    await expect(uploadSourceRecording(input)).rejects.toThrow("Interrupted");
    expect(received["0"]).toBeDefined();
    interrupt = false;
    sent.length = 0;
    await expect(uploadSourceRecording(input)).resolves.toMatchObject({ videoId: id, status: "queued" });
    expect(reservations).toBe(1);
    expect(sent).not.toContain(0);
    expect(Object.keys(received)).toEqual(["0", "1", "2"]);
    expect(peak).toBe(2);
  });
});

describe("Recording poll scheduler", () => {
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
});
