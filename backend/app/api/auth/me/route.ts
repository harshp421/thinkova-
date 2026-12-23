import { authFailure } from "@backend/lib/auth-failure";
import { NextRequest, NextResponse } from "next/server";
import { getSessionFromRequest } from "@backend/lib/auth-session";
import { dbManager } from "@backend/database/client";
import { parentLearnerRoster } from "@backend/lib/student-enrollment";

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    const account = await dbManager.commerce.getUserById(session.userId);
    if (!account) return NextResponse.json({ authenticated: false }, { status: 401 });
    const { id, fullName, username, email, phone, role } = account;
    const user = { id, fullName, username, email, phone, role };

    const students = role === "PARENT" ? await parentLearnerRoster(user.id) : [];

    return NextResponse.json({
      authenticated: true,
      user,
      students,
    });
  } catch (err: unknown) {
    return authFailure(err);
  }
}

