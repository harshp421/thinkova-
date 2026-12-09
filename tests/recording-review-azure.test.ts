import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { GET as playback } from "../backend/app/api/learning/videos/blob/[uploadId]/route";
import { POST as reserve } from "../backend/app/api/tutor/videos/upload/route";
import { GET as preview, PUT as transfer } from "../backend/app/api/tutor/videos/upload/[uploadId]/route";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { dbRouter } from "../backend/database/client";
import { MongoDatabaseDriver } from "../backend/database/drivers/mongo-driver";
import { requireAzureVideoStorage } from "../backend/lib/video-uploads";
import { generateBlobSas, getAzureVideoProperties } from "../backend/lib/video-storage";
import { reviewQueue } from "../backend/recordings/review";
import { POST as decide } from "../backend/app/api/admin/recordings/route";
import { createTestSession } from "./fixtures";

it.skipIf(process.env.THINKOVA_TEST_AZURE_REVIEW !== "1")("requires an admin decision before copying a staged file to private Azure storage", async () => {
  const uri = process.env.THINKOVA_CLASS_TEST_MONGO_URI || "";
  if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/thinkova_class_test\?directConnection=true$/.test(uri)) throw new Error("Disposable replica set required");
  const driver = new MongoDatabaseDriver(uri.replace("thinkova_class_test", "thinkova_review_test"));
  dbRouter.registerDriver("review-test", driver);
  dbRouter.setDomainRoute("schools", "review-test");
  const env = parseEnv(await readFile("backend/.env", "utf8"));
  for (const [k,v] of Object.entries(env)) if ((k.startsWith("AZURE_STORAGE_") || k === "FFMPEG_PATH") && v) vi.stubEnv(k,v);
  const temp = await mkdtemp(path.join(tmpdir(), "review-"));
  vi.stubEnv("VIDEO_REVIEW_DIR",temp);
  const config = requireAzureVideoStorage();
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const run = promisify(execFile);
  const source = path.join(temp, "source.mp4");
  await run(ffmpeg, ["-loglevel","error","-f","lavfi","-i","testsrc2=size=320x180:rate=24","-f","lavfi","-i","sine=frequency=440","-t","2","-c:v","libx264","-crf","0","-c:a","aac",source]);
  const bytes = new Uint8Array(await readFile(source));
  const owner = await createTestSession({role:"TUTOR", userId:"fixture", username:"fixture", fullName:"Fixture",email:"fixture@example.test"});
  await driver.withDatabase(db=>db.collection("tutors").insertOne({id:"fixture",email:"fixture@example.test",status:"ACTIVE"}));
  const headers = { authorization:"Bearer "+owner };
  const reserved = await reserve(new NextRequest("http://localhost/api/tutor/videos/upload",{method:"POST",
    headers:{...headers,"content-type":"application/json"},body:JSON.stringify({courseId:"robotics-starter",weekNumber:1,
      fileName:"fixture.mp4",contentType:"video/mp4",sizeBytes:bytes.length,transfer:"backend"})}));
  expect(reserved.status).toBe(200);
  const ticket = await reserved.json();
  const context = {params:Promise.resolve({uploadId:ticket.videoId})};
  const upload = await driver.withDatabase(db=>db.collection("video_uploads").findOne({id:ticket.videoId}));
  if (!upload) throw new Error("Missing upload record");
  try {
    const staged = await transfer(new NextRequest("http://localhost"+ticket.uploadUrl,{method:"PUT",headers:{...headers,"content-type":"video/mp4"},body:bytes}),context);
    expect(await staged.json()).toMatchObject({status:"PENDING_REVIEW"});
    const myPreview = await preview(new NextRequest("http://localhost"+ticket.uploadUrl,{headers}),context);
    expect(myPreview.status).toBe(200);
    const previewBytes = new Uint8Array(await myPreview.arrayBuffer());
    expect((await preview(new NextRequest("http://localhost"+ticket.uploadUrl),context)).status).toBe(401);
    const other = await createTestSession({role:"TUTOR",userId:"other",username:"other",fullName:"Other",email:"other@example.test"});
    expect((await preview(new NextRequest("http://localhost"+ticket.uploadUrl,{headers:{authorization:"Bearer "+other}}),context)).status).toBe(404);
    expect((await reviewQueue()).some(row=>row.id===upload.id)).toBe(true);
    expect(await getAzureVideoProperties(config, upload.blobName)).toBeNull();
    async function review(role: "TUTOR" | "SUPER_ADMIN") {
      const token = await createTestSession({role, userId:role, username:role, fullName:role,email:role.toLowerCase()+"@example.test"});
      return decide(new NextRequest("http://localhost/api/admin/recordings",{method:"POST",
        headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({id:ticket.videoId,decision:"approve"})}));
    }
    expect((await review("TUTOR")).status).toBe(403);
    expect(await (await review("SUPER_ADMIN")).json()).toEqual({status:"READY"});
    expect(await (await review("SUPER_ADMIN")).json()).toEqual({status:"READY"});
    const endpoint = new NextRequest("http://localhost/api/learning/videos/blob/"+ticket.videoId,{headers});
    const redirect = await playback(endpoint,context);
    expect(redirect.status).toBe(307);
    const sas = new URL(redirect.headers.get("location")!);
    expect(sas.protocol).toBe("https:");
    expect(sas.searchParams.get("sp")).toBe("r");
    expect(sas.pathname.endsWith("/"+ticket.videoId+".mp4")).toBe(true);
    const res = await fetch(sas);
    expect(res.status).toBe(200);
    const downloaded = Buffer.from(await res.arrayBuffer());
    expect(downloaded.equals(previewBytes)).toBe(true);
    expect(downloaded.length).toBeLessThan(bytes.length);
    const replay = path.join(temp,"replay.mp4");
    await writeFile(replay,downloaded);
    const {stdout} = await run(ffmpeg,["-loglevel","error","-xerror","-i",replay,"-map","0:v:0","-f","framemd5","-"]);
    const frames = stdout.split("\n").filter(line=>/^0,/.test(line)).length;
    expect(frames).toBe(48);
    await run(ffmpeg,["-loglevel","error","-xerror","-i",replay,"-map","0:a:0","-f","null","-"]);
    console.log({videoId:ticket.videoId, inputBytes:bytes.length, storedBytes:downloaded.length,decodedFrames:frames});
  } finally {
    try {
      const deleted = await fetch(generateBlobSas(config,upload.blobName,"d"),{method:"DELETE"});
      expect([202,404]).toContain(deleted.status);
    } finally {
      await driver.disconnect();
      await rm(temp,{recursive:true,force:true});
      vi.unstubAllEnvs();
    }
  }
});
