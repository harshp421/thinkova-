import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { dbManager } from "../backend/database/client";
import { createTestSession } from "./fixtures";
import { SESSION_COOKIE_NAME } from "../src/lib/auth-session";
import {
  isValidVideoUrl,
  resolveSafeLocalVideoPath,
  validateVideoUploadInput,
} from "../src/lib/video-storage";
import { POST as uploadVideo } from "../src/app/api/tutor/videos/upload/route";
import { GET as getTutorVideos, POST as postTutorVideo } from "../src/app/api/tutor/videos/route";
import { GET as getLearningVideos } from "../src/app/api/learning/videos/route";
import { GET as streamVideo } from "../src/app/api/learning/videos/stream/[filename]/route";

describe("Tutor Video Upload, Catalog & Student Playback Pipeline", () => {
  let tempUploadDir = "";
  let tutorToken = "";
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
    delete process.env.VIDEO_UPLOAD_DIR;
    if (tempUploadDir) {
      await fs.rm(tempUploadDir, { recursive: true, force: true });
    }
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

  it("3. Uploads MP4 file via /api/tutor/videos/upload and streams Range (206) requests to authenticated learners", async () => {
    const payloadBytes = new TextEncoder().encode("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const formData = new FormData();
    formData.append("courseId", "robotics-starter");
    formData.append("weekNumber", "3");
    formData.append("batchId", "batch_rohan_01");
    formData.append("file", new File([payloadBytes], "week3-sonar.mp4", { type: "video/mp4" }));

    const uploadReq = new NextRequest("http://localhost:3000/api/tutor/videos/upload", {
      method: "POST",
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${tutorToken}` },
      body: formData,
    });
    const uploadRes = await uploadVideo(uploadReq);
    expect(uploadRes.status).toBe(200);

    const uploaded = await uploadRes.json();
    expect(uploaded.success).toBe(true);
    expect(uploaded.storage).toBe("local_disk");
    expect(uploaded.videoUrl).toMatch(/^\/api\/learning\/videos\/stream\/robotics-starter-w3-[a-f0-9]+\.mp4$/);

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
    expect(catalogData.courses.length).toBeGreaterThanOrEqual(8);
    expect(catalogData.weeklyPlan.length).toBeGreaterThanOrEqual(6);

    // Publish video for Week 3
    const publishRes = await postTutorVideo(
      new NextRequest("http://localhost:3000/api/tutor/videos", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${SESSION_COOKIE_NAME}=${tutorToken}`,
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
});
