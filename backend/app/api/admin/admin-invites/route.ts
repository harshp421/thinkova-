import type { NextRequest } from "next/server";
import { z } from "zod";
import { dashboardRequest, DashboardError, readBody } from "@backend/admin/access";
import { dbManager, dbRouter } from "@backend/database/client";
import { digest, mail, redis, secretToken, throttle } from "@backend/lib/admin-challenge";

export function POST(req: NextRequest) {
  return dashboardRequest(req, "SUPER_ADMIN", async (actor) => {
    const { email } = z
      .object({ email: z.string().trim().email().max(254).toLowerCase() })
      .parse(await readBody(req));
    if (await dbManager.commerce.getUserByEmail(email))
      throw new DashboardError(409, "This email already has an account.");
    const inviter = await dbRouter.get<{ adminRole?: string }>("users", actor, "commerce");
    if (inviter?.adminRole)
      throw new DashboardError(403, "Your role cannot invite administrators.");
    const origin = new URL(
      process.env.DASHBOARD_ORIGIN || process.env.NEXT_PUBLIC_SITE_URL || "https://www.thinkova.ai",
    );
    if (process.env.NODE_ENV === "production" && origin.protocol !== "https:")
      throw new DashboardError(503, "Configure an HTTPS dashboard origin.");
    await throttle("invite:" + email, 60);
    const token = secretToken();
    const url = origin.origin + "/login-admin#invite=" + token;
    const key = "admin:invite:" + digest(email);
    const record = JSON.stringify({ actor, credential: digest(token) });
    await redis("SET", key, record, "EX", 86400);
    try {
      await mail(
        email,
        "Your Thinkova admin invitation",
        '<p>Thinkova management invited you to administer Thinkova. Use this email address to set your password and verify your inbox.</p><p><a href="' +
          url +
          '">Set up your admin account</a></p><p>This private invitation expires in 24 hours.</p>',
      );
    } catch {
      await redis(
        "EVAL",
        "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
        1,
        key,
        record,
      );
      throw new DashboardError(503, "Invitation could not be sent.");
    }
    const createdAt = new Date();
    await dbRouter.upsert("admin_pending_invites", {
      id: digest(email), email, createdAt, expiresAt: new Date(+createdAt + 86400_000),
    }, "commerce");
    return { success: true };
  });
}
