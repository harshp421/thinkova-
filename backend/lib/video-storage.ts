import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const MAX_VIDEO_UPLOAD_BYTES = 500 * 1024 * 1024;
export const MAX_RESUMABLE_VIDEO_BYTES = 1024 ** 3;
export const VIDEO_SOURCE_CHUNK_BYTES = 8 * 1024 * 1024;
const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v"]);
const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "application/octet-stream", // Some browsers send octet-stream for .mov/.m4v
]);

const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
};

export interface AzureBlobConfig {
  accountName: string;
  accountKey: string;
  containerName: string;
  endpointSuffix: string;
  isPublicContainer: boolean;
}

export interface BlobSasOptions {
  cacheControl?: string;
  contentDisposition?: string;
  contentType?: string;
  baseUrl?: string;
  stripContainer?: boolean;
}

export interface VideoUploadResult {
  videoUrl: string;
  storage: "azure_blob" | "local_disk";
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export function getLocalVideoDir(): string {
  const configured = process.env.VIDEO_UPLOAD_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.resolve(process.cwd(), ".uploads", "videos");
}

export function sanitizeUploadSegment(value: string, fallback = "item"): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 64) || fallback;
}

export function getAzureBlobConfig(): AzureBlobConfig | null {
  const connStr = process.env.AZURE_STORAGE_CONNECTION_STRING?.trim();
  const containerName = (process.env.AZURE_STORAGE_CONTAINER_NAME || "thinkova-videos").trim();
  const isPublicContainer = process.env.AZURE_STORAGE_PUBLIC === "true";

  if (connStr) {
    const parts = Object.fromEntries(
      connStr
        .split(";")
        .map((segment) => {
          const idx = segment.indexOf("=");
          if (idx === -1) return ["", ""];
          return [segment.slice(0, idx).trim(), segment.slice(idx + 1).trim()];
        })
        .filter(([k]) => Boolean(k))
    );

    if (parts.AccountName && parts.AccountKey) {
      return {
        accountName: parts.AccountName,
        accountKey: parts.AccountKey,
        containerName,
        endpointSuffix: parts.EndpointSuffix || "core.windows.net",
        isPublicContainer,
      };
    }
  }

  const accountName = process.env.AZURE_STORAGE_ACCOUNT_NAME?.trim();
  const accountKey = process.env.AZURE_STORAGE_ACCOUNT_KEY?.trim();
  if (accountName && accountKey) {
    return {
      accountName,
      accountKey,
      containerName,
      endpointSuffix: (process.env.AZURE_STORAGE_ENDPOINT_SUFFIX || "core.windows.net").trim(),
      isPublicContainer,
    };
  }

  return null;
}

export function validateVideoUploadInput(input: {
  fileName: string;
  mimeType?: string;
  sizeBytes: number;
  maxBytes?: number;
}): { ok: true; ext: string; contentType: string } | { ok: false; error: string } {
  const ext = path.extname(input.fileName || "").toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      ok: false,
      error: "Unsupported video format. Please upload an MP4, WebM, MOV, or M4V file.",
    };
  }

  const rawMime = (input.mimeType || "").toLowerCase().trim();
  const baseMime = rawMime.split(";")[0]?.trim() || "";
  if (baseMime && !ALLOWED_VIDEO_MIME_TYPES.has(baseMime)) {
    return {
      ok: false,
      error: `Invalid file MIME type (${rawMime}). Expected a video file.`,
    };
  }

  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    return { ok: false, error: "Uploaded video file is empty." };
  }

  const limit = input.maxBytes ?? MAX_VIDEO_UPLOAD_BYTES;
  if (input.sizeBytes > limit) {
    return {
      ok: false,
      error: `Video exceeds maximum upload limit of ${Math.round(limit / (1024 * 1024))} MB.`,
    };
  }

  return {
    ok: true,
    ext,
    contentType: EXTENSION_CONTENT_TYPES[ext] || "video/mp4",
  };
}

export function isValidVideoUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/api/learning/videos/blob/")) {
    return /^\/api\/learning\/videos\/blob\/[a-f0-9-]{36}$/.test(trimmed);
  }
  if (trimmed.startsWith("/api/learning/videos/stream/")) {
    const filename = trimmed.slice("/api/learning/videos/stream/".length);
    return /^[a-zA-Z0-9._-]+$/.test(filename) && !filename.includes("..");
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function resolveSafeLocalVideoPath(filename: string): string | null {
  const base = path.basename(filename);
  if (!base || base !== filename || base.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(base)) {
    return null;
  }
  const ext = path.extname(base).toLowerCase();
  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return null;
  }
  const rootDir = getLocalVideoDir();
  const resolved = path.resolve(rootDir, base);
  if (!resolved.startsWith(rootDir + path.sep)) {
    return null;
  }
  return resolved;
}

export function getVideoContentType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return EXTENSION_CONTENT_TYPES[ext] || "video/mp4";
}

function signAzureSharedKey(params: {
  method: string;
  accountName: string;
  accountKey: string;
  canonicalizedResource: string;
  headers: Record<string, string>;
  contentLength?: number;
  contentType?: string;
}): string {
  const xmsHeaders = Object.keys(params.headers)
    .filter((k) => k.toLowerCase().startsWith("x-ms-"))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .map((k) => `${k.toLowerCase()}:${params.headers[k]}`)
    .join("\n");

  const stringToSign = [
    params.method.toUpperCase(),
    "", // Content-Encoding
    "", // Content-Language
    params.contentLength !== undefined && params.contentLength > 0 ? String(params.contentLength) : "",
    "", // Content-MD5
    params.contentType || "",
    "", // Date
    "", // If-Modified-Since
    "", // If-Match
    "", // If-None-Match
    "", // If-Unmodified-Since
    "", // Range
    xmsHeaders,
    params.canonicalizedResource,
  ].join("\n");

  const signature = crypto
    .createHmac("sha256", Buffer.from(params.accountKey, "base64"))
    .update(stringToSign, "utf-8")
    .digest("base64");

  return `SharedKey ${params.accountName}:${signature}`;
}

export function generateBlobSas(
  config: AzureBlobConfig,
  blobName: string,
  permissions = "r",
  expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000),
  options?: BlobSasOptions
): string {
  const now = new Date();
  const start = new Date(now.getTime() - 5 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const expiry = expiresAt
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const version = "2021-12-02";
  const normalizedBlobName = blobName.replace(/^\/+/, "");
  const canonicalizedResource = `/blob/${config.accountName}/${config.containerName}/${normalizedBlobName}`;
  const rscc = options?.cacheControl?.trim() ?? "";
  const rscd = options?.contentDisposition?.trim() ?? "";
  const rsct = options?.contentType?.trim() ?? "";

  const stringToSign = [
    permissions,
    start,
    expiry,
    canonicalizedResource,
    "", // signedIdentifier
    "", // signedIP
    "https", // signedProtocol
    version,
    "b", // signedResource (blob)
    "", // signedSnapshotTime
    "", // signedEncryptionScope
    rscc,
    rscd,
    "", // rsce
    "", // rscl
    rsct,
  ].join("\n");

  const sig = crypto
    .createHmac("sha256", Buffer.from(config.accountKey, "base64"))
    .update(stringToSign, "utf-8")
    .digest("base64");

  const query = new URLSearchParams({
    sv: version,
    sr: "b",
    sp: permissions,
    st: start,
    se: expiry,
    spr: "https",
    sig,
  });
  if (rscc) query.set("rscc", rscc);
  if (rscd) query.set("rscd", rscd);
  if (rsct) query.set("rsct", rsct);

  let originBase = `https://${config.accountName}.blob.${config.endpointSuffix}`;
  if (options?.baseUrl) {
    const parsed = new URL(options.baseUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("Blob SAS baseUrl must be a clean HTTPS URL without credentials, query, or fragment.");
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    originBase = `${parsed.origin}${cleanPath}`;
  }
  const resourcePath = options?.baseUrl && options?.stripContainer
    ? `/${normalizedBlobName}`
    : `/${config.containerName}/${normalizedBlobName}`;

  return `${originBase}${resourcePath}?${query.toString()}`;
}

export async function uploadToAzureBlob(
  config: AzureBlobConfig,
  blobName: string,
  buffer: Buffer,
  contentType: string
): Promise<string> {
  const apiVersion = "2021-12-02";
  const baseUrl = `https://${config.accountName}.blob.${config.endpointSuffix}/${config.containerName}`;

  const putBlob = async () => {
    const xmsDate = new Date().toUTCString();
    const headers: Record<string, string> = {
      "x-ms-blob-type": "BlockBlob",
      "x-ms-date": xmsDate,
      "x-ms-version": apiVersion,
    };
    const auth = signAzureSharedKey({
      method: "PUT",
      accountName: config.accountName,
      accountKey: config.accountKey,
      canonicalizedResource: `/${config.accountName}/${config.containerName}/${blobName}`,
      headers,
      contentLength: buffer.length,
      contentType,
    });

    return fetch(`${baseUrl}/${blobName}`, {
      method: "PUT",
      headers: {
        ...headers,
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        Authorization: auth,
      },
      body: new Uint8Array(buffer),
    });
  };

  let res = await putBlob();
  if (res.status === 404) {
    // Auto-create container if it does not exist yet
    const containerDate = new Date().toUTCString();
    const containerHeaders: Record<string, string> = {
      "x-ms-date": containerDate,
      "x-ms-version": apiVersion,
    };
    if (config.isPublicContainer) {
      containerHeaders["x-ms-blob-public-access"] = "blob";
    }
    const containerAuth = signAzureSharedKey({
      method: "PUT",
      accountName: config.accountName,
      accountKey: config.accountKey,
      canonicalizedResource: `/${config.accountName}/${config.containerName}\nrestype:container`,
      headers: containerHeaders,
    });
    await fetch(`${baseUrl}?restype=container`, {
      method: "PUT",
      headers: { ...containerHeaders, Authorization: containerAuth },
    });
    res = await putBlob();
  }

  if (!res.ok) {
    const details = await res.text().catch(() => "");
    throw new Error(`Azure Blob upload failed (${res.status}): ${details.slice(0, 200)}`);
  }

  if (config.isPublicContainer) {
    return `${baseUrl}/${blobName}`;
  }
  return generateBlobSas(config, blobName);
}

export async function getAzureVideoProperties(config: AzureBlobConfig, blobName: string) {
  const headers = {
    "x-ms-date": new Date().toUTCString(),
    "x-ms-version": "2021-12-02",
  };
  const authorization = signAzureSharedKey({
    method: "HEAD",
    accountName: config.accountName,
    accountKey: config.accountKey,
    canonicalizedResource: `/${config.accountName}/${config.containerName}/${blobName}`,
    headers,
  });
  const url = `https://${config.accountName}.blob.${config.endpointSuffix}/${config.containerName}/${blobName}`;
  const response = await fetch(url, {
    method: "HEAD",
    headers: { ...headers, Authorization: authorization },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Azure video verification failed. Check storage credentials and connectivity.");
  return {
    sizeBytes: Number(response.headers.get("content-length")),
    contentType: response.headers.get("content-type"),
    etag: response.headers.get("etag"),
  };
}

export async function storeLessonVideoFile(params: {
  buffer: Buffer;
  courseId: string;
  weekNumber: number;
  ext: string;
  contentType: string;
}): Promise<VideoUploadResult> {
  const safeCourse = sanitizeUploadSegment(params.courseId, "course");
  const uniqueSuffix = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
  const filename = `${safeCourse}-w${params.weekNumber}-${uniqueSuffix}${params.ext}`;

  const azureConfig = getAzureBlobConfig();
  if (azureConfig) {
    const videoUrl = await uploadToAzureBlob(azureConfig, filename, params.buffer, params.contentType);
    return {
      videoUrl,
      storage: "azure_blob",
      filename,
      contentType: params.contentType,
      sizeBytes: params.buffer.length,
    };
  }

  const targetDir = getLocalVideoDir();
  await fs.mkdir(targetDir, { recursive: true });
  const targetPath = path.join(targetDir, filename);
  await fs.writeFile(targetPath, params.buffer);

  return {
    videoUrl: `/api/learning/videos/stream/${filename}`,
    storage: "local_disk",
    filename,
    contentType: params.contentType,
    sizeBytes: params.buffer.length,
  };
}
