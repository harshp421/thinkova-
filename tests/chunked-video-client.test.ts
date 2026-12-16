import { expect, it, vi } from "vitest";
import { uploadSourceRecording } from "../frontend/src/lib/chunked-video-client";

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
  try {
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
  } finally { vi.unstubAllGlobals(); }
});
