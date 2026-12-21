import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { DashboardError } from "@backend/admin/access";
import { smtpMailer } from "@backend/notifications/smtp";
import { graphMailer } from "@backend/notifications/graph-mailer";
import { getSessionSecret } from "./auth-session";

const lifetime = 300;
const cookie = "thinkova_admin_challenge";
const options = {
  httpOnly: true,
  sameSite: "strict",
  secure: process.env.NODE_ENV === "production",
  path: "/api/auth",
} as const;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const secretToken = () => randomBytes(32).toString("hex");
const proof = (token: string, code: string) =>
  createHmac("sha256", getSessionSecret())
    .update("admin-otp:" + token + ":" + code)
    .digest("hex");

export type Pending = { email: string } & (
  | { kind: "login"; id: string; credential: string }
  | { kind: "invite"; invite: string; fullName: string; passwordHash: string }
);

export async function redis(...args: (string | number)[]) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url?.startsWith("https://") || !token) throw new Error("Redis unavailable");
  const response = await fetch(url, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Redis unavailable");
  const data = await response.json();
  if (data.error || !("result" in data)) throw new Error("Redis unavailable");
  return data.result as string | number | null;
}

export async function throttle(key: string, seconds: number) {
  if (!(await redis("SET", "admin:limit:" + digest(key), "1", "NX", "EX", seconds)))
    throw new DashboardError(429, "Please wait before requesting another email.");
}

export async function mail(to: string, subject: string, html: string) {
  // Bypass the general notification outbox. It retains message bodies.
  const graph = graphMailer.getConfig();
  if (graph) {
    if (!/^[^@\s,;]+@thinkova\.(ai|in)$/i.test(graph.sender))
      throw new DashboardError(503, "Check the Thinkova sender mailbox.");
    await graphMailer.sendEmail({ to, subject, html, saveToSentItems: false });
    return;
  }
  const cfg = smtpMailer.getConfigSummary();
  if (!cfg.configured || !cfg.from || !/@thinkova\.(ai|in)>?$/i.test(cfg.from.trim()))
    throw new DashboardError(503, "Thinkova mail is unavailable.");
  await smtpMailer.sendMail({ to, subject, html });
}

// One key binds the token, account, code proof and attempts to the same expiry.
// HSET on resend and HINCRBY on failure leave the original deadline intact.
const issue = `
redis.call('HSET',KEYS[1],'pending',ARGV[1],'proof',ARGV[2],'tries',0)
redis.call('EXPIRE',KEYS[1],ARGV[3])
return 1`;
const consume = `
local p = redis.call('HGET',KEYS[1],'pending')
if not p then return nil end
if redis.call('HGET',KEYS[1],'proof') ~= ARGV[1] then
  if redis.call('HINCRBY',KEYS[1],'tries',1) >= 5 then redis.call('DEL',KEYS[1]) end
  return nil
end
redis.call('DEL',KEYS[1])
return p`;
const rotate = `
local remaining = redis.call('TTL',KEYS[1])
if remaining < 1 then return nil end
redis.call('HSET',KEYS[1],'proof',ARGV[1])
return remaining`;

function current(req: NextRequest) {
  const token = req.cookies.get(cookie)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw expired();
  return token;
}
function expired() {
  return new DashboardError(401, "Verification expired. Start again.");
}
const key = (token: string) => "admin:otp:" + digest(token);

export async function challenge(pending: Pending | null, req: NextRequest) {
  const token = pending ? secretToken() : current(req);
  const id = key(token);
  const code = String(randomInt(1000000)).padStart(6, "0");
  const record = pending ?? (JSON.parse(String(await redis("HGET", id, "pending"))) as Pending | null);
  if (!record) throw expired();
  await throttle("code:" + record.email, 30);
  const signed = proof(token, code);
  const seconds = pending ? lifetime : Number(await redis("EVAL", rotate, 1, id, signed));
  if (!seconds) throw expired();
  if (pending) await redis("EVAL", issue, 1, id, JSON.stringify(record), signed, lifetime);
  try {
    await mail(
      record.email,
      "Thinkova admin verification",
      "<p>Your Thinkova admin code is <strong>" +
        code +
        "</strong>.</p><p>Valid for up to " +
        seconds +
        " seconds. Do not share this code.</p>",
    );
  } catch {
    await redis("DEL", id);
    throw new DashboardError(503, "Could not send your code. Start again.");
  }
  const remaining = Number(await redis("TTL", id));
  if (remaining < 1) throw expired();
  const response = NextResponse.json(
    { verificationRequired: true, expiresIn: remaining, email: record.email.replace(/^(.).*@/, "$1••••••@") },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
  if (pending) response.cookies.set(cookie, token, { ...options, maxAge: remaining });
  return response;
}

export async function verifyCode(req: NextRequest, code: string): Promise<Pending> {
  const token = current(req);
  const result = await redis("EVAL", consume, 1, key(token), proof(token, code));
  if (!result) throw new DashboardError(401, "Incorrect or expired code. After five attempts, start again.");
  return JSON.parse(String(result));
}

export function clearChallenge(response: NextResponse) {
  response.cookies.set(cookie, "", { ...options, maxAge: 0 });
}

export function verificationError(error: unknown) {
  return NextResponse.json(
    {
      error:
        error instanceof DashboardError ? error.message : "Admin verification unavailable. Please retry.",
    },
    {
      status: error instanceof DashboardError ? error.status : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
