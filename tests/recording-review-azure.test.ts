import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GET as playback } from "../backend/app/api/learning/videos/blob/[uploadId]/route";
import { GET as studentVideos } from "../backend/app/api/learning/videos/route";
import { GET as tutorVideos } from "../backend/app/api/tutor/videos/route";
import { GET as tutorRecordings } from "../backend/app/api/tutor/recordings/route";
import { GET as studentClasses } from "../backend/app/api/learning/class-sessions/route";
import { POST as reserve } from "../backend/app/api/tutor/videos/upload/route";
import { GET as preview, POST as resume, PUT as transfer } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbManager, dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { requireAzureVideoStorage } from "../backend/lib/video-uploads";
import { generateBlobSas, getAzureVideoProperties } from "../backend/lib/video-storage";
import { GET as listPublished, POST as unpublish } from "../backend/app/api/admin/recordings/route";
import { createTestSession } from "./fixtures";
import { sourceDigest } from "../backend/recordings/source-chunks";
import { cleanExpiredRecordingStaging } from "../backend/recordings/staging-cleanup";
import { GET as readAssessment, POST as writeAssessment } from "../backend/app/api/tutor/assessments/route";
import { mkdir, stat } from "node:fs/promises";
import { runNextRecording } from "../backend/recordings/source-worker";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { recordingChecklist } from "../shared/lib/recording-review";
import { tutorDashboardDb } from "../backend/database/tutor-dashboard";
import { DELETE as deleteRecordingRoute } from "../backend/app/api/azure/recording/route";

it.skipIf(process.env.THINKOVA_TEST_AZURE_REVIEW !== "1")("publishes a tutor recording directly and plays the private Azure MP4", async () => {
  const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI || "";
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri)) throw new Error("Disposable replica set required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_review_test"));
  dbRouter.registerDriver("review-test", driver);
  dbRouter.setDomainRoute("schools", "review-test");
  const commerce = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_review_commerce_test"));
  dbRouter.registerDriver("review-commerce-test", commerce);
  dbRouter.setDomainRoute("commerce", "review-commerce-test");
  const env = parseEnv(await readFile("backend/.env", "utf8"));
  for (const [k,v] of Object.entries(env)) if ((k.startsWith("AZURE_STORAGE_") || ["FFMPEG_PATH", "FFPROBE_PATH"].includes(k)) && v) vi.stubEnv(k,v);
  const temp = await mkdtemp(path.join(tmpdir(), "review-"));
  vi.stubEnv("VIDEO_REVIEW_DIR",temp);
  const config = requireAzureVideoStorage();
  async function deleteFixture(blobName: string) {
    const sas = generateBlobSas(config, blobName, "d");
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(sas, { method: "DELETE" });
        expect([202, 404]).toContain(response.status);
        return;
      } catch (error) {
        if (!(error instanceof TypeError) || attempt >= 3) throw error;
        await delay(attempt * 500);
      }
    }
  }
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const run = promisify(execFile);
  const source = path.join(temp, "source.mp4");
  await run(ffmpeg, ["-loglevel","error","-f","lavfi","-i","testsrc2=size=320x180:rate=24","-f","lavfi","-i","sine=frequency=440","-t","2","-c:v","libx264","-crf","0","-c:a","aac",source]);
  const bytes = new Uint8Array(await readFile(source));
  const owner = await createTestSession({role:"TUTOR", userId:"fixture", username:"fixture", fullName:"Fixture",email:"fixture@example.test"});
  await driver.withDatabase(async db => {
    await db.collection("tutors").insertOne({ id: "fixture-tutor", userId: "fixture", fullName: "Fixture Tutor",
      email: "fixture@example.test", status: "ACTIVE" });
    await db.collection("batches").insertOne({ id: "fixture-batch", tutorId: "fixture-tutor", status: "RUNNING" });
    await db.collection("courses").insertMany([
      { id: "robotics-starter", title: "Robotics Starter", status: "ACTIVE" },
      { id: "ai-study-helper", title: "AI Study Helper", status: "ACTIVE" },
    ]);
    await db.collection("batch_course_assignments").insertOne({ batchId: "fixture-batch", courseId: "robotics-starter", status: "ACTIVE" });
  });
  const host = await createTestSession({role:"SUPER_ADMIN",userId:"host",username:"host",fullName:"Host",email:"host@example.test"});
  const headers = { authorization:"Bearer "+host };
  const unassigned = await reserve(new NextRequest("http://localhost/api/tutor/videos/upload", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ courseId: "ai-study-helper", batchId: "fixture-batch", weekNumber: 1, fileName: "fixture.mp4", contentType: "video/mp4", sizeBytes: bytes.length }),
  }));
  expect(unassigned.status).toBe(403);
  async function learner(userId: string, cohortBatchId: string, courseId: string) {
    const token = await createTestSession({ role: "PARENT", userId, username: userId, fullName: userId, email: userId + "@example.test" });
    const studentId = "stu-" + userId;
    await dbManager.commerce.upsertStudent({ id: studentId, parentUserId: userId, fullName: userId,
      schoolUid: "fixture-school", currentGrade: 6, createdAt: new Date() });
    await dbManager.commerce.upsertEnrollment({ id: "enr-" + userId, studentId, schoolUid: "fixture-school",
      cohortBatchId, courseId, status: "ENROLLED", paymentPlan: "FULL", currentLevel: 1, enrolledAt: new Date() });
    return { studentId, headers: { authorization: "Bearer " + token } };
  }
  const eligible = await learner("fixture-parent", "fixture-batch", "robotics-starter");
  const peer = await learner("peer-parent", "fixture-batch", "robotics-starter");
  const otherBatch = await learner("batch-parent", "other-batch", "robotics-starter");
  const otherCourse = await learner("course-parent", "fixture-batch", "ai-study-helper");
  const teacherEvaluation = await writeAssessment(new NextRequest("http://localhost/api/tutor/assessments", {
    method: "POST", headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ studentId: eligible.studentId, cohortBatchId: "fixture-batch", courseId: "robotics-starter",
      attendance: "PRESENT", tutorScore: 4, tutorFeedback: "Individual feedback" }),
  }));
  expect(teacherEvaluation.status).toBe(200);
  const evaluation = (await teacherEvaluation.json()).assessment;
  expect(await dbManager.commerce.getAssessmentsByStudentId(peer.studentId)).toEqual([]);
  const scoped = await readAssessment(new NextRequest("http://localhost/api/tutor/assessments?batchId=fixture-batch&studentId=" +
    peer.studentId, { headers }));
  expect(await scoped.json()).toMatchObject({ assessments: [] });
  const report = (await dbManager.commerce.getUnsentAssessments()).find(row => row.assessment.id === evaluation.id);
  expect(report).toMatchObject({ assessment: { courseId: "robotics-starter" }, user: { id: "fixture-parent" } });

  const expired = "11111111-1111-4111-8111-111111111111";
  const active = "22222222-2222-4222-8222-222222222222";
  for (const id of [expired, active]) {
    await mkdir(path.join(temp, id + ".source"));
    await writeFile(path.join(temp, id + ".source", "0"), "fixture");
  }
  await driver.withDatabase(db => db.collection("video_uploads").insertMany([
    { id: expired, reviewRequired: true, status: "UPLOADING", expiresAt: new Date(0) },
    { id: active, reviewRequired: true, status: "UPLOADING", expiresAt: new Date(0),
      job: { state: "running", leaseUntil: new Date(Date.now() + 60_000) } },
  ]));
  await cleanExpiredRecordingStaging();
  await expect(stat(path.join(temp, expired + ".source"))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await stat(path.join(temp, active + ".source"))).isDirectory()).toBe(true);
  const reserved = await reserve(new NextRequest("http://localhost/api/tutor/videos/upload",{method:"POST",
    headers:{...headers,"content-type":"application/json"},body:JSON.stringify({courseId:"robotics-starter",batchId:"fixture-batch",weekNumber:1,
      fileName:"fixture.mp4",title:"Fixture recording",description:"Synthetic recording",contentType:"video/mp4",sizeBytes:bytes.length,transfer:"backend"})}));
  expect(reserved.status).toBe(200);
  const ticket = await reserved.json();
  const context = {params:Promise.resolve({uploadId:ticket.videoId})};
  const upload = await driver.withDatabase(db=>db.collection("video_uploads").findOne({id:ticket.videoId}));
  if (!upload) throw new Error("Missing upload record");
  try {
    expect(await getAzureVideoProperties(config, upload.blobName)).toBeNull();
    const send = () => transfer(new NextRequest("http://localhost"+ticket.uploadUrl,{
      method:"PUT",headers:{...headers,"content-type":"video/mp4"},body:bytes,
    }),context);
    expect(await (await send()).json()).toMatchObject({status:"READY",videoId:ticket.videoId});
    const stored = await driver.withDatabase(db => db.collection("video_uploads").findOne({ id: ticket.videoId }));
    expect(stored?.videoUrl).toBe("/api/learning/videos/blob/" + ticket.videoId);
    expect(stored?.blobUrl).toMatch(/^https:\/\/.+\.mp4$/);
    expect(stored?.uploadedAt).toBeInstanceOf(Date);
    expect(stored?.title).toBe("Fixture recording");
    expect(stored?.metadata).toMatchObject({ width: 320, height: 180, hasAudio: true, chapters: [] });
    expect(stored?.metadata.durationSeconds).toBeCloseTo(2, 1);
    expect(await (await send()).json()).toMatchObject({status:"READY",videoId:ticket.videoId});
    const myPreview = await preview(new NextRequest("http://localhost"+ticket.uploadUrl,{headers}),context);
    expect(myPreview.status).toBe(307);
    expect(myPreview.headers.get("location")).toBe("/api/learning/videos/blob/"+ticket.videoId);
    expect((await preview(new NextRequest("http://localhost"+ticket.uploadUrl),context)).status).toBe(401);
    const other = await createTestSession({role:"TUTOR",userId:"other",username:"other",fullName:"Other",email:"other@example.test"});
    expect((await preview(new NextRequest("http://localhost"+ticket.uploadUrl,{headers:{authorization:"Bearer "+other}}),context)).status).toBe(403);
    const catalog = await driver.withDatabase(db=>db.collection("course_videos").findOne({courseId:"robotics-starter",weekNumber:1}));
    expect(catalog?.videoUrl).toBe("/api/learning/videos/blob/"+ticket.videoId);
    const admin = await createTestSession({role:"SUPER_ADMIN",userId:"admin",username:"admin",fullName:"Admin",email:"admin@example.test"});
    const adminList = await listPublished(new NextRequest("http://localhost/api/admin/recordings",{headers:{authorization:"Bearer "+admin}}));
    expect(await adminList.json()).toMatchObject({recordings:[{id:ticket.videoId}], notifications:[
      { id: ticket.videoId, tutorId: "fixture-tutor", tutorName: "Fixture Tutor", courseTitle: "Robotics Starter",
        videoUrl: "/api/learning/videos/blob/" + ticket.videoId, metadata: { width: 320, hasAudio: true } },
    ]});
    const tutorHeaders={authorization:"Bearer "+owner};
    expect((await listPublished(new NextRequest("http://localhost/api/admin/recordings", { headers:tutorHeaders }))).status).toBe(403);
    const tutorLibrary = await tutorVideos(new NextRequest("http://localhost/api/tutor/videos?courseId=robotics-starter", { headers:tutorHeaders }));
    expect(await tutorLibrary.json()).toMatchObject({ courses: [{ id: "robotics-starter" }],
      recordings: [{ _id: ticket.videoId, tutorId: "fixture-tutor" }] });
    const library = await tutorRecordings(new NextRequest("http://localhost/api/tutor/recordings", { headers: tutorHeaders }));
    expect(await library.json()).toMatchObject({ recordings: [{ id: ticket.videoId, title: "Fixture recording", videoUrl: stored?.videoUrl }] });
    const learnerLibrary = await studentClasses(new NextRequest("http://localhost/api/learning/class-sessions?recordings=1&studentId=" + eligible.studentId, { headers: eligible.headers }));
    expect(await learnerLibrary.json()).toMatchObject({ replays: [{ _id: ticket.videoId, videoUrl: stored?.videoUrl }] });
    const unrelatedLibrary = await studentClasses(new NextRequest("http://localhost/api/learning/class-sessions?recordings=1&studentId=" + otherBatch.studentId, { headers: otherBatch.headers }));
    expect(await unrelatedLibrary.json()).toMatchObject({ replays: [] });
    const endpoint = new NextRequest("http://localhost/api/learning/videos/blob/"+ticket.videoId,{headers});
    const redirect = await playback(endpoint,context);
    expect(redirect.status).toBe(307);
    const sas = new URL(redirect.headers.get("location")!);
    expect(sas.protocol).toBe("https:");
    expect(sas.searchParams.get("sp")).toBe("r");
    expect(sas.pathname).toContain("/thinkova-videos/robotics-starter/week-1/");
    expect(sas.pathname.endsWith("/"+ticket.videoId+".mp4")).toBe(true);
    const res = await fetch(sas);
    expect(res.status).toBe(200);
    const downloaded = Buffer.from(await res.arrayBuffer());
    const range = await fetch(sas, { headers: { Range: "bytes=0-31" } });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(downloaded.subarray(0, 32));
    expect(downloaded.length).toBeLessThan(bytes.length);
    const replay = path.join(temp,"replay.mp4");
    await writeFile(replay,downloaded);
    const {stdout} = await run(ffmpeg,["-loglevel","error","-xerror","-i",replay,"-map","0:v:0","-f","framemd5","-"]);
    const frames = stdout.split("\n").filter(line=>/^0,/.test(line)).length;
    expect(frames).toBe(48);
    await run(ffmpeg,["-loglevel","error","-xerror","-i",replay,"-map","0:a:0","-f","null","-"]);
    console.log({videoId:ticket.videoId, inputBytes:bytes.length, storedBytes:downloaded.length,decodedFrames:frames});
    // A high-bitrate, fast-start MP4 must skip both segment and adaptive re-encoding.
    const optimizedFile = path.join(temp, "high-bitrate.mp4");
    await run(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440", "-t", "2", "-c:v", "libx264", "-threads", "2",
      "-preset", "ultrafast", "-profile:v", "high", "-b:v", "8M", "-minrate", "8M", "-maxrate", "8M", "-bufsize", "8M",
      "-x264-params", "nal-hrd=cbr", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", optimizedFile]);
    const optimized = new Uint8Array(await readFile(optimizedFile));
    expect(optimized.length * 8 / 2).toBeGreaterThan(4_000_000);
    expect(optimized.length).toBeLessThan(8 * 1024 ** 2);
    const adminClassId = randomUUID();
    await driver.withDatabase(db => tutorDashboardDb(db).collection("class_sessions").insertOne({
      id: adminClassId, batchId: "fixture-batch", courseId: "robotics-starter", tutorId: "fixture-tutor", weekNumber: 7,
      title: "Admin recording", status: "COMPLETED", startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(),
    }));
    const optimizedTicket = await (await reserve(new NextRequest("http://localhost/api/tutor/videos/upload", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ classId: adminClassId, approvalRequired: true, courseId: "robotics-starter", batchId: "fixture-batch", weekNumber: 7,
        fileName: "optimized.mp4", contentType: "video/mp4", sizeBytes: optimized.length, transfer: "chunks", sourceIdentity: sourceDigest(optimized) }),
    }))).json();
    const optimizedContext = { params: Promise.resolve({ uploadId: optimizedTicket.videoId }) };
    const optimizedUrl = "http://localhost" + optimizedTicket.uploadUrl;
    const optimizedRow = () => driver.withDatabase(db => db.collection("video_uploads").findOne({ id: optimizedTicket.videoId }));
    const previousAdaptiveLimit = process.env.RECORDING_ADAPTIVE_MAX_SECONDS;
    vi.stubEnv("RECORDING_ADAPTIVE_MAX_SECONDS", "1200");
    try {
      expect((await transfer(new NextRequest(optimizedUrl + "?chunk=0", { method: "PUT",
        headers: { ...headers, "x-chunk-sha256": sourceDigest(optimized) }, body: optimized }), optimizedContext)).status).toBe(200);
      expect((await resume(new NextRequest(optimizedUrl, { method: "POST", headers }), optimizedContext)).status).toBe(200);
      const prepareStarted = performance.now();
      await runNextRecording("encode");
      const prepareMs = Math.round(performance.now() - prepareStarted);
      const prepared = await optimizedRow();
      expect(prepared).toMatchObject({ status: "STAGED", storedSizeBytes: optimized.length, renditions: [] });
      expect(Object.keys(prepared?.job?.segments || {})).toHaveLength(0);
      const publishStarted = performance.now();
      await runNextRecording("publish");
      console.log({ compatibleMp4Bytes: optimized.length, prepareMs, azurePublishMs: Math.round(performance.now() - publishStarted) });
      const ready = await optimizedRow();
      expect(ready).toMatchObject({ classId: adminClassId, status: "READY", renditions: [] });
      expect(ready?.approvalRequired).toBeUndefined();
      expect(await getAzureVideoProperties(config, ready!.blobName)).toMatchObject({ sizeBytes: optimized.length, contentType: "video/mp4" });
      const originalBlob = await fetch(generateBlobSas(config, ready!.blobName, "r"));
      expect(originalBlob.ok).toBe(true);
      expect(sourceDigest(new Uint8Array(await originalBlob.arrayBuffer()))).toBe(sourceDigest(optimized));
      const protectedPath = "http://localhost/api/learning/videos/blob/" + optimizedTicket.videoId;
      const signed = await playback(new NextRequest(protectedPath, { headers: eligible.headers }), optimizedContext);
      expect(signed.status).toBe(307);
      const delivery = new URL(signed.headers.get("location")!);
      expect(delivery.pathname.endsWith("/" + optimizedTicket.videoId + ".mp4")).toBe(true);
      expect(delivery.searchParams.get("sp")).toBe("r");
      const startup = await fetch(delivery, { headers: { Range: "bytes=0-63" }, redirect: "error" });
      expect(startup.status).toBe(206);
      expect(startup.headers.get("content-range")).toBe(`bytes 0-63/${optimized.length}`);
      await startup.body?.cancel();
      expect((await playback(new NextRequest(protectedPath, { headers: otherBatch.headers }), optimizedContext)).status).toBe(404);
      const adminList = await listPublished(new NextRequest("http://localhost/api/admin/recordings", { headers }));
      expect(await adminList.json()).toMatchObject({ recordings: expect.arrayContaining([
        expect.objectContaining({ id: optimizedTicket.videoId, status: "READY", adaptive: false, videoUrl: "/api/learning/videos/blob/" + optimizedTicket.videoId }),
      ]) });
    } finally {
      vi.stubEnv("RECORDING_ADAPTIVE_MAX_SECONDS", previousAdaptiveLimit);
      const record = await optimizedRow();
      if (record) {
        for (const track of record.renditions || []) await deleteFixture(record.blobName + ".hls-" + track.height + ".ts");
        await deleteFixture(record.blobName);
      }
    }
    const reviewClassId = randomUUID();
    await driver.withDatabase(db => tutorDashboardDb(db).collection("class_sessions").insertOne({
      id: reviewClassId, batchId: "fixture-batch", courseId: "robotics-starter", tutorId: "fixture-tutor", weekNumber: 2,
      title: "Review recording", status: "COMPLETED", startsAt: new Date(Date.now() - 3600_000), endsAt: new Date(),
    }));
    const reviewTickets: string[] = [];
    try {
      async function reviewUpload(actorHeaders: Record<string, string>, replacesId?: string) {
        const result = await reserve(new NextRequest("http://localhost/api/tutor/videos/upload", {
          method: "POST", headers: { ...actorHeaders, "content-type": "application/json" },
          body: JSON.stringify({ classId: reviewClassId, courseId: "robotics-starter", batchId: "fixture-batch", weekNumber: 2,
            fileName: "review.mp4", title: "Review recording", contentType: "video/mp4", sizeBytes: bytes.length, transfer: "backend",
            ...(replacesId ? { replacesId } : {}) }),
        }));
        expect(result.status).toBe(200);
        const { videoId, uploadUrl } = await result.json();
        reviewTickets.push(videoId);
        if (!replacesId) {
          // Exercise review and replacement for Admin uploads that were reserved under the old policy.
          await driver.withDatabase(db => db.collection("video_uploads").updateOne({ id: videoId }, { $set: { approvalRequired: true } }));
        }
        const ctx = { params: Promise.resolve({ uploadId: videoId }) };
        const uploaded = await transfer(new NextRequest("http://localhost" + uploadUrl, {
          method: "PUT", headers: { ...actorHeaders, "content-type": "video/mp4" }, body: bytes,
        }), ctx);
        expect(await uploaded.json()).toMatchObject({ status: "PENDING_REVIEW" });
        return { id: videoId, ctx };
      }
      const original = await reviewUpload(headers);
      const decision = (id: string, action: "approve" | "changes", checks: string[], note: string, token = admin) =>
        unpublish(new NextRequest("http://localhost/api/admin/recordings", {
          method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
          body: JSON.stringify({ id, action, checks, note }),
        }));
      const checks = recordingChecklist.map(item => item.key);
      const reviewPath = "http://localhost/api/learning/videos/blob/" + original.id;
      expect((await playback(new NextRequest(reviewPath, { headers: eligible.headers }), original.ctx)).status).toBe(404);
      expect((await playback(new NextRequest(reviewPath, { headers }), original.ctx)).status).toBe(307);
      expect((await decision(original.id, "approve", checks.slice(0, 4), "")).status).toBe(422);
      expect((await decision(original.id, "changes", checks.slice(0, 3), "")).status).toBe(422);
      expect((await decision(original.id, "changes", checks.slice(0, 3), "Please replace the audio.")).status).toBe(200);
      expect(await (await tutorRecordings(new NextRequest("http://localhost/api/tutor/recordings", { headers: tutorHeaders }))).json())
        .toMatchObject({ reviews: [{ id: original.id, status: "REJECTED", review: { note: "Please replace the audio." } }] });
      const correction = await reviewUpload(tutorHeaders, original.id);
      expect((await decision(correction.id, "approve", checks, "", owner)).status).toBe(403);
      expect((await decision(correction.id, "approve", checks, "")).status).toBe(200);
      expect((await decision(correction.id, "approve", checks, "")).status).toBe(200);
      const correctedPath = "http://localhost/api/learning/videos/blob/" + correction.id;
      expect((await playback(new NextRequest(correctedPath, { headers: eligible.headers }), correction.ctx)).status).toBe(307);
      expect((await playback(new NextRequest(correctedPath, { headers: otherBatch.headers }), correction.ctx)).status).toBe(404);
      expect(await (await tutorRecordings(new NextRequest("http://localhost/api/tutor/recordings", { headers: tutorHeaders }))).json())
        .toMatchObject({ recordings: expect.arrayContaining([expect.objectContaining({ id: correction.id })]), reviews: [] });
      const savedReview = await driver.withDatabase(db => db.collection("video_uploads").findOne({ id: correction.id }));
      expect(savedReview).toMatchObject({ status: "READY", replacesId: original.id, review: { checks, reviewer: "admin" } });
      expect(await driver.withDatabase(db => db.collection("video_uploads").findOne({ id: original.id })))
        .toMatchObject({ status: "REJECTED", supersededBy: correction.id });
      // Remove the synthetic publication from the shared fixture before testing the other weeks.
      expect((await unpublish(new NextRequest("http://localhost/api/admin/recordings", {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ action: "unpublish", id: correction.id }),
      }))).status).toBe(200);
    } finally {
      for (const id of reviewTickets) {
        const record = await driver.withDatabase(db => db.collection("video_uploads").findOne({ id }));
        if (record) await deleteFixture(record.blobName);
      }
    }

    const lecture = path.join(temp, "lecture.mp4");
    await run(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440", "-t", "8", "-c:v", "libx264",
      "-preset", "ultrafast", "-crf", "15", "-filter_threads", "1", "-pix_fmt", "yuv444p", "-c:a", "aac", lecture]);
    const lectureBytes = new Uint8Array(await readFile(lecture));
    vi.stubEnv("VIDEO_SEGMENT_SECONDS", "3");
    const chunkTicket = await (await reserve(new NextRequest("http://localhost/api/tutor/videos/upload", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ courseId: "robotics-starter", batchId: "fixture-batch", weekNumber: 6, transfer: "chunks",
        sourceIdentity: sourceDigest(lectureBytes), fileName: "chunks.mp4", contentType: "video/mp4", sizeBytes: lectureBytes.length }),
    }))).json();
    expect(chunkTicket.chunkSize).toBe(8 * 1024 ** 2);
    const item = "http://localhost" + chunkTicket.uploadUrl;
    const itemContext = { params: Promise.resolve({ uploadId: chunkTicket.videoId }) };
    const put = (index: number, hash?: string) => {
      const body = lectureBytes.slice(index * chunkTicket.chunkSize, (index + 1) * chunkTicket.chunkSize);
      return transfer(new NextRequest(item + "?chunk=" + index, {
        method: "PUT", headers: { ...headers, "x-chunk-sha256": hash ?? sourceDigest(body) }, body,
      }), itemContext);
    };
    const status = async () => (await preview(new NextRequest(item + "?status=1", { headers }), itemContext)).json();
    const enqueue = () => resume(new NextRequest(item, { method: "POST", headers }), itemContext);
    const chunkRow = () => driver.withDatabase(db => db.collection("video_uploads").findOne({ id: chunkTicket.videoId }));
    const row = await chunkRow();
    try {
      expect((await put(0)).status).toBe(200);
      expect(await status()).toMatchObject({ status: "UPLOADING", chunks: { "0": { bytes: 8 * 1024 ** 2 } } });
      expect((await enqueue()).status).toBe(409);
      expect((await put(0)).status).toBe(200);
      expect((await put(1, "0".repeat(64))).status).toBe(409);
      expect((await put(1)).status).toBe(200);
      expect(await (await enqueue()).json()).toMatchObject({ status: "queued", videoId: chunkTicket.videoId });
      await runNextRecording("publish");
      expect(await chunkRow()).toMatchObject({ status: "UPLOADING", job: { state: "queued" } });

      const stop = new AbortController();
      const firstRun = runNextRecording("encode", stop.signal);
      try {
        for (let tries = 0; tries < 300; tries++) {
          if ((await chunkRow())?.job?.segments?.["0"]) {
            stop.abort();
            break;
          }
          await delay(25);
        }
        expect(stop.signal.aborted).toBe(true);
      } finally {
        stop.abort();
        await firstRun;
      }
      const interrupted = await chunkRow();
      expect(interrupted?.job?.state).toBe("running");
      expect(interrupted?.job?.segments?.["0"]?.start).toBe(0);
      await driver.withDatabase(db => db.collection("video_uploads").updateOne(
        { id: chunkTicket.videoId }, { $set: { "job.leaseUntil": new Date(0) } },
      ));
      await runNextRecording("encode");
      const staged = await chunkRow();
      expect(staged).toMatchObject({ status: "STAGED", job: { state: "queued", progress: 96, attempts: 0 } });
      expect(staged?.job?.token).toBeUndefined();
      expect(staged?.job?.segments?.["0"]).toEqual(interrupted?.job?.segments?.["0"]);
      await runNextRecording("encode");
      expect(await chunkRow()).toMatchObject({ status: "STAGED", job: { state: "queued" } });
      await runNextRecording("publish");
      const final = await chunkRow();
      expect(final).toMatchObject({ status: "READY", metadata: { width: 1280, height: 720, hasAudio: true },
        job: { state: "done", progress: 100 } });
      expect(final?.videoUrl).toBe("/api/learning/videos/blob/" + chunkTicket.videoId);
      expect(final?.blobUrl).toMatch(/^https:\/\/.+\.mp4$/);
      expect(final?.job?.segments?.["0"]).toEqual(interrupted?.job?.segments?.["0"]);
      expect(Object.keys(final?.job?.segments ?? {})).toHaveLength(3);
      expect(await (await enqueue()).json()).toMatchObject({ status: "READY", videoId: chunkTicket.videoId });
      const publishedPath = "/api/learning/videos/blob/" + chunkTicket.videoId;
      for (const [viewer, listing, playbackStatus] of [[eligible, 200, 307], [otherBatch, 200, 404], [otherCourse, 403, 404]] as const) {
        const response = await studentVideos(new NextRequest("http://localhost/api/learning/videos?" + new URLSearchParams({
          studentId: viewer.studentId, courseId: "robotics-starter", weekNumber: "6",
        }), { headers: viewer.headers }));
        expect(response.status).toBe(listing);
        if (viewer === eligible) expect(await response.json()).toMatchObject({ recordings: [{
          id: chunkTicket.videoId, videoUrl: publishedPath, metadata: { width: 1280, height: 720, hasAudio: true },
        }] });
        if (viewer === otherBatch) expect((await response.json()).recordings).toEqual([]);
        expect((await playback(new NextRequest("http://localhost" + publishedPath, { headers: viewer.headers }), itemContext)).status).toBe(playbackStatus);
      }
      const remove = (token: string) => unpublish(new NextRequest("http://localhost/api/admin/recordings", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ action: "unpublish", id: chunkTicket.videoId }),
      }));
      expect((await remove(owner)).status).toBe(403);
      expect((await remove(admin)).status).toBe(200);
      expect((await remove(admin)).status).toBe(200);
      expect((await playback(new NextRequest("http://localhost" + publishedPath, { headers: eligible.headers }), itemContext)).status).toBe(404);
      const hidden = await studentVideos(new NextRequest("http://localhost/api/learning/videos?studentId=" +
        eligible.studentId + "&courseId=robotics-starter&weekNumber=6", { headers: eligible.headers }));
      expect(await hidden.json()).toMatchObject({ recordings: [], hasUploadedVideo: false });
      const erase = (token: string, url = publishedPath) => deleteRecordingRoute(new NextRequest("http://localhost/api/azure/recording", {
        method: "DELETE", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ id: chunkTicket.videoId, videoUrl: url }),
      }));
      expect((await erase(owner)).status).toBe(403);
      expect((await erase(admin, "/api/learning/videos/blob/" + ticket.videoId)).status).toBe(400);
      expect(await (await erase(admin)).json()).toMatchObject({ status: "DELETED" });
      expect(await (await erase(admin)).json()).toMatchObject({ status: "DELETED" });
      expect(await getAzureVideoProperties(config, final!.blobName)).toBeNull();
      for (const track of final?.renditions || []) expect(await getAzureVideoProperties(config, final!.blobName + ".hls-" + track.height + ".ts")).toBeNull();
      expect(await chunkRow()).toMatchObject({ status: "DELETED" });
      expect(await driver.withDatabase(db => tutorDashboardDb(db).collection("tutor_recording_publications").findOne({ _id: chunkTicket.videoId }))).toBeNull();
      console.log("Verified interrupted compression, Azure publication under the same UUID, and scoped student playback.");
    } finally {
      if(row){
        for(const track of (await chunkRow())?.renditions||[])await deleteFixture(row.blobName+".hls-"+track.height+".ts");
        await deleteFixture(row.blobName);
      }
    }
    // Keep the legacy range/retry fixture large enough to span two Azure blocks after compression.
    const stressSource = path.join(temp, "stress-source.mp4");
    await run(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440", "-t", "8", "-c:v", "libx264",
      "-preset", "ultrafast", "-crf", "15", "-c:a", "aac", stressSource]);
    const stressBytes = new Uint8Array(await readFile(stressSource));
    const samples = [stressBytes, stressBytes, bytes, new Uint8Array(downloaded)];
    const attempts = await Promise.allSettled(samples.map(async (file, index) => {
      const started = performance.now();
      const reserved = await reserve(new NextRequest("http://localhost/api/tutor/videos/upload", {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ courseId: "robotics-starter", batchId: "fixture-batch", weekNumber: index + 2,
          fileName: "stress.mp4", contentType: "video/mp4", sizeBytes: file.length, transfer: "backend" }),
      }));
      expect(reserved.status).toBe(200);
      const { videoId, uploadUrl } = await reserved.json();
      const record = await driver.withDatabase(db => db.collection("video_uploads").findOne({ id: videoId }));
      if (!record) throw new Error("Upload ticket missing");
      const context = { params: Promise.resolve({ uploadId: videoId }) };
      const blocks: string[] = [];
      const network = fetch;
      if (index === 0) vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.pathname.endsWith("/" + record.blobName) && url.searchParams.get("comp") === "block") {
          expect(url.searchParams.get("sp")).toBe("rw");
          blocks.push(url.searchParams.get("blockid")!);
          const reply = await network(input, init);
          if (blocks.length === 1) {
            expect(reply.status).toBe(201);
            await reply.body?.cancel();
            throw new Error("Simulated dropped response after Azure accepted the first block");
          }
          return reply;
        }
        return network(input, init);
      });
      try {
        let result = await transfer(new NextRequest("http://localhost" + uploadUrl, {
          method: "PUT", headers: { ...headers, "content-type": "video/mp4" }, body: file,
        }), context);
        if (index === 0) {
          expect(result.status).toBe(409);
          expect(blocks, await result.clone().text()).toHaveLength(1);
          expect(await getAzureVideoProperties(config, record.blobName)).toBeNull();
          result = await resume(new NextRequest("http://localhost" + uploadUrl, { method: "POST", headers }), context);
          const completed = await driver.withDatabase(db => db.collection("video_uploads").findOne({ id: videoId }));
          expect(blocks).toHaveLength(Math.ceil(completed!.storedSizeBytes / (2 * 1024 ** 2)));
          expect(new Set(blocks).size).toBe(blocks.length);
        }
        expect(await result.json()).toMatchObject({ videoId, status: "READY" });
        const properties = await getAzureVideoProperties(config, record.blobName);
        expect(properties?.contentType).toBe("video/mp4");
        expect(properties?.sizeBytes).toBeLessThanOrEqual(file.length);
        const fetchResult = await fetch(generateBlobSas(config, record.blobName));
        expect(fetchResult.status).toBe(200);
        const replayPath = path.join(temp, `stress-${index}.mp4`);
        const replayBytes = new Uint8Array(await fetchResult.arrayBuffer());
        expect(replayBytes.length).toBe(properties?.sizeBytes);
        if (index === 0) {
          const range = await fetch(generateBlobSas(config, record.blobName), { headers: { Range: "bytes=2097144-2097159" } });
          expect(range.status).toBe(206);
          expect(new Uint8Array(await range.arrayBuffer())).toEqual(replayBytes.slice(2097144, 2097160));
        }
        await writeFile(replayPath, replayBytes);
        const decoded = await run(ffmpeg, ["-loglevel", "error", "-xerror", "-i", replayPath, "-map", "0:v:0", "-f", "framemd5", "-"]);
        expect(decoded.stdout.split("\n").filter(line => /^0,/.test(line))).toHaveLength(index < 2 ? 192 : 48);
        return { inputBytes: file.length, storedBytes: properties!.sizeBytes, elapsedMs: Math.round(performance.now() - started) };
      } finally {
        if (index === 0) vi.unstubAllGlobals();
        await deleteFixture(record.blobName);
      }
    }));
    const measurements = attempts.map(attempt => {
      if (attempt.status === "rejected") throw attempt.reason;
      return attempt.value;
    });
    console.log({ concurrency: samples.length, measurements });

  } finally {
    try {
      await deleteFixture(upload.blobName);
    } finally {
      await Promise.all([driver.disconnect(), commerce.disconnect()]);
      await rm(temp,{recursive:true,force:true});
      vi.unstubAllEnvs();
    }
  }
}, 240_000);
