import { generateBlobSas, type AzureBlobConfig } from "./video-storage";

export const DEFAULT_PLAYBACK_SAS_TTL_SECONDS = 900;
export const DEFAULT_PLAYBACK_CACHE_CONTROL = "private, no-store";

export interface VideoCdnConfig {
  endpoint?: string;
  stripContainer: boolean;
  playbackTtlSeconds: number;
  cacheControl: string;
}

export interface ProtectedPlaybackTarget {
  url: string;
  expiresAt: Date;
  viaCdn: boolean;
  cacheControl: string;
}

export interface CdnValidationCheck {
  name: string;
  ok: boolean;
  status?: number;
  detail: string;
}

export interface CdnValidationReport {
  ok: boolean;
  endpoint: string;
  viaCdn: boolean;
  checks: CdnValidationCheck[];
}

export function getVideoCdnConfig(): VideoCdnConfig {
  const rawEndpoint = process.env.AZURE_VIDEO_CDN_ENDPOINT?.trim();
  let endpoint: string | undefined;

  if (rawEndpoint) {
    let parsed: URL;
    try {
      parsed = new URL(rawEndpoint);
    } catch {
      throw new Error("AZURE_VIDEO_CDN_ENDPOINT must be a valid HTTPS URL.");
    }
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      rawEndpoint.includes("..") ||
      parsed.pathname.split("/").includes("..")
    ) {
      throw new Error(
        "AZURE_VIDEO_CDN_ENDPOINT must be an HTTPS URL without credentials, query parameters, fragments, or '..' segments."
      );
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    endpoint = `${parsed.origin}${cleanPath}`;
  }

  const stripContainer = process.env.AZURE_VIDEO_CDN_STRIP_CONTAINER?.trim() === "true";

  const rawTtl = process.env.VIDEO_PLAYBACK_SAS_TTL_SECONDS?.trim();
  let playbackTtlSeconds = DEFAULT_PLAYBACK_SAS_TTL_SECONDS;
  if (rawTtl) {
    if (!/^\d+$/.test(rawTtl)) {
      throw new Error("VIDEO_PLAYBACK_SAS_TTL_SECONDS must be an integer between 60 and 7200.");
    }
    const parsedTtl = Number(rawTtl);
    if (!Number.isInteger(parsedTtl) || parsedTtl < 60 || parsedTtl > 7200) {
      throw new Error("VIDEO_PLAYBACK_SAS_TTL_SECONDS must be an integer between 60 and 7200.");
    }
    playbackTtlSeconds = parsedTtl;
  }

  const cacheControl = process.env.VIDEO_PLAYBACK_CACHE_CONTROL?.trim() || DEFAULT_PLAYBACK_CACHE_CONTROL;
  if (/\b(public|s-maxage)\b/i.test(cacheControl) || !/\b(private|no-store)\b/i.test(cacheControl)) {
    throw new Error(
      "VIDEO_PLAYBACK_CACHE_CONTROL must require private/no-store caching and forbid public or shared CDN caches."
    );
  }

  return {
    endpoint,
    stripContainer,
    playbackTtlSeconds,
    cacheControl,
  };
}

export function buildProtectedPlaybackUrl(
  config: AzureBlobConfig,
  blobName: string,
  contentType: string,
  now = new Date()
): ProtectedPlaybackTarget {
  const cdn = getVideoCdnConfig();
  const expiresAt = new Date(now.getTime() + cdn.playbackTtlSeconds * 1000);
  const url = generateBlobSas(config, blobName, "r", expiresAt, {
    cacheControl: cdn.cacheControl,
    contentType,
    contentDisposition: "inline",
    baseUrl: cdn.endpoint,
    stripContainer: cdn.stripContainer,
  });

  return {
    url,
    expiresAt,
    viaCdn: Boolean(cdn.endpoint),
    cacheControl: cdn.cacheControl,
  };
}

function mutateSasSignature(sig: string): string {
  if (!sig) return "invalid-signature";
  const replacementChar = sig[0] === "A" ? "B" : "A";
  return replacementChar + sig.slice(1);
}

async function cancelBody(res: Response) {
  await res.body?.cancel().catch(() => undefined);
}

async function isAnonymousDenied(res: Response): Promise<boolean> {
  if ([401, 403, 404].includes(res.status)) {
    await cancelBody(res);
    return true;
  }
  if (res.status === 409) {
    if (res.headers.get("x-ms-error-code") === "PublicAccessNotPermitted") {
      await cancelBody(res);
      return true;
    }
    const text = (await res.text().catch(() => "")).slice(0, 1024);
    return text.includes("PublicAccessNotPermitted");
  }
  await cancelBody(res);
  return false;
}

export async function validateCdnPlaybackEndpoint(params: {
  config: AzureBlobConfig;
  blobName: string;
  contentType?: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<CdnValidationReport> {
  const contentType = params.contentType || "video/mp4";
  const fetchImpl = params.fetchImpl ?? fetch;
  const now = params.now ?? new Date();
  const cdn = getVideoCdnConfig();
  const playback = buildProtectedPlaybackUrl(params.config, params.blobName, contentType, now);
  const parsedPlayback = new URL(playback.url);
  const redactedEndpoint = `${parsedPlayback.origin}${parsedPlayback.pathname}`;
  const checks: CdnValidationCheck[] = [];

  // 1. URL & SAS policy check
  const sp = parsedPlayback.searchParams.get("sp");
  const spr = parsedPlayback.searchParams.get("spr");
  const rscc = parsedPlayback.searchParams.get("rscc") || "";
  const rsct = parsedPlayback.searchParams.get("rsct");
  const rscd = parsedPlayback.searchParams.get("rscd");
  const se = parsedPlayback.searchParams.get("se") || "";
  const ttlRemainingMs = Date.parse(se) - now.getTime();
  const policyOk =
    parsedPlayback.protocol === "https:" &&
    sp === "r" &&
    spr === "https" &&
    /\bprivate\b/i.test(rscc) &&
    /\bno-store\b/i.test(rscc) &&
    rsct === contentType &&
    rscd === "inline" &&
    Number.isFinite(ttlRemainingMs) &&
    ttlRemainingMs > 0 &&
    ttlRemainingMs <= cdn.playbackTtlSeconds * 1000;

  checks.push({
    name: "url_and_sas_policy",
    ok: policyOk,
    detail: policyOk
      ? `Read-only HTTPS SAS issued (${cdn.playbackTtlSeconds}s TTL, rscc="${rscc}", rsct="${rsct}").`
      : `Invalid SAS policy (sp=${sp}, spr=${spr}, rscc=${rscc}, rsct=${rsct}, ttlMs=${ttlRemainingMs}).`,
  });

  // 2. Anonymous request must be denied
  try {
    const anonRes = await fetchImpl(redactedEndpoint, { method: "GET", redirect: "error", cache: "no-store" });
    const ok = await isAnonymousDenied(anonRes);
    checks.push({
      name: "anonymous_denied",
      ok,
      status: anonRes.status,
      detail: ok ? `Anonymous request denied with HTTP ${anonRes.status}.` : `Unexpected HTTP ${anonRes.status} for anonymous request.`,
    });
  } catch (err) {
    checks.push({
      name: "anonymous_denied",
      ok: false,
      detail: err instanceof Error ? err.message : "Anonymous check failed.",
    });
  }

  // 3. Tampered signature must be denied
  try {
    const tampered = new URL(playback.url);
    tampered.searchParams.set("sig", mutateSasSignature(tampered.searchParams.get("sig") || ""));
    const tamperedRes = await fetchImpl(tampered.toString(), { method: "GET", redirect: "error", cache: "no-store" });
    await cancelBody(tamperedRes);
    const ok = tamperedRes.status === 401 || tamperedRes.status === 403;
    checks.push({
      name: "tampered_signature_denied",
      ok,
      status: tamperedRes.status,
      detail: ok ? `Tampered SAS signature denied with HTTP ${tamperedRes.status}.` : `Unexpected HTTP ${tamperedRes.status} for tampered signature.`,
    });
  } catch (err) {
    checks.push({
      name: "tampered_signature_denied",
      ok: false,
      detail: err instanceof Error ? err.message : "Tampered signature check failed.",
    });
  }

  // 4. Create-only (30-min upload) SAS must not permit playback reads
  try {
    const createOnlyUrl = generateBlobSas(
      params.config,
      params.blobName,
      "c",
      new Date(now.getTime() + 30 * 60_000),
      { baseUrl: cdn.endpoint, stripContainer: cdn.stripContainer }
    );
    const createRes = await fetchImpl(createOnlyUrl, { method: "GET", redirect: "error", cache: "no-store" });
    await cancelBody(createRes);
    const ok = createRes.status === 401 || createRes.status === 403;
    checks.push({
      name: "create_only_sas_denied",
      ok,
      status: createRes.status,
      detail: ok ? `Create-only (sp=c) SAS denied on GET with HTTP ${createRes.status}.` : `Unexpected HTTP ${createRes.status} for sp=c SAS GET.`,
    });
  } catch (err) {
    checks.push({
      name: "create_only_sas_denied",
      ok: false,
      detail: err instanceof Error ? err.message : "Create-only SAS check failed.",
    });
  }

  // 5. Expired read SAS must be denied
  try {
    const expiredUrl = generateBlobSas(
      params.config,
      params.blobName,
      "r",
      new Date(now.getTime() - 10 * 60_000),
      {
        cacheControl: cdn.cacheControl,
        contentType,
        contentDisposition: "inline",
        baseUrl: cdn.endpoint,
        stripContainer: cdn.stripContainer,
      }
    );
    const expiredRes = await fetchImpl(expiredUrl, { method: "GET", redirect: "error", cache: "no-store" });
    await cancelBody(expiredRes);
    const ok = expiredRes.status === 401 || expiredRes.status === 403;
    checks.push({
      name: "expired_sas_denied",
      ok,
      status: expiredRes.status,
      detail: ok ? `Expired read SAS denied with HTTP ${expiredRes.status}.` : `Unexpected HTTP ${expiredRes.status} for expired SAS.`,
    });
  } catch (err) {
    checks.push({
      name: "expired_sas_denied",
      ok: false,
      detail: err instanceof Error ? err.message : "Expired SAS check failed.",
    });
  }

  // 6. Byte-range seeking & private no-store cache headers
  try {
    const firstRes = await fetchImpl(playback.url, {
      method: "GET",
      headers: { Range: "bytes=0-63" },
      redirect: "error",
      cache: "no-store",
    });
    const firstBytes = new Uint8Array(await firstRes.arrayBuffer());
    const acceptRanges = (firstRes.headers.get("accept-ranges") || "").toLowerCase();
    const contentRange = firstRes.headers.get("content-range") || "";
    const resContentType = (firstRes.headers.get("content-type") || "").toLowerCase();
    const resCacheControl = firstRes.headers.get("cache-control") || "";

    const rangeMatch = /^bytes 0-(\d+)\/(\d+)$/.exec(contentRange);
    const firstEnd = rangeMatch ? Number(rangeMatch[1]) : -1;
    const totalBytes = rangeMatch ? Number(rangeMatch[2]) : -1;
    const expectedFirstLen = firstEnd >= 0 ? firstEnd + 1 : -1;

    const cacheOk =
      /\bprivate\b/i.test(resCacheControl) &&
      /\bno-store\b/i.test(resCacheControl) &&
      !/\b(public|s-maxage)\b/i.test(resCacheControl);
    const firstOk =
      firstRes.status === 206 &&
      acceptRanges.includes("bytes") &&
      Boolean(rangeMatch) &&
      firstBytes.byteLength === expectedFirstLen &&
      resContentType.startsWith(contentType.toLowerCase()) &&
      cacheOk;

    let secondOk = true;
    let secondDetail = "";
    if (firstOk && totalBytes >= 128) {
      const secondRes = await fetchImpl(playback.url, {
        method: "GET",
        headers: { Range: "bytes=64-127" },
        redirect: "error",
        cache: "no-store",
      });
      const secondBytes = new Uint8Array(await secondRes.arrayBuffer());
      const secondRange = secondRes.headers.get("content-range") || "";
      secondOk =
        secondRes.status === 206 &&
        secondRange === `bytes 64-127/${totalBytes}` &&
        secondBytes.byteLength === 64;
      secondDetail = secondOk
        ? `Mid-file seek bytes=64-127/${totalBytes} returned 206 (${secondBytes.byteLength}B).`
        : `Mid-file seek failed (status=${secondRes.status}, content-range="${secondRange}", bytes=${secondBytes.byteLength}).`;
    }

    const ok = firstOk && secondOk;
    checks.push({
      name: "range_seeking_and_cache_headers",
      ok,
      status: firstRes.status,
      detail: ok
        ? `Range 0-${firstEnd}/${totalBytes} returned 206 (${firstBytes.byteLength}B), Cache-Control="${resCacheControl}". ${secondDetail}`.trim()
        : `Range/cache validation failed (status=${firstRes.status}, accept-ranges="${acceptRanges}", content-range="${contentRange}", bytes=${firstBytes.byteLength}, content-type="${resContentType}", cache-control="${resCacheControl}"). ${secondDetail}`.trim(),
    });
  } catch (err) {
    checks.push({
      name: "range_seeking_and_cache_headers",
      ok: false,
      detail: err instanceof Error ? err.message : "Range seeking check failed.",
    });
  }

  // 7. Post-warm anonymous check: ensure valid range fetches did NOT poison a public CDN cache
  try {
    const postWarmRes = await fetchImpl(redactedEndpoint, { method: "GET", redirect: "error", cache: "no-store" });
    const ok = await isAnonymousDenied(postWarmRes);
    checks.push({
      name: "post_warm_anonymous_denied",
      ok,
      status: postWarmRes.status,
      detail: ok
        ? `Post-warm anonymous request still denied with HTTP ${postWarmRes.status}.`
        : `CDN served HTTP ${postWarmRes.status} to an unauthenticated request after a valid playback fetch!`,
    });
  } catch (err) {
    checks.push({
      name: "post_warm_anonymous_denied",
      ok: false,
      detail: err instanceof Error ? err.message : "Post-warm anonymous check failed.",
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    endpoint: redactedEndpoint,
    viaCdn: playback.viaCdn,
    checks,
  };
}
