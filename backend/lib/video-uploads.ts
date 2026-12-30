import crypto from "node:crypto";
import { dbManager, dbRouter } from "@backend/database/client";
import type { VideoUploadEntity } from "@backend/database/types";
import { generateBlobSas, getAzureBlobConfig, getAzureVideoProperties, sanitizeUploadSegment } from "./video-storage";
import { invalidatePlaybackCache } from "./playback-cache";

export function videoUploadUrl(id: string) {
  return `/api/learning/videos/blob/${id}`;
}

export function azureRecordingUrl(config: NonNullable<ReturnType<typeof getAzureBlobConfig>>, blobName: string) {
  return `https://${config.accountName}.blob.${config.endpointSuffix}/${encodeURIComponent(config.containerName)}/${blobName.split("/").map(encodeURIComponent).join("/")}`;
}

export const recordingUuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export function videoUploadId(url: string) {
  const id=/^\/api\/learning\/videos\/blob\/([^/]+)$/.exec(url)?.[1];
  return id&&recordingUuid.test(id)?id:undefined;
}

export function requireAzureVideoStorage() {
  const config = getAzureBlobConfig();
  if (!config) throw new Error("Azure Blob Storage is not configured.");
  if (config.isPublicContainer) throw new Error("Lesson recordings require private Azure Blob Storage.");
  return config;
}

export async function createVideoUpload(input: {
  classId?:string;
  uploadedByAdmin?:boolean;
  ownerUserId: string;
  courseId: string;
  batchId?: string;
  weekNumber: number;
  originalFileName: string;
  title?: string;
  description?: string;
  approvalRequired?: boolean;
  replacesId?: string;
  contentType: string;
  sizeBytes: number;
  ext: string;
  chunkSize?: number;
  sourceIdentity?: string;
  tutorId?: string;
  tutorName?: string;
  courseTitle?: string;
}, local = false, reviewRequired = false) {
  if (local && process.env.NODE_ENV === "production") throw new Error("Private Azure storage is required.");
  if (process.env.NODE_ENV === "production" && dbRouter.getDriverForDomain("schools").dialect !== "mongodb") {
    throw new Error("Durable video upload storage is unavailable.");
  }
  const config = local ? undefined : requireAzureVideoStorage();
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + (input.chunkSize ? 24 * 60 : 30) * 60_000);
  const upload: VideoUploadEntity = {
    id,
    reviewRequired,
    ownerUserId: input.ownerUserId,
    ...(input.classId?{classId:input.classId}:{}),
    ...(input.uploadedByAdmin?{uploadedByAdmin:true}:{}),
    ...(input.tutorId ? { tutorId: input.tutorId } : {}),
    ...(input.tutorName ? { tutorName: input.tutorName } : {}),
    ...(input.courseTitle ? { courseTitle: input.courseTitle } : {}),
    courseId: input.courseId,
    batchId: input.batchId,
    weekNumber: input.weekNumber,
    storage: local ? "local_disk" : "azure_blob",
    blobName: local ? `${id}${input.ext}` : `${sanitizeUploadSegment(input.courseId)}/week-${input.weekNumber}/${id}${input.ext}`,
    storageAccount: config?.accountName ?? "",
    containerName: config?.containerName ?? "",
    originalFileName: input.originalFileName,
    ...(input.title ? { title: input.title } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.approvalRequired ? { approvalRequired: true } : {}),
    ...(input.replacesId ? { replacesId: input.replacesId } : {}),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    ...(input.chunkSize ? { chunkSize: input.chunkSize, sourceIdentity: input.sourceIdentity, chunks: {} } : {}),
    status: "UPLOADING",
    createdAt: new Date(),
    expiresAt,
  };
  await dbManager.schools.upsertVideoUpload(upload);
  return {
    upload,
    // Create-only access prevents overwriting a verified blob with the upload token.
    uploadUrl: config && !reviewRequired ? generateBlobSas(config, upload.blobName, "c", expiresAt) : undefined,
  };
}

export async function verifyVideoUpload(upload: VideoUploadEntity): Promise<VideoUploadEntity> {
  if (upload.status === "READY") return upload;
  if (new Date(upload.expiresAt).getTime() <= Date.now()) throw new Error("Upload session expired. Start a new upload.");
  const config = requireAzureVideoStorage();
  if (config.accountName !== upload.storageAccount || config.containerName !== upload.containerName) {
    throw new Error("The upload storage configuration has changed. Start a new upload.");
  }
  const properties = await getAzureVideoProperties(config, upload.blobName);
  if (!properties) throw new Error("Video has not arrived in Azure Blob Storage yet.");
  if (properties.sizeBytes !== upload.sizeBytes || properties.contentType !== upload.contentType || !properties.etag) {
    throw new Error("Uploaded video size or content type does not match the accepted upload.");
  }
  const ready: VideoUploadEntity = {
    ...upload,
    status: "READY",
    etag: properties.etag,
    blobUrl: azureRecordingUrl(config, upload.blobName),
    videoUrl: videoUploadUrl(upload.id),
    uploadedAt: new Date(),
    completedAt: new Date(),
  };
  await dbManager.schools.upsertVideoUpload(ready);
  await invalidatePlaybackCache(upload.id);
  return ready;
}
