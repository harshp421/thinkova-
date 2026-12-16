import { NextResponse } from "next/server";
import { dbManager } from "@backend/database/client";

export const runtime = "nodejs";

/**
 * GET /api/db
 * Returns health, driver connection, and stabilized entity counts of the database layer.
 */
export async function GET() {
  const status = await dbManager.getDatabaseStatus().catch(() => null);
  const healthy = status?.status === "STABILIZED";

  return NextResponse.json({
    status: healthy ? "ok" : "unavailable",
    service: "ThinkOva Database Management Layer",
    timestamp: new Date().toISOString(),
    database: status,
  }, { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

