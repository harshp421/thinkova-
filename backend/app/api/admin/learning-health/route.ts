import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { learningPool, managedModuleIds } from "@backend/learning/repository";

export async function GET(req: NextRequest) {
  const response = (body: object, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
  const session = await getSessionFromRequest(req);
  if (session?.role !== "SUPER_ADMIN") return response({ error: "Administrator access required" }, 403);
  if (!process.env.LEARNING_DATABASE_URL) return response({ configured: false });
  try {
    const { rows } = await learningPool().query(`SELECT
      (SELECT max(version) FROM learning_schema_versions) AS "schemaVersion",
      (SELECT count(*)::int FROM learning_attempts) AS attempts,
      (SELECT count(*)::int FROM learning_attempts WHERE completed_at IS NOT NULL) AS completions,
      (SELECT count(*)::int FROM learning_outbox_events e WHERE NOT EXISTS (SELECT 1 FROM learning_processed_events p WHERE p.event_id=e.id AND p.consumer='mongo-learning')) AS "pendingProjectionEvents"`);
    return response({ configured: true, healthy: true, managedModules: managedModuleIds(), projectionEnabled: process.env.LEARNING_PROJECTION_ENABLED === "true", ...rows[0] });
  } catch {
    return response({ configured: true, healthy: false, error: "Learning database unavailable or migration pending" }, 503);
  }
}
