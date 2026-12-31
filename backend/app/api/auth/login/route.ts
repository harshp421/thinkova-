import { authFailure } from "@backend/lib/auth-failure";
import { parentLearnerRoster } from "@backend/lib/student-enrollment";
import {
  isTestAdmin,
  testAdminEnabled,
  TEST_ADMIN_ID,
  TEST_ADMIN_EMAIL,
  isProdTestAdmin,
  prodTestAdminEnabled,
  PROD_TEST_ADMIN_ID,
  PROD_TEST_ADMIN_EMAIL,
  isProdTestTutor,
  prodTestTutorEnabled,
  PROD_TEST_TUTOR_ID,
  PROD_TEST_TUTOR_EMAIL,
  PROD_TEST_TUTOR_PROFILE_ID,
  isProdTestStudent,
  prodTestStudentEnabled,
  PROD_TEST_STUDENT_ID,
  PROD_TEST_STUDENT_EMAIL,
  isTestTutor,
  testTutorEnabled,
  TEST_TUTOR_ID,
  TEST_TUTOR_EMAIL,
  TEST_TUTOR_PROFILE_ID,
} from "@backend/lib/test-admin";
import { NextRequest, NextResponse } from "next/server";
import { dbManager, dbRouter } from "@backend/database/client";
import { createSessionToken, setSessionCookie } from "@backend/lib/auth-session";
import { verifyPassword } from "@backend/auth/crypto";
import { challenge, digest, verificationError } from "@backend/lib/admin-challenge";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const identifier = String(body.identifier || body.email || body.phone || "").trim();
    const password = String(body.password || "").trim();
    if (identifier.toLowerCase() === TEST_ADMIN_EMAIL && !testAdminEnabled()) {
      return NextResponse.json({ error: "Test administrator is available only in development." }, { status: 403 });
    }
    if (identifier.toLowerCase() === PROD_TEST_ADMIN_EMAIL && !prodTestAdminEnabled()) {
      return NextResponse.json({ error: "Production test administrator is disabled." }, { status: 403 });
    }
    if (identifier.toLowerCase() === PROD_TEST_TUTOR_EMAIL && !prodTestTutorEnabled()) {
      return NextResponse.json({ error: "Production test tutor is disabled." }, { status: 403 });
    }
    if (identifier.toLowerCase() === PROD_TEST_STUDENT_EMAIL && !prodTestStudentEnabled()) {
      return NextResponse.json({ error: "Production test student is disabled." }, { status: 403 });
    }
    if (identifier.toLowerCase() === TEST_TUTOR_EMAIL && !testTutorEnabled()) {
      return NextResponse.json({ error: "Test tutor is available only in local or development." }, { status: 403 });
    }

    if (!identifier) {
      return NextResponse.json({ error: "Please enter your email or mobile number." }, { status: 400 });
    }

    let user = null;
    if (identifier.includes("@")) {
      user = await dbManager.commerce.getUserByEmail(identifier.toLowerCase());
    } else {
      user = await dbManager.commerce.getUserByPhone(identifier);
    }

    // Check if user exists in dynamic database layer. If not, reject login and prompt signup.
    if (!user) {
      return NextResponse.json(
        {
          error: body.portal === "admin" ? "Administrator account not found. Contact ThinkOva operations."
            : body.portal === "tutor" ? "No tutor account found. Ask management for an invitation."
            : "No account found with this email or mobile number. Please sign up first.",
          code: "ACCOUNT_NOT_FOUND",
        },
        { status: 404 }
      );
    }

    // [SEC-03] Passwordless Account Takeover Prevention:
    // If an account lacks a passwordHash (e.g. imported lead/pre-registered roster),
    // callers MUST NOT be allowed to log in without verified password setup via the forgot-password email flow.
    if (!user.passwordHash) {
      return NextResponse.json(
        {
          error: "Password setup is required for this account. Please use 'Forgot password?' to set up your password securely via your registered email.",
          code: "PASSWORD_SETUP_REQUIRED",
        },
        { status: 403 }
      );
    }

    if (!password) {
      return NextResponse.json(
        {
          error: "Please enter your password.",
          code: "PASSWORD_REQUIRED",
        },
        { status: 400 }
      );
    }

    if (user.role === "SUPER_ADMIN" && (user as { adminDisabled?: boolean }).adminDisabled) {
      return NextResponse.json({ error: "Administrator account disabled." }, { status: 403 });
    }

    const isMatch = await verifyPassword(password, user.passwordHash);
    if (!isMatch) {
      return NextResponse.json(
        {
          error: "Incorrect password. Please try again or click 'Forgot password?'.",
          code: "INVALID_CREDENTIALS",
        },
        { status: 401 }
      );
    }

    const portal = body.portal;
    if (isTestTutor(user) && (!testTutorEnabled() || user.id !== TEST_TUTOR_ID ||
        user.email !== TEST_TUTOR_EMAIL || user.role !== "TUTOR")) {
      return NextResponse.json({ error: "Test tutor is available only in local or development." }, { status: 403 });
    }
    if (isProdTestTutor(user) && (!prodTestTutorEnabled() || user.id !== PROD_TEST_TUTOR_ID ||
        user.email !== PROD_TEST_TUTOR_EMAIL || user.role !== "TUTOR")) {
      return NextResponse.json({ error: "Production test tutor is disabled." }, { status: 403 });
    }
    if (isProdTestStudent(user) && (!prodTestStudentEnabled() || user.id !== PROD_TEST_STUDENT_ID ||
        user.email !== PROD_TEST_STUDENT_EMAIL || user.role !== "PARENT")) {
      return NextResponse.json({ error: "Production test student is disabled." }, { status: 403 });
    }
    if (portal !== undefined && !(
      (portal === "student" && user.role === "PARENT") ||
      (portal === "tutor" && user.role === "TUTOR") ||
      (portal === "admin" && user.role === "SUPER_ADMIN")
    )) {
      return NextResponse.json({ error: "This account does not have access to the selected portal.", code: "PORTAL_MISMATCH" }, { status: 403 });
    }
    if (isTestAdmin(user)) {
      if (!testAdminEnabled() || user.id !== TEST_ADMIN_ID || user.email !== TEST_ADMIN_EMAIL ||
          user.role !== "SUPER_ADMIN" || portal !== "admin") {
        return NextResponse.json({error:"Test administrator is available only in development."},{status:403});
      }
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return NextResponse.json({error:"Use the admin login page."},{status:403});
      }
      const token = await createSessionToken({
        userId: user.id, email: user.email, username: user.username,
        fullName: user.fullName || "Test Admin", role: "SUPER_ADMIN",
      }, req.headers.get("user-agent"));
      const response = NextResponse.json({ success: true, redirectTo: "/admin" }, {
        headers: { "Cache-Control": "no-store" },
      });
      setSessionCookie(response, token);
      return response;
    }
    if (isProdTestAdmin(user)) {
      if (
        !prodTestAdminEnabled() ||
        user.id !== PROD_TEST_ADMIN_ID ||
        user.email !== PROD_TEST_ADMIN_EMAIL ||
        user.role !== "SUPER_ADMIN" ||
        portal !== "admin" ||
        user.bypassAdminTwoFactor !== true
      ) {
        return NextResponse.json({ error: "Production test administrator login is not enabled for this account." }, { status: 403 });
      }
      if (req.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return NextResponse.json({ error: "Use the admin login page." }, { status: 403 });
      }
      const token = await createSessionToken({
        userId: user.id, email: user.email, username: user.username,
        fullName: user.fullName || "Production Test Admin", role: "SUPER_ADMIN",
      }, req.headers.get("user-agent"));
      const response = NextResponse.json({ success: true, redirectTo: "/admin" }, {
        headers: { "Cache-Control": "no-store" },
      });
      setSessionCookie(response, token);
      return response;
    }
    if (user.role === "SUPER_ADMIN") {
      if (portal !== "admin" || !user.email || req.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return NextResponse.json({error:"Use the admin login page for email verification."},{status:403});
      }
      try {
        return await challenge({kind:"login",email:user.email,id:user.id,credential:digest(user.passwordHash)},req);
      } catch (error) { return verificationError(error); }
    }
    let tutorProfileId: string | undefined;
    if (user.role === "TUTOR") {
      const [active] = await dbRouter.find<{ id: string }>("tutors", {
        userId: user.id, status: "ACTIVE", backgroundVerified: true,
      }, { limit: 1 }, "schools");
      tutorProfileId = active?.id;
      if (isTestTutor(user) && tutorProfileId !== TEST_TUTOR_PROFILE_ID) tutorProfileId = undefined;
      if (isProdTestTutor(user) && tutorProfileId !== PROD_TEST_TUTOR_PROFILE_ID) tutorProfileId = undefined;
      if (!tutorProfileId) {
        return NextResponse.json({ error: "Your tutor profile needs administrator approval before sign-in.", code: "TUTOR_INACTIVE" }, { status: 403 });
      }
    }
    if (!["SUPER_ADMIN", "TUTOR", "PARENT"].includes(user.role)) {
      return NextResponse.json({ error: "No dashboard is assigned to this account." }, { status: 403 });
    }
    const students = user.role === "PARENT" ? await parentLearnerRoster(user.id) : [];
    const redirectTo = user.role !== "PARENT" ? "/tutor" : students.length ? "/who-is-learning" : "/tell-us-child";

    const token = await createSessionToken({
      userId: user.id,
      email: user.email,
      username: user.username,
      fullName: (user as { fullName?: string }).fullName || user.username,
      phone: user.phone,
      role: user.role, tutorProfileId,
    }, req.headers.get("user-agent"));

    // Strip sensitive fields before returning
    const { passwordHash: _ph, resetPasswordToken: _rt, resetPasswordExpires: _re, ...safeUser } = user;

    const response = NextResponse.json({
      success: true,
      user: safeUser,
      students,
      redirectTo,
    });

    setSessionCookie(response, token);
    return response;
  } catch (err: unknown) {
    return authFailure(err);
  }
}
