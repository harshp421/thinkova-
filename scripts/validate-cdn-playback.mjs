import { createHmac } from "node:crypto";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";

const { values } = parseArgs({
  options: {
    blob: { type: "string" },
    "content-type": { type: "string" },
    cdn: { type: "string" },
    "strip-container": { type: "boolean" },
    "require-cdn": { type: "boolean" },
    "load-requests": { type: "string" },
    concurrency: { type: "string" },
  },
});

nextEnv.loadEnvConfig(fileURLToPath(new URL("../backend", import.meta.url)));

if (values.cdn) process.env.AZURE_VIDEO_CDN_ENDPOINT = values.cdn;
if (values["strip-container"]) process.env.AZURE_VIDEO_CDN_STRIP_CONTAINER = "true";

function getAzureBlobConfig() {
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

function getVideoCdnConfig() {
  const rawEndpoint = process.env.AZURE_VIDEO_CDN_ENDPOINT?.trim();
  let endpoint;
  if (rawEndpoint) {
    const parsed = new URL(rawEndpoint);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      rawEndpoint.includes("..") ||
      parsed.pathname.split("/").includes("..")
    ) {
      throw new Error("AZURE_VIDEO_CDN_ENDPOINT must be a clean HTTPS URL without credentials, query, fragment, or '..'.");
    }
    endpoint = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  }

  const stripContainer = process.env.AZURE_VIDEO_CDN_STRIP_CONTAINER?.trim() === "true";
  const playbackTtlSeconds = 1800;
  const cacheControl = process.env.VIDEO_PLAYBACK_CACHE_CONTROL?.trim() || "private, no-store";
  if (/\b(public|s-maxage)\b/i.test(cacheControl) || !/\b(private|no-store)\b/i.test(cacheControl)) {
    throw new Error("VIDEO_PLAYBACK_CACHE_CONTROL must require private/no-store and forbid public/s-maxage.");
  }

  return { endpoint, stripContainer, playbackTtlSeconds, cacheControl };
}

function generateBlobSas(config, blobName, permissions, expiresAt, options = {}) {
  const now = new Date();
  const start = new Date(now.getTime() - 5 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const expiry = expiresAt.toISOString().replace(/\.\d{3}Z$/, "Z");
  const version = "2021-12-02";
  const normalizedBlobName = blobName.replace(/^\/+/, "");
  const canonicalizedResource = `/blob/${config.accountName}/${config.containerName}/${normalizedBlobName}`;
  const rscc = options.cacheControl?.trim() ?? "";
  const rscd = options.contentDisposition?.trim() ?? "";
  const rsct = options.contentType?.trim() ?? "";

  const stringToSign = [
    permissions,
    start,
    expiry,
    canonicalizedResource,
    "",
    "",
    "https",
    version,
    "b",
    "",
    "",
    rscc,
    rscd,
    "",
    "",
    rsct,
  ].join("\n");

  const sig = createHmac("sha256", Buffer.from(config.accountKey, "base64"))
    .update(stringToSign, "utf-8")
    .digest("base64");

  const query = new URLSearchParams({ sv: version, sr: "b", sp: permissions, st: start, se: expiry, spr: "https", sig });
  if (rscc) query.set("rscc", rscc);
  if (rscd) query.set("rscd", rscd);
  if (rsct) query.set("rsct", rsct);

  let originBase = `https://${config.accountName}.blob.${config.endpointSuffix}`;
  if (options.baseUrl) {
    const parsed = new URL(options.baseUrl);
    originBase = `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  }
  const resourcePath = options.baseUrl && options.stripContainer
    ? `/${normalizedBlobName}`
    : `/${config.containerName}/${normalizedBlobName}`;
  return `${originBase}${resourcePath}?${query.toString()}`;
}

async function cancelBody(res) {
  await res.body?.cancel().catch(() => undefined);
}

async function isAnonymousDenied(res) {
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

async function main() {
  const blobName = values.blob?.trim();
  const requestCount = Number(values["load-requests"] ?? 0);
  const concurrency = Number(values.concurrency ?? 4);
  if (!Number.isInteger(requestCount) || requestCount < 0 || requestCount > 128 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new Error("Use 0–128 load requests and concurrency 1–8.");
  }
  if (!blobName) {
    throw new Error("Usage: node scripts/validate-cdn-playback.mjs --blob <course/week-1/uuid.mp4> [--cdn https://...] [--require-cdn] [--load-requests 24 --concurrency 4]");
  }
  const contentType = values["content-type"]?.trim() || "video/mp4";
  const config = getAzureBlobConfig();
  if (!config) throw new Error("Azure Blob Storage credentials are not configured.");
  if (config.isPublicContainer) throw new Error("AZURE_STORAGE_PUBLIC must remain false for protected playback.");

  const cdn = getVideoCdnConfig();
  if (values["require-cdn"] && !cdn.endpoint) {
    throw new Error("Set AZURE_VIDEO_CDN_ENDPOINT to test the CDN edge.");
  }
  const now = new Date();
  const expiresAt = new Date(now.getTime() + cdn.playbackTtlSeconds * 1000);
  const playbackUrl = generateBlobSas(config, blobName, "r", expiresAt, {
    cacheControl: cdn.cacheControl,
    contentType,
    contentDisposition: "inline",
    baseUrl: cdn.endpoint,
    stripContainer: cdn.stripContainer,
  });
  const parsedPlayback = new URL(playbackUrl);
  const redactedEndpoint = `${parsedPlayback.origin}${parsedPlayback.pathname}`;
  const checks = [];

  const sp = parsedPlayback.searchParams.get("sp");
  const spr = parsedPlayback.searchParams.get("spr");
  const rscc = parsedPlayback.searchParams.get("rscc") || "";
  const rsct = parsedPlayback.searchParams.get("rsct");
  const rscd = parsedPlayback.searchParams.get("rscd");
  const ttlMs = Date.parse(parsedPlayback.searchParams.get("se") || "") - now.getTime();
  const policyOk =
    parsedPlayback.protocol === "https:" &&
    sp === "r" &&
    spr === "https" &&
    /\bprivate\b/i.test(rscc) &&
    /\bno-store\b/i.test(rscc) &&
    rsct === contentType &&
    rscd === "inline" &&
    Number.isFinite(ttlMs) &&
    ttlMs > 0 &&
    ttlMs <= cdn.playbackTtlSeconds * 1000;
  checks.push({
    name: "url_and_sas_policy",
    ok: policyOk,
    detail: policyOk
      ? `Read-only HTTPS SAS policy verified (${cdn.playbackTtlSeconds}s TTL, rscc="${rscc}").`
      : "SAS policy parameters did not match protected playback policy.",
  });

  const probeAnonymous = async (name) => {
    try {
      const res = await fetch(redactedEndpoint, { method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const ok = await isAnonymousDenied(res);
      checks.push({ name, ok, status: res.status, detail: ok ? `Denied as expected (${res.status}).` : `Unexpected status ${res.status}.` });
    } catch (err) {
      checks.push({ name, ok: false, detail: err instanceof Error ? err.message : "Probe request failed." });
    }
  };
  const probeStatus = async (name, url, allowSet) => {
    try {
      const res = await fetch(url, { method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
      await cancelBody(res);
      const ok = allowSet.has(res.status);
      checks.push({ name, ok, status: res.status, detail: ok ? `Denied as expected (${res.status}).` : `Unexpected status ${res.status}.` });
    } catch (err) {
      checks.push({ name, ok: false, detail: err instanceof Error ? err.message : "Probe request failed." });
    }
  };

  await probeAnonymous("anonymous_denied");

  const tampered = new URL(playbackUrl);
  const origSig = tampered.searchParams.get("sig") || "";
  tampered.searchParams.set("sig", (origSig[0] === "A" ? "B" : "A") + origSig.slice(1));
  await probeStatus("tampered_signature_denied", tampered.toString(), new Set([401, 403]));

  const createOnlyUrl = generateBlobSas(config, blobName, "c", new Date(now.getTime() + 30 * 60_000), {
    baseUrl: cdn.endpoint,
    stripContainer: cdn.stripContainer,
  });
  await probeStatus("create_only_sas_denied", createOnlyUrl, new Set([401, 403]));

  const expiredUrl = generateBlobSas(config, blobName, "r", new Date(now.getTime() - 10 * 60_000), {
    cacheControl: cdn.cacheControl,
    contentType,
    contentDisposition: "inline",
    baseUrl: cdn.endpoint,
    stripContainer: cdn.stripContainer,
  });
  await probeStatus("expired_sas_denied", expiredUrl, new Set([401, 403]));

  let blobSize;
  try {
    const first = await fetch(playbackUrl, {
      method: "GET",
      headers: { Range: "bytes=0-63" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    const bytes = new Uint8Array(await first.arrayBuffer());
    const acceptRanges = (first.headers.get("accept-ranges") || "").toLowerCase();
    const contentRange = first.headers.get("content-range") || "";
    const resType = (first.headers.get("content-type") || "").toLowerCase();
    const resCache = first.headers.get("cache-control") || "";
    const match = /^bytes 0-(\d+)\/(\d+)$/.exec(contentRange);
    const totalBytes = match ? Number(match[2]) : -1;
    const expectedLen = match ? Number(match[1]) + 1 : -1;
    const cacheOk = /\bprivate\b/i.test(resCache) && /\bno-store\b/i.test(resCache) && !/\b(public|s-maxage)\b/i.test(resCache);
    const firstOk = first.status === 206 && acceptRanges.includes("bytes") && Boolean(match) && bytes.byteLength === expectedLen && resType.startsWith(contentType.toLowerCase()) && cacheOk;
    let secondOk = true;
    if (firstOk && totalBytes >= 128) {
      const second = await fetch(playbackUrl, {
        method: "GET",
        headers: { Range: "bytes=64-127" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      const secondBytes = new Uint8Array(await second.arrayBuffer());
      secondOk = second.status === 206 && second.headers.get("content-range") === `bytes 64-127/${totalBytes}` && secondBytes.byteLength === 64;
    }
    const ok = firstOk && secondOk;
    if (ok) blobSize = totalBytes;
    checks.push({
      name: "range_seeking_and_cache_headers",
      ok,
      status: first.status,
      detail: ok ? `Verified 206 byte-range seeking and Cache-Control="${resCache}".` : `Range/cache check failed (status=${first.status}, content-range="${contentRange}", cache-control="${resCache}").`,
    });
  } catch (err) {
    checks.push({ name: "range_seeking_and_cache_headers", ok: false, detail: err instanceof Error ? err.message : "Range probe failed." });
  }

  if (requestCount && checks.every(check => check.ok)) {
    const durations = [];
    const startedAt = performance.now();
    const payloadBytes = Math.min(blobSize, 64 * 1024);
    const lastOffset = blobSize - payloadBytes;
    let next = 0;
    let passed = 0;
    const statuses = {};
    await Promise.all(Array.from({ length: Math.min(concurrency, requestCount) }, async () => {
      while (next < requestCount) {
        const index = next++;
        const start = Math.floor(lastOffset * index / Math.max(1, requestCount - 1));
        const end = start + payloadBytes - 1;
        const requestStarted = performance.now();
        try {
          const res = await fetch(playbackUrl, { headers: { Range: `bytes=${start}-${end}` }, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000) });
          statuses[res.status] = (statuses[res.status] ?? 0) + 1;
          const contentRange = res.headers.get("content-range") ?? "";
          const cache = res.headers.get("cache-control") ?? "";
          const valid = res.status === 206 && contentRange === `bytes ${start}-${end}/${blobSize}` && /\bprivate\b/i.test(cache) && /\bno-store\b/i.test(cache) && !/\b(public|s-maxage)\b/i.test(cache);
          if (!valid) await cancelBody(res);
          else if ((await res.arrayBuffer()).byteLength === payloadBytes) {
            passed++;
            durations.push(performance.now() - requestStarted);
          }
        } catch {
          statuses.request_error = (statuses.request_error ?? 0) + 1;
        }
      }
    }));
    durations.sort((a, b) => a - b);
    const percentile = fraction => durations.length ? Math.round(durations[Math.ceil(durations.length * fraction) - 1]) : null;
    checks.push({ name: "parallel_range_load", ok: passed === requestCount, requests: requestCount, concurrency, payloadBytes, passed, statuses, p50Ms: percentile(0.50), p95Ms: percentile(0.95), elapsedMs: Math.round(performance.now() - startedAt) });
  }
  await probeAnonymous("post_warm_anonymous_denied");

  const report = {
    ok: checks.every((c) => c.ok),
    endpoint: redactedEndpoint,
    viaCdn: Boolean(cdn.endpoint),
    checks,
  };
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : "CDN playback validation failed.");
  process.exitCode = 1;
});
