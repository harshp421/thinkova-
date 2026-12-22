import { database } from "@backend/admin/access";
import { type NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id") || "";
  const headers = { "Cache-Control": "no-store" };
  if (!/^CERT-[A-Z0-9-]{1,100}$/i.test(id)) return NextResponse.json({ valid: false }, { status: 404, headers });
  try {
    const issued = await database("commerce").withDatabase(db => db.collection("certificates").findOne(
      { id, status: "ISSUED", revokedAt: null }, { projection: { _id: 0, issuedAt: 1 } },
    ));
    return NextResponse.json(issued ? { valid: true, issuedAt: issued.issuedAt } : { valid: false },
      { status: issued ? 200 : 404, headers });
  } catch {
    return NextResponse.json({ error: "Verification temporarily unavailable." }, { status: 503, headers });
  }
}
