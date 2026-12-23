import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GET as playback } from "../backend/app/api/learning/videos/blob/[uploadId]/route";
import { GET as studentVideos } from "../backend/app/api/learning/videos/route";
import { GET as tutorVideos } from "../backend/app/api/tutor/videos/route";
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

it.skipIf(process.env.THINKOVA_TEST_AZURE_REVIEW !== "1")("publishes a tutor recording directly and plays the private Azure MP4", async () => {
  const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI || "";
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri)) throw new Error("Disposable replica set required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_review_test"));
  dbRouter.registerDriver("review-test", driver);
  dbRouter.setDomainRoute("schools", "review-test");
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
      fileName:"fixture.mp4",contentType:"video/mp4",sizeBytes:bytes.length,transfer:"backend"})}));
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

    const lecture = path.join(temp, "lecture.mp4");
    await run(ffmpeg, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24",
      "-f", "lavfi", "-i", "sine=frequency=440", "-t", "8", "-c:v", "libx264",
      "-preset", "ultrafast", "-crf", "15", "-c:a", "aac", lecture]);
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
      console.log("Verified interrupted compression, Azure publication under the same UUID, and scoped student playback.");
    } finally {
      if(row){
        for(const track of (await chunkRow())?.renditions||[])await deleteFixture(row.blobName+".hls-"+track.height+".ts");
        await deleteFixture(row.blobName);
      }
    }
    const samples = [lectureBytes, lectureBytes, bytes, new Uint8Array(downloaded)];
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
      await driver.disconnect();
      await rm(temp,{recursive:true,force:true});
      vi.unstubAllEnvs();
    }
  }
}, 240_000);
