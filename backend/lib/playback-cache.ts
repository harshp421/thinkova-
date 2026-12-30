import { createHash, randomUUID } from "node:crypto";
import type { VideoUploadEntity } from "@backend/database/types";
import type { ProtectedPlaybackTarget } from "./video-cdn";

export const DEFAULT_PLAYBACK_URL_CACHE_TTL_SECONDS = 300;
export const MAX_PLAYBACK_URL_CACHE_TTL_SECONDS = 600;
export const MIN_PLAYBACK_URL_CACHE_TTL_SECONDS = 15;

export const DEFAULT_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS = 120;
export const MAX_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS = 300;
export const MIN_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS = 15;

/**
 * AdaptiveVideo.tsx only triggers HLS playlist renewal once at least 4 minutes
 * (240s) have elapsed since adaptive load. Require >= 250s remaining validity
 * on cached VIDEO_DIRECT_HLS_MEDIA signed URLs so playback does not hit 403
 * before the client renewal window opens.
 */
export const HLS_DIRECT_MIN_REMAINING_SECONDS = 250;

export const PLAYBACK_INVALIDATION_EPOCH_TTL_SECONDS = Math.max(
  MAX_PLAYBACK_URL_CACHE_TTL_SECONDS,
  MAX_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS,
);

export const DEFAULT_PLAYBACK_REDIS_TIMEOUT_MS = 1500;
export const MIN_PLAYBACK_REDIS_TIMEOUT_MS = 200;
export const MAX_PLAYBACK_REDIS_TIMEOUT_MS = 3000;

export const DEFAULT_PLAYBACK_REDIS_COOLDOWN_MS = 15_000;
export const MIN_PLAYBACK_REDIS_COOLDOWN_MS = 1000;
export const MAX_PLAYBACK_REDIS_COOLDOWN_MS = 60_000;

export interface PlaybackCacheConfig {
  enabled: boolean;
  namespace: string;
  urlTtlSeconds: number;
  playlistTtlSeconds: number;
  timeoutMs: number;
  cooldownMs: number;
}

interface CachedPlaybackUrl {
  url: string;
  expiresAtMs: number;
  viaCdn: boolean;
  cacheControl: string;
}

interface CachedPlaybackPlaylist {
  body: string;
  cachedAtMs: number;
}

let circuitOpenUntilMs = 0;

export function resetPlaybackCacheCircuitBreaker(): void {
  circuitOpenUntilMs = 0;
}

export function isPlaybackCacheCircuitOpen(nowMs = Date.now()): boolean {
  return nowMs < circuitOpenUntilMs;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sanitizeNamespace(raw: string | undefined): string {
  const cleaned = (raw || "thinkova").trim().replace(/[^a-zA-Z0-9:_-]/g, "");
  return cleaned.slice(0, 64) || "thinkova";
}

function parseBoundedTtl(
  raw: string | undefined,
  fallback: number,
  minPositive: number,
  maxValue: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (trimmed === "0") return 0;
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 0) return fallback;
  return Math.min(maxValue, Math.max(minPositive, parsed));
}

function parseBoundedMs(
  raw: string | undefined,
  fallback: number,
  minValue: number,
  maxValue: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(maxValue, Math.max(minValue, parsed));
}

function redisCredentials(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url?.startsWith("https://") || !token) return null;
  return { url, token };
}

export function getPlaybackCacheConfig(): PlaybackCacheConfig {
  const explicitlyDisabled = process.env.VIDEO_PLAYBACK_CACHE_ENABLED?.trim() === "false";
  const configured = !explicitlyDisabled && redisCredentials() !== null;
  return {
    enabled: configured,
    namespace: sanitizeNamespace(
      process.env.VIDEO_PLAYBACK_CACHE_NAMESPACE || process.env.RATE_LIMIT_NAMESPACE,
    ),
    urlTtlSeconds: parseBoundedTtl(
      process.env.VIDEO_PLAYBACK_URL_CACHE_TTL_SECONDS,
      DEFAULT_PLAYBACK_URL_CACHE_TTL_SECONDS,
      MIN_PLAYBACK_URL_CACHE_TTL_SECONDS,
      MAX_PLAYBACK_URL_CACHE_TTL_SECONDS,
    ),
    playlistTtlSeconds: parseBoundedTtl(
      process.env.VIDEO_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS,
      DEFAULT_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS,
      MIN_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS,
      MAX_PLAYBACK_PLAYLIST_CACHE_TTL_SECONDS,
    ),
    timeoutMs: parseBoundedMs(
      process.env.VIDEO_PLAYBACK_REDIS_TIMEOUT_MS,
      DEFAULT_PLAYBACK_REDIS_TIMEOUT_MS,
      MIN_PLAYBACK_REDIS_TIMEOUT_MS,
      MAX_PLAYBACK_REDIS_TIMEOUT_MS,
    ),
    cooldownMs: parseBoundedMs(
      process.env.VIDEO_PLAYBACK_REDIS_COOLDOWN_MS,
      DEFAULT_PLAYBACK_REDIS_COOLDOWN_MS,
      MIN_PLAYBACK_REDIS_COOLDOWN_MS,
      MAX_PLAYBACK_REDIS_COOLDOWN_MS,
    ),
  };
}

/**
 * Computes the minimum remaining SAS validity margin required before reusing
 * or caching a signed playback URL.
 */
export function playbackSasMinRemainingSeconds(
  sasTtlSeconds: number,
  minRemainingOverride?: number,
): number {
  const base =
    !Number.isFinite(sasTtlSeconds) || sasTtlSeconds <= 0
      ? 60
      : Math.min(60, Math.max(15, Math.floor(sasTtlSeconds / 2)));
  if (
    minRemainingOverride !== undefined &&
    Number.isFinite(minRemainingOverride) &&
    minRemainingOverride > base
  ) {
    return Math.ceil(minRemainingOverride);
  }
  return base;
}

/**
 * Computes a strictly bounded Redis TTL for a signed playback URL so cached
 * URLs never outlive the SAS expiry minus the required remaining validity margin.
 * Returns 0 (bypass cache) if the SAS lifetime cannot safely satisfy the margin.
 */
export function computeSafePlaybackUrlCacheTtl(
  configuredTtlSeconds: number,
  sasTtlSeconds: number,
  minRemainingOverride?: number,
): number {
  if (configuredTtlSeconds <= 0 || !Number.isFinite(sasTtlSeconds) || sasTtlSeconds <= 0) {
    return 0;
  }
  const minRemaining = playbackSasMinRemainingSeconds(sasTtlSeconds, minRemainingOverride);
  const maxSafeTtl = Math.floor(sasTtlSeconds - minRemaining);
  if (maxSafeTtl < 1) return 0;
  return Math.min(configuredTtlSeconds, MAX_PLAYBACK_URL_CACHE_TTL_SECONDS, maxSafeTtl);
}

async function redisCommand(
  args: (string | number)[],
  cfg: PlaybackCacheConfig,
  options?: { nowMs?: number; bypassCircuit?: boolean },
): Promise<{ ok: true; result: string | number | null } | { ok: false }> {
  const creds = redisCredentials();
  if (!creds) return { ok: false };
  const nowMs = options?.nowMs ?? Date.now();
  if (!options?.bypassCircuit && nowMs < circuitOpenUntilMs) {
    return { ok: false };
  }
  try {
    const response = await fetch(creds.url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + creds.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) {
      circuitOpenUntilMs = nowMs + cfg.cooldownMs;
      return { ok: false };
    }
    const data = (await response.json()) as { error?: unknown; result?: string | number | null };
    if (data.error || !("result" in data)) {
      circuitOpenUntilMs = nowMs + cfg.cooldownMs;
      return { ok: false };
    }
    circuitOpenUntilMs = 0;
    return { ok: true, result: data.result ?? null };
  } catch {
    circuitOpenUntilMs = nowMs + cfg.cooldownMs;
    return { ok: false };
  }
}

function versionKey(namespace: string, uploadId: string): string {
  return `${namespace}:playback:ver:v1:${uploadId}`;
}

export interface PlaybackUrlCacheParams {
  uploadId: string;
  uploadFingerprint: string;
  invalidationVersion: string;
  accountName: string;
  containerName: string;
  endpointSuffix: string;
  blobName: string;
  contentType: string;
  cdnEndpoint?: string;
  stripContainer: boolean;
  cacheControl: string;
  sasTtlSeconds: number;
  minRemainingSeconds?: number;
}

function urlKey(namespace: string, params: PlaybackUrlCacheParams): string {
  return (
    `${namespace}:playback:url:v2:` +
    digest(
      [
        params.uploadId,
        params.uploadFingerprint,
        params.invalidationVersion,
        params.accountName,
        params.containerName,
        params.endpointSuffix,
        params.blobName,
        params.contentType,
        params.cdnEndpoint ?? "",
        params.stripContainer ? "1" : "0",
        params.cacheControl,
        String(params.sasTtlSeconds),
        String(params.minRemainingSeconds ?? ""),
      ].join("|"),
    )
  );
}

export interface PlaybackPlaylistCacheParams {
  uploadId: string;
  uploadFingerprint: string;
  invalidationVersion: string;
  stream: "master" | "playlist";
  height?: number;
  studentId?: string;
}

function playlistKey(namespace: string, params: PlaybackPlaylistCacheParams): string {
  return (
    `${namespace}:playback:m3u8:v2:` +
    digest(
      [
        params.uploadId,
        params.uploadFingerprint,
        params.invalidationVersion,
        params.stream,
        params.height !== undefined ? String(params.height) : "",
        params.studentId ?? "",
      ].join("|"),
    )
  );
}

export function playbackUploadFingerprint(
  upload: Pick<
    VideoUploadEntity,
    | "status"
    | "etag"
    | "storageAccount"
    | "containerName"
    | "courseId"
    | "batchId"
    | "weekNumber"
    | "tutorId"
    | "ownerUserId"
    | "uploadedByAdmin"
    | "blobName"
    | "contentType"
    | "renditions"
  >,
): string {
  const renditionsSig = (upload.renditions || [])
    .map(
      (r) =>
        `${r.height}:${r.bandwidth}:${r.size}:${r.ranges.map(([t, b]) => `${t}@${b}`).join(";")}`,
    )
    .join(",");
  return digest(
    [
      upload.status,
      upload.etag ?? "",
      upload.storageAccount,
      upload.containerName,
      upload.courseId,
      upload.batchId ?? "",
      String(upload.weekNumber),
      upload.tutorId ?? "",
      upload.ownerUserId,
      upload.uploadedByAdmin ? "1" : "0",
      upload.blobName,
      upload.contentType,
      renditionsSig,
    ].join("|"),
  ).slice(0, 32);
}

/**
 * Reads the per-upload invalidation version token. Returns null when Redis is
 * disabled, unavailable, or circuit-open (callers should bypass cache on null
 * so an unverified version never serves stale URLs or playlists).
 */
export async function getPlaybackInvalidationVersion(
  uploadId: string,
  nowMs = Date.now(),
): Promise<string | null> {
  const cfg = getPlaybackCacheConfig();
  if (!cfg.enabled) return null;
  const reply = await redisCommand(["GET", versionKey(cfg.namespace, uploadId)], cfg, { nowMs });
  if (!reply.ok) return null;
  return typeof reply.result === "string" && reply.result.length > 0 ? reply.result : "0";
}

function isValidCachedPlaybackUrl(
  parsed: CachedPlaybackUrl,
  expectedCacheControl: string,
  minRemainingSeconds: number,
  nowMs: number,
): boolean {
  if (
    !parsed ||
    typeof parsed.url !== "string" ||
    !parsed.url.startsWith("https://") ||
    !Number.isFinite(parsed.expiresAtMs) ||
    typeof parsed.viaCdn !== "boolean" ||
    parsed.cacheControl !== expectedCacheControl
  ) {
    return false;
  }
  if (parsed.expiresAtMs - nowMs < minRemainingSeconds * 1000) {
    return false;
  }
  try {
    const url = new URL(parsed.url);
    if (url.protocol !== "https:" || url.searchParams.get("sp") !== "r") return false;
    const seMs = Date.parse(url.searchParams.get("se") || "");
    if (!Number.isFinite(seMs) || Math.abs(seMs - parsed.expiresAtMs) > 2000) return false;
    if (seMs - nowMs < minRemainingSeconds * 1000) return false;
    return true;
  } catch {
    return false;
  }
}

export async function getCachedPlaybackUrl(
  params: PlaybackUrlCacheParams,
  nowMs = Date.now(),
): Promise<ProtectedPlaybackTarget | null> {
  const cfg = getPlaybackCacheConfig();
  const safeTtl = computeSafePlaybackUrlCacheTtl(
    cfg.urlTtlSeconds,
    params.sasTtlSeconds,
    params.minRemainingSeconds,
  );
  if (!cfg.enabled || safeTtl < 1) return null;
  const reply = await redisCommand(["GET", urlKey(cfg.namespace, params)], cfg, { nowMs });
  if (!reply.ok || typeof reply.result !== "string") return null;
  try {
    const parsed = JSON.parse(reply.result) as CachedPlaybackUrl;
    const minRemaining = playbackSasMinRemainingSeconds(
      params.sasTtlSeconds,
      params.minRemainingSeconds,
    );
    if (!isValidCachedPlaybackUrl(parsed, params.cacheControl, minRemaining, nowMs)) {
      return null;
    }
    return {
      url: parsed.url,
      expiresAt: new Date(parsed.expiresAtMs),
      viaCdn: parsed.viaCdn,
      cacheControl: parsed.cacheControl,
    };
  } catch {
    return null;
  }
}

export async function setCachedPlaybackUrl(
  params: PlaybackUrlCacheParams,
  target: ProtectedPlaybackTarget,
  nowMs = Date.now(),
): Promise<void> {
  const cfg = getPlaybackCacheConfig();
  const safeTtl = computeSafePlaybackUrlCacheTtl(
    cfg.urlTtlSeconds,
    params.sasTtlSeconds,
    params.minRemainingSeconds,
  );
  if (!cfg.enabled || safeTtl < 1) return;
  const minRemaining = playbackSasMinRemainingSeconds(
    params.sasTtlSeconds,
    params.minRemainingSeconds,
  );
  const remainingUsableSeconds = Math.floor((target.expiresAt.getTime() - nowMs) / 1000) - minRemaining;
  const exSeconds = Math.min(safeTtl, remainingUsableSeconds);
  if (exSeconds < 1) return;
  const payload: CachedPlaybackUrl = {
    url: target.url,
    expiresAtMs: target.expiresAt.getTime(),
    viaCdn: target.viaCdn,
    cacheControl: target.cacheControl,
  };
  await redisCommand(
    ["SET", urlKey(cfg.namespace, params), JSON.stringify(payload), "EX", exSeconds],
    cfg,
    { nowMs },
  );
}

export async function getCachedPlaybackPlaylist(
  params: PlaybackPlaylistCacheParams,
  nowMs = Date.now(),
): Promise<string | null> {
  const cfg = getPlaybackCacheConfig();
  if (!cfg.enabled || cfg.playlistTtlSeconds <= 0) return null;
  const reply = await redisCommand(["GET", playlistKey(cfg.namespace, params)], cfg, { nowMs });
  if (!reply.ok || typeof reply.result !== "string") return null;
  try {
    const parsed = JSON.parse(reply.result) as CachedPlaybackPlaylist;
    if (
      typeof parsed?.body === "string" &&
      parsed.body.startsWith("#EXTM3U") &&
      Number.isFinite(parsed.cachedAtMs) &&
      nowMs - parsed.cachedAtMs <= cfg.playlistTtlSeconds * 1000
    ) {
      return parsed.body;
    }
    return null;
  } catch {
    return null;
  }
}

export async function setCachedPlaybackPlaylist(
  params: PlaybackPlaylistCacheParams,
  body: string,
  nowMs = Date.now(),
): Promise<void> {
  const cfg = getPlaybackCacheConfig();
  if (!cfg.enabled || cfg.playlistTtlSeconds <= 0 || !body.startsWith("#EXTM3U")) return;
  const payload: CachedPlaybackPlaylist = { body, cachedAtMs: nowMs };
  await redisCommand(
    ["SET", playlistKey(cfg.namespace, params), JSON.stringify(payload), "EX", cfg.playlistTtlSeconds],
    cfg,
    { nowMs },
  );
}

/**
 * Rotates the per-upload invalidation version token in Redis (with bounded TTL
 * >= max cache TTL) so all previously cached URL and HLS playlist keys for this
 * recording are immediately orphaned without needing Redis SCAN/KEYS. Because
 * recording metadata and authorization are always read live from MongoDB,
 * unpublish/delete/revocation remains immediate even if Redis is unreachable.
 */
export async function invalidatePlaybackCache(uploadId: string, nowMs = Date.now()): Promise<void> {
  const cfg = getPlaybackCacheConfig();
  if (!cfg.enabled) return;
  const nextVersion = randomUUID();
  await redisCommand(
    ["SET", versionKey(cfg.namespace, uploadId), nextVersion, "EX", PLAYBACK_INVALIDATION_EPOCH_TTL_SECONDS],
    cfg,
    { nowMs, bypassCircuit: true },
  );
}
