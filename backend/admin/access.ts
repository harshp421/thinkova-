import { registrationResponse } from "@backend/lib/registration-response";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { dbRouter } from "@backend/database/client";
import type { MongoDatabaseDriver } from "@backend/database/drivers/mongo-driver";
import { getSessionFromRequest } from "@backend/lib/auth-session";

export class DashboardError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function database(domain: "schools" | "commerce") {
  const driver = dbRouter.getDriverForDomain(domain);
  // The proxy and route bundles can each load their own driver constructor.
  if (driver.dialect !== "mongodb" || !("withDatabase" in driver) || typeof driver.withDatabase !== "function"
    || !("transaction" in driver) || typeof driver.transaction !== "function") {
    throw new DashboardError(503, "MongoDB required.");
  }
  return driver as MongoDatabaseDriver;
}

export async function readBody(req: NextRequest) {
  if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
    throw new DashboardError(415, "Send application/json.");
  }
  const reader = req.body?.getReader();
  if (!reader) throw new DashboardError(400, "Missing request body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 16384) {
      await reader.cancel();
      throw new DashboardError(413, "Request too large.");
    }
    chunks.push(part.value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()) as unknown; }
  catch { throw new DashboardError(400, "Invalid JSON."); }
}

export async function dashboardRequest(req: NextRequest, role: "SUPER_ADMIN" | "TUTOR",
  action: (userId: string) => Promise<unknown>, schoolRegistration = false) {
  const respond = (body: unknown, init: ResponseInit) => schoolRegistration
    ? registrationResponse(body as Record<string, unknown>, init)
    : NextResponse.json(body, init);
  const headers = { "Cache-Control": "private, no-store" };
  try {
    const session = await getSessionFromRequest(req);
    if (!session || session.role !== role) throw new DashboardError(session ? 403 : 401, "Access denied.");
    if (req.method !== "GET") {
      const origin = req.headers.get("origin");
      if (origin && origin !== req.nextUrl.origin && origin !== process.env.DASHBOARD_ORIGIN) {
        throw new DashboardError(403, "Origin denied.");
      }
      if (!origin && !req.headers.get("authorization")?.startsWith("Bearer ")) {
        throw new DashboardError(403, "Origin required.");
      }
    }
    return respond(await action(session.userId), { headers });
  } catch (error) {
    if (error instanceof z.ZodError) {
      if (schoolRegistration) {
        const invalidKey = error.issues.some(issue => issue.path[0] === "registrationKey");
        return respond({ error: invalidKey ? "Invalid registration key." : "Please check the highlighted fields.",
          fields: error.issues.map(i => i.path.join(".")), issues: error.flatten().fieldErrors },
          { status: invalidKey ? 400 : 422, headers });
      }
      return respond({ error: "Invalid input.", fields: error.issues.map(i => i.path.join(".")) }, { status: 400, headers });
    }
    if (error instanceof DashboardError) return respond({ error: error.message }, { status: error.status, headers });
    if (error instanceof Error && "code" in error && error.code === 11000) {
      return respond({ error: "Record already exists." }, { status: 409, headers });
    }
    return respond({ error: "Dashboard storage unavailable." }, { status: 503, headers });
  }
}
