import { afterEach, expect, it, vi } from "vitest";
import { uploadTutorVideo } from "../frontend/src/lib/upload-video-client";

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
