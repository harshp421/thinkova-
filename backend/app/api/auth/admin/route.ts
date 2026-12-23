import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { DashboardError, database, readBody } from "@backend/admin/access";
import { dbManager } from "@backend/database/client";
import { hashPassword } from "@backend/auth/crypto";
import { createSessionToken, setSessionCookie } from "@backend/lib/auth-session";
import {
  challenge,
  clearChallenge,
  digest,
  mail,
  redis,
  throttle,
  verificationError,
  verifyCode,
  type Pending,
} from "@backend/lib/admin-challenge";

const address = z.string().trim().email().max(254).toLowerCase();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("request"), email: address }),
  z.object({
    action: z.literal("accept"),
    email: address,
    fullName: z.string().trim().min(2).max(100),
    password: z.string().trim().min(12).max(256),
    token: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({ action: z.literal("resend") }),
  z.object({ action: z.literal("verify"), code: z.string().regex(/^\d{6}$/) }),
]);

async function activate(pending: Pending) {
  const denied = new DashboardError(403, "Account or invitation has changed. Start again.");
  if (pending.kind === "login") {
    const user = await dbManager.commerce.getUserById(pending.id);
    if (
      !user ||
      user.role !== "SUPER_ADMIN" ||
      user.email !== pending.email ||
      !user.passwordHash ||
      digest(user.passwordHash) !== pending.credential
    )
      throw denied;
    return user;
  }
  const { email, fullName, passwordHash, invite } = pending;
  const used = await redis(
    "EVAL",
    "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
    1,
    "admin:invite:" + digest(email),
    invite,
  );
  if (used !== 1) throw denied;
  const id = "admin_" + digest(email);
  const user = {
    id,
    username: email,
    email,
    fullName,
    passwordHash,
    role: "SUPER_ADMIN" as const,
    invitedBy: JSON.parse(invite).actor,
    createdAt: new Date(),
    consentTimestamp: new Date(),
    isPhoneVerified: false,
    isEmailVerified: true,
  };
  await database("commerce").withDatabase(async (db) => {
    const users = db.collection<typeof user & { _id: string }>("users");
    if (await users.findOne({ email })) throw denied;
    await users.insertOne({ ...user, _id: id });
  });
  return user;
}

export async function POST(req: NextRequest) {
  try {
    const parsed = input.safeParse(await readBody(req));
    if (!parsed.success)
      throw new DashboardError(
        400,
        "Check your details and open the original invite link for account setup.",
      );
    const body = parsed.data;
    if (body.action === "request") {
      const owner = address.parse(process.env.THINKOVA_MANAGEMENT_EMAIL || process.env.MAIL_SENDER);
      if (!/@thinkova\.(in|ai)$/.test(owner))
        throw new DashboardError(503, "Configure the Thinkova management mailbox.");
      await throttle("request:" + body.email, 600);
      await mail(
        owner,
        "Admin access request",
        "<p>Admin access requested for " +
          body.email.replace(/[&<>]/g, "") +
          ". Verify their identity before inviting them from Settings and access.</p>",
      );
      return NextResponse.json({ success: true });
    }
    if (body.action === "accept") {
      const invite = await redis("GET", "admin:invite:" + digest(body.email));
      if (
        typeof invite !== "string" ||
        JSON.parse(invite).credential !== digest(body.token) ||
        (await dbManager.commerce.getUserByEmail(body.email))
      )
        throw new DashboardError(403, "Invalid invitation or email.");
      return await challenge(
        {
          kind: "invite",
          invite,
          email: body.email,
          fullName: body.fullName,
          passwordHash: hashPassword(body.password),
        },
        req,
      );
    }
    if (body.action === "resend") return await challenge(null, req);
    const user = await activate(await verifyCode(req, body.code));
    const session = await createSessionToken(
      {
        userId: user.id,
        username: user.username,
        email: user.email,
        fullName: user.fullName || user.username,
        role: "SUPER_ADMIN",
      },
      req.headers.get("user-agent"),
    );
    const response = NextResponse.json(
      { success: true, redirectTo: "/admin" },
      { headers: { "Cache-Control": "no-store" } },
    );
    clearChallenge(response);
    setSessionCookie(response, session);
    return response;
  } catch (error) {
    return verificationError(error);
  }
}
