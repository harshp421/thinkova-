import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Collection, MongoClient } from "mongodb";
import { dbManager, dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { publishRecording } from "../backend/recordings/review";
import { createVideoUpload, videoUploadUrl } from "../backend/lib/video-uploads";
import { createTestSession } from "./fixtures";
import { SESSION_COOKIE_NAME } from "../backend/lib/auth-session";
import {
  isValidVideoUrl,
  resolveSafeLocalVideoPath,
  validateVideoUploadInput,
} from "../backend/lib/video-storage";
import { POST as uploadVideo } from "../backend/app/api/tutor/videos/upload/route";
import { GET as getTutorVideos, POST as postTutorVideo } from "../backend/app/api/tutor/videos/route";
import { GET as getLearningVideos } from "../backend/app/api/learning/videos/route";
import { GET as streamVideo } from "../backend/app/api/learning/videos/stream/[filename]/route";
import { POST as completeUpload, PUT as transferVideo } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { GET as getBlobVideo } from "../backend/app/api/learning/videos/blob/[uploadId]/route";

describe("Admin Video Upload, Catalog & Student Playback Pipeline", () => {
  let tempUploadDir = "";
  let tutorToken = "";
  let adminToken="";
  let parentToken = "";

  beforeEach(async () => {
    dbManager.memory.clearAll();
    tempUploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "thinkova-video-test-"));
    process.env.VIDEO_UPLOAD_DIR = tempUploadDir;
    delete process.env.AZURE_STORAGE_CONNECTION_STRING;
    delete process.env.AZURE_STORAGE_ACCOUNT_NAME;
    delete process.env.AZURE_STORAGE_ACCOUNT_KEY;

    await dbManager.schools.upsertTutor({
      id: "tutor_rohan",
      userId: "tutor_rohan",
      fullName: "Rohan Mehta",
      email: "rohan.tutor@thinkova.ai",
      phone: "9876500001",
      backgroundVerified: true,
      status: "ACTIVE",
      createdAt: new Date(),
    });

    await dbManager.schools.upsertTutor({
      id: "tutor_other",
      fullName: "Other Mentor",
      email: "other.tutor@thinkova.ai",
      phone: "9876500002",
      backgroundVerified: true,
      status: "ACTIVE",
      createdAt: new Date(),
    });

    await dbManager.schools.upsertBatch({
      id: "batch_rohan_01",
      schoolId: "sch_banyan",
      tutorId: "tutor_rohan",
      batchCode: "BATCH-ROHAN-01",
      gradeLevels: [5, 6, 7],
      dayOfWeek: "Saturday",
      startTime: "10:00",
      endTime: "11:30",
      maxCapacity: 25,
      confirmedStudentsCount: 1,
      startDate: new Date(),
      level5Date: new Date(),
      demoDayDate: new Date(),
      status: "RUNNING",
      createdAt: new Date(),
    });

    await dbManager.schools.upsertBatch({
      id: "batch_other_01",
      schoolId: "sch_banyan",
      tutorId: "tutor_other",
      batchCode: "BATCH-OTHER-01",
      gradeLevels: [5, 6, 7],
      dayOfWeek: "Sunday",
      startTime: "10:00",
      endTime: "11:30",
      maxCapacity: 25,
      confirmedStudentsCount: 1,
      startDate: new Date(),
      level5Date: new Date(),
      demoDayDate: new Date(),
      status: "RUNNING",
      createdAt: new Date(),
    });

    await dbRouter.upsert("courses", { id: "robotics-starter", title: "Robotics Starter", status: "ACTIVE" }, "schools");
    await dbRouter.upsert("batch_course_assignments", { id: "recording-assignment", batchId: "batch_rohan_01",
      courseId: "robotics-starter", status: "ACTIVE" }, "schools");

    await dbManager.commerce.upsertUser({
      id: "usr_parent_vid_1",
      email: "parent.vid@example.com",
      username: "parent_vid",
      fullName: "Priya Nair",
      role: "PARENT",
      isPhoneVerified: true,
      isEmailVerified: true,
      consentTimestamp: new Date(),
      createdAt: new Date(),
    });

    await dbManager.commerce.upsertStudent({
      id: "stu_vid_1",
      parentUserId: "usr_parent_vid_1",
      fullName: "Riya Nair",
      schoolUid: "BANYAN-01",
      currentGrade: 6,
      createdAt: new Date(),
    });

    await dbManager.commerce.upsertEnrollment({
      id: "enr_vid_1",
      studentId: "stu_vid_1",
      cohortBatchId: "batch_rohan_01",
      courseId: "robotics-starter",
      schoolUid: "BANYAN-01",
      paymentPlan: "FULL",
      status: "ENROLLED",
      currentLevel: 1,
      enrolledAt: new Date(),
      installment2Paid: true,
    });

    await dbManager.commerce.upsertCourseProgress({
      id: "prog_vid_1",
      studentId: "stu_vid_1",
      enrollmentId: "enr_vid_1",
      courseId: "robotics-starter",
      courseTitle: "Robotics Starter: Build a Rover",
      totalWeeks: 6,
      currentWeek: 1,
      completionPercentage: 0,
      completedMinutes: 0,
      lengthLeftMinutes: 540,
      totalEstimatedMinutes: 540,
      milestones: [
        { weekNumber: 1, id: "m1", title: "Week 1", summary: "Chassis & safety", completed: false },
        { weekNumber: 3, id: "m3", title: "Week 3", summary: "Sonar & sensors", completed: false },
      ],
      lastActiveAt: new Date(),
      updatedAt: new Date(),
    });

    adminToken=await createTestSession({role:"SUPER_ADMIN",userId:"host",username:"host",fullName:"Host",email:"host@example.test"});
    tutorToken = await createTestSession({
      userId: "tutor_rohan",
      email: "rohan.tutor@thinkova.ai",
      username: "rohan",
      fullName: "Rohan Mehta",
      role: "TUTOR",
    });

    parentToken = await createTestSession({
      userId: "usr_parent_vid_1",
      email: "parent.vid@example.com",
      username: "parent_vid",
      fullName: "Priya Nair",
      role: "PARENT",
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete process.env.VIDEO_UPLOAD_DIR;
    delete process.env.VIDEO_REVIEW_DIR;
    if (tempUploadDir) {
      await fs.rm(tempUploadDir, { recursive: true, force: true });
    }
  });

  function configureAzure() {
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", "thinkovavideos");
    vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", Buffer.from("test-storage-key").toString("base64"));
    vi.stubEnv("AZURE_STORAGE_CONTAINER_NAME", "thinkova-videos");
    vi.stubEnv("AZURE_STORAGE_PUBLIC", "false");
  }

  function uploadRequest(overrides: Record<string, unknown> = {}) {
    return new NextRequest("http://localhost:3000/api/tutor/videos/upload", {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: "robotics-starter", weekNumber: 3, batchId: "batch_rohan_01", fileName: "lesson.mp4", contentType: "video/mp4", sizeBytes: 1024, ...overrides }),
    });
  }

  async function legacyTicket(sizeBytes: number, local: boolean) {
    const { upload, uploadUrl } = await createVideoUpload({ ownerUserId: "tutor_rohan", courseId: "robotics-starter",
      batchId: "batch_rohan_01", weekNumber: 3, originalFileName: "lesson.mp4", contentType: "video/mp4",
      sizeBytes, ext: ".mp4" }, local);
    return { uploadId: upload.id, videoId: upload.id, uploadUrl: "/api/tutor/videos/upload/" + upload.id,
      directUrl: uploadUrl, videoUrl: videoUploadUrl(upload.id) };
  }

  it("issues only a backend staging URL for new recordings", async () => {
    configureAzure();
    const ticket = await (await uploadVideo(uploadRequest())).json();
    expect(ticket.uploadUrl).toBe("/api/tutor/videos/upload/" + ticket.videoId);
    expect(ticket.videoUrl).toBeUndefined();
    expect(await dbManager.schools.getVideoUpload(ticket.videoId)).toMatchObject({reviewRequired:true,status:"UPLOADING"});
  });

  it.each(["azure_blob", "local_disk"])("allocates an ID before streaming bytes through the backend to %s", async storage => {
    if (storage === "azure_blob") configureAzure();
    const ticket = await legacyTicket(1024, storage === "local_disk");
    const id = ticket.videoId;
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(ticket.uploadUrl).toBe("/api/tutor/videos/upload/" + id);
    expect(ticket.uploadUrl).not.toContain("sig=");
    const pending = await dbManager.schools.getVideoUpload(id);
    expect(pending).toMatchObject({ status: "UPLOADING", storage });
    expect(pending?.blobName).toContain(id);
    const methods: string[] = [];
    const bytes = new Uint8Array(1024).fill(12);
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      methods.push(init.method!);
      if (init.method === "PUT") {
        const chunks = [];
        for await (const value of init.body as unknown as AsyncIterable<Uint8Array>) chunks.push(value);
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));
      }
      return new Response(null, { headers: { "Content-Length": "1024", "Content-Type": "video/mp4", ETag: '"verified"' } });
    });
    const context = { params: Promise.resolve({ uploadId: id }) };
    const transfer = (size: number) => transferVideo(new NextRequest("http://localhost:3000" + ticket.uploadUrl, {
      method: "PUT", headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}`, "Content-Type": "video/mp4" },
      body: bytes.slice(0, size),
    }), context);
    if (storage === "local_disk") {
      expect((await transfer(12)).status).toBe(409);
      expect(await fs.readdir(tempUploadDir)).toHaveLength(0);
    }
    expect(await (await transfer(1024)).json()).toMatchObject({ videoId: id, status: "READY", storage });
    expect((await transfer(1024)).status).toBe(200);
    expect(methods).toEqual(storage === "azure_blob" ? ["PUT", "HEAD"] : []);
    if (storage === "local_disk") expect(await fs.readFile(path.join(tempUploadDir, pending!.blobName))).toEqual(Buffer.from(bytes));
  });

  it("streams two concurrent 12 MiB uploads to disk using 64 KiB chunks", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(37);
    const sizeBytes = 12 * 1024 * 1024;
    const ids = await Promise.all([1, 2].map(async () => {
      const ticket = await legacyTicket(sizeBytes, true);
      let remaining = sizeBytes;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (remaining === 0) return controller.close();
          controller.enqueue(chunk);
          remaining -= chunk.byteLength;
        },
      });
      const res = await transferVideo(new NextRequest("http://localhost:3000" + ticket.uploadUrl, {
        method: "PUT", duplex: "half", headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}`, "Content-Type": "video/mp4" }, body,
      }), { params: Promise.resolve({ uploadId: ticket.videoId }) });
      expect(res.status).toBe(200);
      expect((await res.json()).videoId).toBe(ticket.videoId);
      expect((await fs.stat(path.join(tempUploadDir, ticket.videoId + ".mp4"))).size).toBe(sizeBytes);
      return ticket.videoId;
    }));
    expect(new Set(ids).size).toBe(2);
  });

  it("5. Verifies direct Azure upload before publishing and gives enrolled parents short-lived playback", async () => {
    configureAzure();
    const ticket = await legacyTicket(1024, false);
    const sas = new URL(ticket.directUrl!);
    expect(sas.hostname).toBe("thinkovavideos.blob.core.windows.net");
    expect(sas.searchParams.get("sp")).toBe("c");
    expect(sas.searchParams.get("spr")).toBe("https");
    const expiresAt = Date.parse(sas.searchParams.get("se")!);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(30 * 60 * 1000);
    expect(ticket.videoUrl).not.toContain("sig=");

    const publish = () => postTutorVideo(new NextRequest("http://localhost:3000/api/tutor/videos", {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ courseId: "robotics-starter", batchId: "batch_rohan_01", weekNumber: 3, videoUrl: ticket.videoUrl }),
    }));
    expect((await publish()).status).toBe(409);
    const completionRequest = new NextRequest(`http://localhost:3000/api/tutor/videos/upload/${ticket.uploadId}`, {
      method: "POST", headers: { Cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
    });
    const context = { params: Promise.resolve({ uploadId: ticket.uploadId }) };
    const azure = vi.fn().mockResolvedValue(new Response(null, { headers: {
      "Content-Length": "512", "Content-Type": "video/mp4", ETag: '"blob-1"',
    } }));
    vi.stubGlobal("fetch", azure);
    expect((await completeUpload(completionRequest, context)).status).toBe(409);
    expect((await dbManager.schools.getVideoUpload(ticket.uploadId))?.status).toBe("UPLOADING");
    azure.mockResolvedValue(new Response(null, { headers: {
      "Content-Length": "1024", "Content-Type": "video/mp4", ETag: '"blob-1"',
    } }));
    expect((await completeUpload(completionRequest, context)).status).toBe(200);
    expect(azure.mock.calls[1]?.[1]?.method).toBe("HEAD");
    // Completion retries reuse the durable READY record.
    expect((await completeUpload(completionRequest, context)).status).toBe(200);
    expect(azure).toHaveBeenCalledTimes(2);
    const parentRequest = new NextRequest(`http://localhost:3000${ticket.videoUrl}`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
    });
    expect((await getBlobVideo(parentRequest, context)).status).toBe(404);
    expect((await publish()).status).toBe(200);
    const record = await dbManager.schools.getVideoUpload(ticket.uploadId);
    expect(record).toBeTruthy();
    const metadata = { durationSeconds: 12.5, width: 1280, height: 720, hasAudio: true, chapters: [] };
    await dbManager.schools.upsertVideoUpload({ ...record!, metadata });
    const lesson = await getLearningVideos(new NextRequest(
      "http://localhost:3000/api/learning/videos?studentId=stu_vid_1&courseId=robotics-starter&weekNumber=3",
      { headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` } },
    ));
    expect(await lesson.json()).toMatchObject({ video: { videoUrl: ticket.videoUrl, metadata } });
    const playback = await getBlobVideo(parentRequest, context);
    expect(playback.status).toBe(307);
    expect(playback.headers.get("cache-control")).toBe("private, no-store");
    const readUrl = new URL(playback.headers.get("location")!);
    expect(readUrl.searchParams.get("sp")).toBe("r");
    expect(Date.parse(readUrl.searchParams.get("se")!) - Date.now()).toBeLessThanOrEqual(2 * 60 * 60 * 1000);
    expect((await dbManager.schools.getCourseById("robotics-starter"))?.weeklyPlan?.find(w => w.week === 3)?.videoUrl).not.toBe(ticket.videoUrl);
  });

  it("6. Rejects unavailable storage, invalid metadata, unknown batches and other tutors' upload completion", async () => {
    expect((await uploadVideo(uploadRequest())).status).toBe(503);
    configureAzure();
    expect((await uploadVideo(uploadRequest({ batchId: null }))).status).toBe(400);
    expect((await uploadVideo(uploadRequest({ batchId: undefined }))).status).toBe(200);
    expect((await uploadVideo(uploadRequest({ batchId: "missing" }))).status).toBe(404);
    expect((await uploadVideo(uploadRequest({ batchId: "batch_other_01" }))).status).toBe(403);
    expect((await uploadVideo(uploadRequest({ courseId: "missing-course" }))).status).toBe(404);
    expect((await uploadVideo(uploadRequest({ sizeBytes: 501 * 1024 * 1024 }))).status).toBe(400);
    const large = { transfer: "chunks", sourceIdentity: "a".repeat(64), sizeBytes: 1024 ** 3 };
    const reserved = await uploadVideo(uploadRequest(large));
    expect(reserved.status).toBe(200);
    const largeTicket = await reserved.json();
    expect(large.sizeBytes / largeTicket.chunkSize).toBe(128);
    expect((await uploadVideo(uploadRequest({ ...large, sizeBytes: large.sizeBytes + 1 }))).status).toBe(400);
    expect((await uploadVideo(uploadRequest({ fileName: "bad.exe" }))).status).toBe(400);
    const ticket = await (await uploadVideo(uploadRequest())).json();
    const otherToken = await createTestSession({ userId: "tutor_other", email: "other.tutor@thinkova.ai", username: "other", fullName: "Other Mentor", role: "TUTOR" });
    const completionRequest = new NextRequest(`http://localhost:3000/api/tutor/videos/upload/${ticket.uploadId}`, {
      method: "POST", headers: { Cookie: `${SESSION_COOKIE_NAME}=${otherToken}` },
    });
    expect((await completeUpload(completionRequest, { params: Promise.resolve({ uploadId: ticket.uploadId }) })).status).toBe(403);
    expect(await dbManager.schools.getCourseVideoByWeek("robotics-starter", 3, "batch_other_01")).toBeNull();
  });

  it("1. Validates uploaded file metadata, video URLs, and rejects path traversal", () => {
    expect(validateVideoUploadInput({ fileName: "lab1.mp4", mimeType: "video/mp4", sizeBytes: 1024 }).ok).toBe(true);
    expect(validateVideoUploadInput({ fileName: "malware.exe", mimeType: "application/x-msdownload", sizeBytes: 1024 }).ok).toBe(false);
    expect(isValidVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(true);
    expect(isValidVideoUrl("/api/learning/videos/stream/robotics-starter-w1-abc123.mp4")).toBe(true);
    expect(isValidVideoUrl("javascript:alert(1)")).toBe(false);
    expect(resolveSafeLocalVideoPath("../secret.mp4")).toBeNull();
    expect(resolveSafeLocalVideoPath("valid-lesson-w1.mp4")).not.toBeNull();
  });

  it("2. Rejects unauthenticated, non-tutor, and unauthorized-batch video file uploads", async () => {
    const formData = new FormData();
    formData.append("courseId", "robotics-starter");
    formData.append("weekNumber", "1");
    formData.append("file", new File([new Uint8Array([0, 1, 2, 3])], "lab.mp4", { type: "video/mp4" }));

    const unauthReq = new NextRequest("http://localhost:3000/api/tutor/videos/upload", {
      method: "POST",
      body: formData,
    });
    expect((await uploadVideo(unauthReq)).status).toBe(401);

    const parentReq = new NextRequest("http://localhost:3000/api/tutor/videos/upload", {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      body: formData,
    });
    expect((await uploadVideo(parentReq)).status).toBe(403);

    const wrongBatchForm = new FormData();
    wrongBatchForm.append("courseId", "robotics-starter");
    wrongBatchForm.append("weekNumber", "1");
    wrongBatchForm.append("batchId", "batch_other_01");
    wrongBatchForm.append("file", new File([new Uint8Array([0, 1, 2, 3])], "lab.mp4", { type: "video/mp4" }));

    const wrongBatchReq = new NextRequest("http://localhost:3000/api/tutor/videos/upload", {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${tutorToken}` },
      body: wrongBatchForm,
    });
    expect((await uploadVideo(wrongBatchReq)).status).toBe(403);
  });

  it("Streams existing disk recordings with Range (206) requests to authenticated learners", async () => {
    const payloadBytes = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const filename = "robotics-starter-w3-abc123.mp4";
    await fs.writeFile(path.join(tempUploadDir, filename), payloadBytes);
    const uploaded = { filename, videoUrl: "/api/learning/videos/stream/" + filename };

    // Unauthenticated stream request must fail with 401
    const unauthStream = await streamVideo(
      new NextRequest(`http://localhost:3000${uploaded.videoUrl}`),
      { params: Promise.resolve({ filename: uploaded.filename }) }
    );
    expect(unauthStream.status).toBe(401);

    // Authenticated parent partial range stream returns 206 Partial Content
    const rangeRes = await streamVideo(
      new NextRequest(`http://localhost:3000${uploaded.videoUrl}`, {
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${parentToken}`,
          Range: "bytes=0-9",
        },
      }),
      { params: Promise.resolve({ filename: uploaded.filename }) }
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("Content-Range")).toBe(`bytes 0-9/${payloadBytes.length}`);
    expect(await rangeRes.text()).toBe("0123456789");
  });

  it("4. Returns dynamic course catalog from GET /api/tutor/videos and syncs published videos to enrolled students", async () => {
    const catalogRes = await getTutorVideos(
      new NextRequest("http://localhost:3000/api/tutor/videos?courseId=robotics-starter", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${tutorToken}` },
      })
    );
    expect(catalogRes.status).toBe(200);
    const catalogData = await catalogRes.json();
    expect(catalogData.courses.map((course: { id: string }) => course.id)).toEqual(["robotics-starter"]);
    expect(catalogData.weeklyPlan).toEqual([]); // No curriculum was seeded.

    // Publish video for Week 3
    const publishRes = await postTutorVideo(
      new NextRequest("http://localhost:3000/api/tutor/videos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE_NAME}=${adminToken}`,
        },
        body: JSON.stringify({
          courseId: "robotics-starter",
          batchId: "batch_rohan_01",
          weekNumber: 3,
          title: "Week 3: Ultrasonic Sonar Calibration",
          videoUrl: "/api/learning/videos/stream/robotics-starter-w3-test123.mp4",
          duration: "22 min",
          notes: "Double check trig/echo pins before powering the 9V rail.",
        }),
      })
    );
    expect(publishRes.status).toBe(200);

    // Student portal fetches Week 3 video dynamically
    const studentVideoRes = await getLearningVideos(
      new NextRequest("http://localhost:3000/api/learning/videos?studentId=stu_vid_1&weekNumber=3", {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${parentToken}` },
      })
    );
    expect(studentVideoRes.status).toBe(200);
    const studentVideoData = await studentVideoRes.json();
    expect(studentVideoData.hasUploadedVideo).toBe(true);
    expect(studentVideoData.video.videoUrl).toBe("/api/learning/videos/stream/robotics-starter-w3-test123.mp4");
    expect(studentVideoData.video.notes).toContain("trig/echo");

    // Verify course_progress milestone synced
    const syncedProgress = await dbManager.commerce.getCourseProgressByStudent("stu_vid_1", "robotics-starter");
    const week3Milestone = syncedProgress?.milestones.find((m) => m.weekNumber === 3);
    expect(week3Milestone?.videoUrl).toBe("/api/learning/videos/stream/robotics-starter-w3-test123.mp4");
  });

  it("sets _id on course_videos via $setOnInsert during publishRecording and omits undefined batchId", async () => {
    configureAzure();
    vi.stubEnv("VIDEO_REVIEW_DIR", tempUploadDir);
    vi.stubGlobal("fetch", async () => new Response(null, {
      headers: { "Content-Length": "1024", "Content-Type": "video/mp4", ETag: '"etag-1"' },
    }));

    const mongo = new MongoDatabaseDriver("mongodb://localhost/publish_test");
    const fakeSession = {
      withTransaction: async <T>(fn: () => Promise<T>) => fn(),
      endSession: async () => {},
    };
    vi.spyOn(MongoClient.prototype, "connect").mockImplementation(async function (this: MongoClient) {
      return this;
    });
    vi.spyOn(MongoClient.prototype, "startSession").mockReturnValue(fakeSession as never);

    const courseVideoWrites: Array<{ filter: Record<string, unknown>; update: Record<string, unknown> }> = [];
    vi.spyOn(Collection.prototype, "updateOne").mockImplementation((async function (
      this: Collection,
      filter: Record<string, unknown>,
      update: Record<string, unknown>
    ) {
      if (this.collectionName === "course_videos") {
        courseVideoWrites.push({ filter, update });
      }
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1, upsertedCount: 0, upsertedId: null };
    }) as never);

    const originalGetDriver = dbRouter.getDriverForDomain.bind(dbRouter);
    vi.spyOn(dbRouter, "getDriverForDomain").mockImplementation((domain = "default") =>
      domain === "schools" ? mongo : originalGetDriver(domain)
    );

    try {
      const batchUploadId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await publishRecording({
        id: batchUploadId,
        reviewRequired: true,
        ownerUserId: "tutor_rohan",
        courseId: "robotics-starter",
        batchId: "batch_rohan_01",
        weekNumber: 1,
        storage: "azure_blob",
        blobName: `robotics-starter/week-1/${batchUploadId}.mp4`,
        storageAccount: "thinkovavideos",
        containerName: "thinkova-videos",
        originalFileName: "batch-lesson.mp4",
        contentType: "video/mp4",
        sizeBytes: 1024,
        storedSizeBytes: 1024,
        status: "STAGED",
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      }, AbortSignal.timeout(5000));

      const courseWideUploadId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      await publishRecording({
        id: courseWideUploadId,
        reviewRequired: true,
        ownerUserId: "tutor_rohan",
        courseId: "robotics-starter",
        weekNumber: 2,
        storage: "azure_blob",
        blobName: `robotics-starter/week-2/${courseWideUploadId}.mp4`,
        storageAccount: "thinkovavideos",
        containerName: "thinkova-videos",
        originalFileName: "course-lesson.mp4",
        contentType: "video/mp4",
        sizeBytes: 1024,
        storedSizeBytes: 1024,
        status: "STAGED",
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      }, AbortSignal.timeout(5000));

      expect(courseVideoWrites).toHaveLength(2);
      expect(courseVideoWrites[0]!.filter).toEqual({ id: "vid_robotics-starter_batch_rohan_01_w1" });
      expect(courseVideoWrites[0]!.update).toMatchObject({
        $set: {
          id: "vid_robotics-starter_batch_rohan_01_w1",
          courseId: "robotics-starter",
          batchId: "batch_rohan_01",
          weekNumber: 1,
        },
        $setOnInsert: {
          _id: "vid_robotics-starter_batch_rohan_01_w1",
          createdAt: expect.any(Date),
        },
      });
      expect(courseVideoWrites[0]!.update.$set).not.toHaveProperty("_id");

      expect(courseVideoWrites[1]!.filter).toEqual({ id: "vid_robotics-starter_w2" });
      expect(courseVideoWrites[1]!.update.$setOnInsert).toEqual({
        _id: "vid_robotics-starter_w2",
        createdAt: expect.any(Date),
      });
      expect(courseVideoWrites[1]!.update.$set).not.toHaveProperty("_id");
      expect(courseVideoWrites[1]!.update.$set).not.toHaveProperty("batchId");
    } finally {
      await mongo.disconnect();
      vi.restoreAllMocks();
    }
  });
});
