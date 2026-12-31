import type { VideoUploadEntity } from "@backend/database/types";

export function recordingFailure(upload: Pick<VideoUploadEntity, "status" | "job">) {
  if (upload.job?.state !== "failed") return undefined;
  const detail = upload.job.error ?? "";
  if (/spawn .*ff(?:mpeg|probe).*ENOENT|unknown encoder|encoder .* not found/i.test(detail)) {
    return "The worker is missing FFmpeg, FFprobe, or a required encoder. Check the worker installation before retrying.";
  }
  if (/ENOSPC|no space left/i.test(detail)) {
    return "The recording staging volume is out of space. Free space on the worker before retrying.";
  }
  if (/EACCES|EPERM|EROFS|permission denied|read-only file system/i.test(detail)) {
    return "The worker could not access its staging files. Check the shared volume and worker permissions before retrying.";
  }
  if (/source chunk(?: \d+)? failed (?:length )?verification|source length mismatch|staged file size mismatch/i.test(detail)) {
    return "A staged recording file did not match the uploaded data. Check storage integrity and use a fresh upload if the source is damaged.";
  }
  if (/ENOENT|staging file missing|staged source chunk \d+ is missing/i.test(detail)) {
    return "The worker could not read or verify its staged files. Check that the API and worker share the same staging volume before retrying.";
  }
  if (/no readable video track|too long to process/i.test(detail)) {
    return "The worker could not read a supported video track or duration. Check the original file and the worker’s FFprobe installation.";
  }
  if (/assignment is no longer active/i.test(detail)) {
    return "The tutor’s batch and course assignment is no longer active. Check the assignment before retrying publication.";
  }
  if (/Azure|storage configuration changed/i.test(detail)) {
    return "The worker could not upload or verify the recording in Azure storage. Check the worker’s storage configuration and connectivity before retrying.";
  }
  return upload.status === "STAGED"
    ? "The video was prepared, but publication failed. Give the recording ID to operations to check the worker logs."
    : "Video preparation failed. Give the recording ID to operations to check the worker logs.";
}
