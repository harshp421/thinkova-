import { authFailure } from "@backend/lib/auth-failure";
import { NextRequest, NextResponse } from "next/server";
import { getSessionWithAccount } from "@backend/lib/auth-session";
import { parentLearnerRoster } from "@backend/lib/student-enrollment";

export async function GET(req: NextRequest) {
  try {
    const verified = await getSessionWithAccount(req);
    if (!verified) {
      return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    const { id, fullName, username, email, phone, role } = verified.account;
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

